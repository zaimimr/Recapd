const mockSecureStore = new Map<string, string>();
const mockAsyncStore = new Map<string, string>();
const mockKeychain = { locked: false };

jest.mock("@supabase/supabase-js", () => ({
	createClient: jest.fn(() => ({})),
}));

jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK: 0,
	getItemAsync: jest.fn(async (key: string) => {
		if (mockKeychain.locked) throw new Error("User interaction is not allowed.");
		return mockSecureStore.get(key) ?? null;
	}),
	setItemAsync: jest.fn(async (key: string, value: string) => {
		if (mockKeychain.locked) throw new Error("User interaction is not allowed.");
		mockSecureStore.set(key, value);
	}),
	deleteItemAsync: jest.fn(async (key: string) => {
		if (mockKeychain.locked) throw new Error("User interaction is not allowed.");
		mockSecureStore.delete(key);
	}),
}));

jest.mock("@react-native-async-storage/async-storage", () => ({
	__esModule: true,
	default: {
		getItem: jest.fn(async (key: string) => mockAsyncStore.get(key) ?? null),
		setItem: jest.fn(async (key: string, value: string) => {
			mockAsyncStore.set(key, value);
		}),
		removeItem: jest.fn(async (key: string) => {
			mockAsyncStore.delete(key);
		}),
	},
}));

import { authStorage } from "@/lib/supabase";

const key = "sb-test-auth-token";
const session = (refreshToken: string, expiresAt: number) =>
	JSON.stringify({ refresh_token: refreshToken, expires_at: expiresAt });

beforeEach(() => {
	mockSecureStore.clear();
	mockAsyncStore.clear();
	mockKeychain.locked = false;
});

describe("authStorage", () => {
	it("returns the rotated session after a refresh happened while the keychain was locked", async () => {
		await authStorage.setItem(key, session("old", 1000));

		mockKeychain.locked = true;
		await authStorage.setItem(key, session("rotated", 4600));
		mockKeychain.locked = false;

		expect(mockSecureStore.get(key)).toBe(session("old", 1000));
		expect(await authStorage.getItem(key)).toBe(session("rotated", 4600));
	});

	it("prefers the keychain copy when it is the newest", async () => {
		mockSecureStore.set(key, session("fresh", 5000));
		mockAsyncStore.set(key, session("stale", 1000));

		expect(await authStorage.getItem(key)).toBe(session("fresh", 5000));
	});

	it("falls back to AsyncStorage while the keychain is locked", async () => {
		await authStorage.setItem(key, session("current", 2000));
		mockKeychain.locked = true;

		expect(await authStorage.getItem(key)).toBe(session("current", 2000));
	});

	it("returns non-session values from the keychain first", async () => {
		mockSecureStore.set("verifier", "abc");
		mockAsyncStore.set("verifier", "xyz");

		expect(await authStorage.getItem("verifier")).toBe("abc");
	});

	it("returns null when nothing is stored", async () => {
		expect(await authStorage.getItem(key)).toBeNull();
	});
});
