import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient } from "@supabase/supabase-js";
import { Platform } from "react-native";
import type { Database } from "@/types/database";

// Note: URL polyfill removed - React Native 0.81+ has built-in URL support

let SecureStore: typeof import("expo-secure-store") | null = null;
try {
	SecureStore = require("expo-secure-store");
} catch {
	SecureStore = null;
}

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;

const secureStoreOptions = SecureStore
	? { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK }
	: undefined;

function sessionExpiry(value: string | null): number {
	if (value == null) {
		return -1;
	}
	try {
		const parsed = JSON.parse(value) as { expires_at?: unknown } | null;
		return typeof parsed?.expires_at === "number" ? parsed.expires_at : 0;
	} catch {
		return 0;
	}
}

async function readSecureItem(key: string): Promise<string | null> {
	if (!SecureStore) {
		return null;
	}
	return SecureStore.getItemAsync(key, secureStoreOptions).catch(() => null);
}

function hasNoBrowserStorage(): boolean {
	return Platform.OS === "web" && typeof window === "undefined";
}

export const authStorage = {
	async getItem(key: string) {
		if (hasNoBrowserStorage()) {
			return null;
		}

		const [secureValue, asyncValue] = await Promise.all([
			readSecureItem(key),
			AsyncStorage.getItem(key),
		]);

		if (sessionExpiry(asyncValue) > sessionExpiry(secureValue)) {
			return asyncValue;
		}
		return secureValue ?? asyncValue;
	},
	async setItem(key: string, value: string) {
		if (hasNoBrowserStorage()) {
			return;
		}

		await AsyncStorage.setItem(key, value);

		if (SecureStore) {
			await SecureStore.deleteItemAsync(key, secureStoreOptions).catch(() => undefined);
			await SecureStore.setItemAsync(key, value, secureStoreOptions).catch(() => undefined);
		}
	},
	async removeItem(key: string) {
		if (hasNoBrowserStorage()) {
			return;
		}

		if (SecureStore) {
			await SecureStore.deleteItemAsync(key, secureStoreOptions).catch(() => undefined);
		}

		await AsyncStorage.removeItem(key);
	},
};

export const supabase = createClient<Database>(supabaseUrl, supabaseAnonKey, {
	auth: {
		storage: authStorage,
		autoRefreshToken: true,
		persistSession: true,
		detectSessionInUrl: false,
	},
});
