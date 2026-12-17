jest.mock("@supabase/supabase-js", () => ({
	createClient: jest.fn(() => ({})),
}));

jest.mock("react-native", () => ({ Platform: { OS: "web" } }));

jest.mock("expo-secure-store", () => ({
	AFTER_FIRST_UNLOCK: 0,
	getItemAsync: jest.fn(async () => null),
	setItemAsync: jest.fn(async () => undefined),
	deleteItemAsync: jest.fn(async () => undefined),
}));

jest.mock("@react-native-async-storage/async-storage", () => ({
	__esModule: true,
	default: {
		getItem: jest.fn(async () => "stored"),
		setItem: jest.fn(async () => undefined),
		removeItem: jest.fn(async () => undefined),
	},
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { authStorage } from "@/lib/supabase";

const key = "sb-test-auth-token";
const scope = globalThis as { window?: unknown };
const originalWindow = scope.window;

beforeEach(() => {
	jest.clearAllMocks();
});

afterEach(() => {
	scope.window = originalWindow;
});

describe("authStorage during web static rendering", () => {
	it("touches no storage when there is no window", async () => {
		delete scope.window;

		expect(await authStorage.getItem(key)).toBeNull();
		await authStorage.setItem(key, "value");
		await authStorage.removeItem(key);

		expect(AsyncStorage.getItem).not.toHaveBeenCalled();
		expect(AsyncStorage.setItem).not.toHaveBeenCalled();
		expect(AsyncStorage.removeItem).not.toHaveBeenCalled();
		expect(SecureStore.getItemAsync).not.toHaveBeenCalled();
		expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
		expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();
	});

	it("uses browser storage once a window exists", async () => {
		scope.window = {};

		expect(await authStorage.getItem(key)).toBe("stored");
		await authStorage.setItem(key, "value");
		await authStorage.removeItem(key);

		expect(AsyncStorage.setItem).toHaveBeenCalledWith(key, "value");
		expect(AsyncStorage.removeItem).toHaveBeenCalledWith(key);
	});
});
