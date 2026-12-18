import { Alert, Platform } from "react-native";
import type { CustomerInfo, PurchasesOffering, PurchasesPackage } from "react-native-purchases";
import { create } from "zustand";
import { track } from "@/lib/analytics";
import {
	classifyPaywallFailure,
	describePaywallFailure,
	type PaywallFailureReason,
} from "@/lib/billing/paywallErrors";
import { logger } from "@/lib/logger";
import {
	checkProEntitlement,
	configureRevenueCat,
	getAllOfferings,
	getCustomerInfo,
	getLastRevenueCatError,
	getMonthlyPackage,
	getOfferings,
	getSubscriptionStatus,
	getYearlyPackage,
	type PurchaseResult,
	presentCustomerCenter,
	presentPaywall,
	presentPaywallIfNeeded,
	purchasePackage,
	restorePurchases,
	SUBSCRIPTIONS_ENABLED,
	setupCustomerInfoListener,
	syncSubscriptionToDatabase,
} from "@/lib/subscription";
import { fetchSubscriptionPlanCatalog } from "@/lib/subscriptionPlans";
import type { SubscriptionTier } from "@/types/database";
import { SUBSCRIPTION_PLAN_CATALOG, type SubscriptionPlanCatalog } from "@/types/subscription";

export interface SubscriptionStatus {
	isActive: boolean;
	expiresAt: Date | null;
	productId: string | null;
	willRenew: boolean;
}

interface SubscriptionState {
	isInitialized: boolean;
	isLoading: boolean;
	isPro: boolean;
	planId: SubscriptionTier;
	plans: SubscriptionPlanCatalog;
	userId: string | null;
	status: SubscriptionStatus;
	customerInfo: CustomerInfo | null;
	offerings: PurchasesOffering | null;
	error: string | null;

	initialize: (userId: string) => Promise<void>;
	refreshSubscription: () => Promise<void>;
	purchase: (pkg: PurchasesPackage) => Promise<PurchaseResult>;
	restore: () => Promise<PurchaseResult>;
	showPaywall: (source?: unknown) => Promise<boolean>;
	showPaywallIfNeeded: (source?: string) => Promise<boolean>;
	showCustomerCenter: () => Promise<boolean>;
	getMonthlyPackage: () => PurchasesPackage | null;
	getYearlyPackage: () => PurchasesPackage | null;
	clearError: () => void;
}

const DEFAULT_STATUS: SubscriptionStatus = {
	isActive: false,
	expiresAt: null,
	productId: null,
	willRenew: false,
};

let listenerCleanup: (() => void) | null = null;

function getProPlanRevenueCatConfig(plans: SubscriptionPlanCatalog): {
	entitlementId?: string | null;
} {
	return {
		entitlementId: plans.pro.revenueCatEntitlementIdentifier,
	};
}

function resolveUserId(userId: string | null): string | null {
	if (userId) return userId;

	try {
		const authModule = require("@/store/authStore") as typeof import("@/store/authStore");
		return authModule.useAuthStore.getState().user?.id ?? null;
	} catch {
		return null;
	}
}

async function ensureRevenueCatConfigured(userId: string | null): Promise<boolean> {
	const resolvedUserId = resolveUserId(userId);
	if (!resolvedUserId) return false;

	const configured = await configureRevenueCat(resolvedUserId);
	if (configured) {
		useSubscriptionStore.setState({ userId: resolvedUserId });
	}
	return configured;
}

function alertPaywallFailure(reason: PaywallFailureReason, onRetry?: () => void): void {
	const copy = describePaywallFailure(reason);

	if (copy.retryable && onRetry) {
		Alert.alert(copy.title, copy.message, [
			{ text: "Not now", style: "cancel" },
			{ text: "Try again", onPress: onRetry },
		]);
		return;
	}

	Alert.alert(copy.title, copy.message);
}

async function resolvePaywallOffering(
	get: () => SubscriptionState,
	set: (partial: Partial<SubscriptionState>) => void
): Promise<PurchasesOffering | null> {
	const { offerings, plans } = get();
	const configuredOfferingId = plans.pro.revenueCatOfferingIdentifier;

	if (configuredOfferingId) {
		const allOfferings = await getAllOfferings();
		const configuredOffering = allOfferings?.[configuredOfferingId] ?? null;
		if (configuredOffering) {
			set({ offerings: configuredOffering });
			return configuredOffering;
		}
	}

	const currentOffering = offerings ?? (await getOfferings());
	if (currentOffering) {
		set({ offerings: currentOffering });
	}
	return currentOffering;
}

export const useSubscriptionStore = create<SubscriptionState>((set, get) => ({
	isInitialized: false,
	isLoading: false,
	isPro: false,
	planId: "free",
	plans: SUBSCRIPTION_PLAN_CATALOG,
	userId: null,
	status: DEFAULT_STATUS,
	customerInfo: null,
	offerings: null,
	error: null,

	initialize: async (userId: string) => {
		if (get().userId !== userId) {
			listenerCleanup?.();
			listenerCleanup = null;
			set({ ...useSubscriptionStore.getInitialState(), userId });
		}
		if (get().isLoading) return;
		if (get().isInitialized && get().userId === userId && !get().error) return;

		set({ isLoading: true, error: null });

		try {
			const plans = await fetchSubscriptionPlanCatalog();
			const { entitlementId } = getProPlanRevenueCatConfig(plans);
			if (get().userId !== userId) return;
			set({ plans });
			const configured = await configureRevenueCat(userId);
			if (get().userId !== userId) return;

			if (!configured) {
				const bootstrapError = getLastRevenueCatError() || "Failed to configure RevenueCat";
				set({
					isInitialized: false,
					isLoading: false,
					error: bootstrapError,
					planId: "free",
					userId,
				});
				return;
			}

			const [customerInfo, offerings] = await Promise.all([getCustomerInfo(), getOfferings()]);
			if (get().userId !== userId) return;
			const bootstrapError = getLastRevenueCatError();

			if (offerings) {
				set({ offerings });
			}

			if (customerInfo) {
				const isPro = checkProEntitlement(customerInfo, entitlementId);
				const status = getSubscriptionStatus(customerInfo, entitlementId);

				await syncSubscriptionToDatabase(userId, customerInfo, entitlementId);
				if (get().userId !== userId) return;

				set({
					isPro,
					planId: isPro ? "pro" : "free",
					status,
					customerInfo,
					offerings,
					isInitialized: true,
					isLoading: false,
					error: null,
				});

				if (listenerCleanup) {
					listenerCleanup();
				}

				listenerCleanup = setupCustomerInfoListener((updatedInfo) => {
					if (get().userId !== userId) return;
					const newIsPro = checkProEntitlement(updatedInfo, entitlementId);
					const newStatus = getSubscriptionStatus(updatedInfo, entitlementId);

					set({
						isPro: newIsPro,
						planId: newIsPro ? "pro" : "free",
						status: newStatus,
						customerInfo: updatedInfo,
					});

					syncSubscriptionToDatabase(userId, updatedInfo, entitlementId);
				});
			} else {
				set({
					isPro: false,
					planId: "free",
					status: DEFAULT_STATUS,
					offerings,
					isInitialized: true,
					isLoading: false,
					error: bootstrapError || null,
				});
			}
		} catch (error: any) {
			logger.error("Failed to initialize subscriptions", error, { userId });
			set({
				error: getLastRevenueCatError() || error.message || "Failed to initialize subscriptions",
				isLoading: false,
				isInitialized: false,
				userId,
			});
		}
	},

	refreshSubscription: async () => {
		set({ isLoading: true, error: null });

		try {
			const { entitlementId } = getProPlanRevenueCatConfig(get().plans);
			const customerInfo = await getCustomerInfo();

			if (customerInfo) {
				const isPro = checkProEntitlement(customerInfo, entitlementId);
				const status = getSubscriptionStatus(customerInfo, entitlementId);

				set({
					isPro,
					planId: isPro ? "pro" : "free",
					status,
					customerInfo,
					isLoading: false,
				});

				const { userId } = get();
				if (userId) {
					await syncSubscriptionToDatabase(userId, customerInfo, entitlementId);
				}
			} else {
				set({ isLoading: false });
			}
		} catch (error: any) {
			set({
				error: error.message || "Failed to refresh subscription",
				isLoading: false,
			});
		}
	},

	purchase: async (pkg: PurchasesPackage) => {
		set({ isLoading: true, error: null });
		const { userId } = get();

		if (!(await ensureRevenueCatConfigured(userId))) {
			set({
				error: getLastRevenueCatError() || "RevenueCat not configured",
				isLoading: false,
			});
			return { success: false, error: getLastRevenueCatError() || "RevenueCat not configured" };
		}

		const result = await purchasePackage(pkg);

		if (result.success && result.customerInfo) {
			const { entitlementId } = getProPlanRevenueCatConfig(get().plans);
			const isPro = checkProEntitlement(result.customerInfo, entitlementId);
			const status = getSubscriptionStatus(result.customerInfo, entitlementId);

			set({
				isPro,
				planId: isPro ? "pro" : "free",
				status,
				customerInfo: result.customerInfo,
				isLoading: false,
			});

			const { userId } = get();
			if (userId) {
				await syncSubscriptionToDatabase(userId, result.customerInfo, entitlementId);
			}
		} else if (!result.userCancelled) {
			set({
				error: result.error || "Purchase failed",
				isLoading: false,
			});
		} else {
			set({ isLoading: false });
		}

		return result;
	},

	restore: async () => {
		set({ isLoading: true, error: null });
		const { userId } = get();

		if (!(await ensureRevenueCatConfigured(userId))) {
			set({
				error: getLastRevenueCatError() || "RevenueCat not configured",
				isLoading: false,
			});
			return {
				success: false,
				error: getLastRevenueCatError() || "RevenueCat not configured",
			};
		}

		const { entitlementId } = getProPlanRevenueCatConfig(get().plans);
		const result = await restorePurchases(entitlementId);

		if (result.success && result.customerInfo) {
			const isPro = checkProEntitlement(result.customerInfo, entitlementId);
			const status = getSubscriptionStatus(result.customerInfo, entitlementId);

			set({
				isPro,
				planId: isPro ? "pro" : "free",
				status,
				customerInfo: result.customerInfo,
				isLoading: false,
			});

			const { userId } = get();
			if (userId) {
				await syncSubscriptionToDatabase(userId, result.customerInfo, entitlementId);
			}
		} else if (!result.userCancelled) {
			set({
				error: result.error || "No purchases to restore",
				isLoading: false,
			});
		} else {
			set({ isLoading: false });
		}

		return result;
	},

	showPaywall: async (source?: unknown) => {
		const { userId } = get();
		const paywallSource = typeof source === "string" ? source : "unknown";
		if (!(await ensureRevenueCatConfigured(userId))) {
			const errorMessage = getLastRevenueCatError() || "RevenueCat not configured";
			set({ error: errorMessage });
			logger.error("Paywall blocked before presenting", errorMessage, {
				reason: "not_configured",
				hasUserId: Boolean(userId),
				platform: Platform.OS,
			});
			alertPaywallFailure("not_configured", () => {
				void get().showPaywall();
			});
			return false;
		}

		const offering = await resolvePaywallOffering(get, set);
		const { entitlementId } = getProPlanRevenueCatConfig(get().plans);
		const result = await presentPaywall(offering, entitlementId);
		track("paywall_result", {
			source: paywallSource,
			presented: result.presented,
			purchased: result.purchased,
		});

		if (!result.presented) {
			const errorMessage =
				result.error || getLastRevenueCatError() || "Unable to load the upgrade screen";
			const reason = classifyPaywallFailure(result.errorCode, errorMessage);
			set({ error: errorMessage });
			logger.error("Paywall failed to present", errorMessage, {
				reason,
				errorCode: result.errorCode ?? null,
				offeringIdentifier: result.offeringIdentifier ?? offering?.identifier ?? null,
				packageCount: result.packageCount ?? offering?.availablePackages?.length ?? 0,
				platform: Platform.OS,
			});
			alertPaywallFailure(reason, () => {
				void get().showPaywall();
			});
			return false;
		}

		if (result.customerInfo) {
			const newIsPro = checkProEntitlement(result.customerInfo, entitlementId);
			const status = getSubscriptionStatus(result.customerInfo, entitlementId);

			if (newIsPro || !get().isPro) {
				set({
					isPro: newIsPro,
					planId: newIsPro ? "pro" : "free",
					status,
					customerInfo: result.customerInfo,
				});
			}

			const { userId } = get();
			if (userId) {
				await syncSubscriptionToDatabase(userId, result.customerInfo, entitlementId);
			}
		}

		if (result.purchased && !get().isPro) {
			setTimeout(() => get().refreshSubscription(), 3000);
		}

		return result.purchased;
	},

	showPaywallIfNeeded: async (source?: string) => {
		const { isPro } = get();
		if (isPro) return false;

		const { userId } = get();
		if (!(await ensureRevenueCatConfigured(userId))) {
			const errorMessage = getLastRevenueCatError() || "RevenueCat not configured";
			set({ error: errorMessage });
			logger.warn("Paywall check skipped, billing not configured", errorMessage, {
				reason: "not_configured",
				hasUserId: Boolean(userId),
				platform: Platform.OS,
			});
			return false;
		}

		const offering = await resolvePaywallOffering(get, set);
		const storeError = offering ? null : getLastRevenueCatError();
		if (storeError) {
			logger.warn("Paywall check skipped, store returned no plans", storeError, {
				reason: "store_unavailable",
				platform: Platform.OS,
			});
			return false;
		}
		const { entitlementId } = getProPlanRevenueCatConfig(get().plans);
		const result = await presentPaywallIfNeeded(offering, entitlementId);
		track("paywall_result", {
			source: source ?? "if_needed",
			presented: result.presented,
			purchased: result.purchased,
		});

		if (!result.presented && result.error) {
			logger.error("Paywall failed to present when needed", result.error, {
				reason: classifyPaywallFailure(result.errorCode, result.error),
				errorCode: result.errorCode ?? null,
				offeringIdentifier: result.offeringIdentifier ?? offering?.identifier ?? null,
				packageCount: result.packageCount ?? offering?.availablePackages?.length ?? 0,
				platform: Platform.OS,
			});
		}

		if (result.customerInfo) {
			const newIsPro = checkProEntitlement(result.customerInfo, entitlementId);
			const status = getSubscriptionStatus(result.customerInfo, entitlementId);

			if (newIsPro || !get().isPro) {
				set({
					isPro: newIsPro,
					planId: newIsPro ? "pro" : "free",
					status,
					customerInfo: result.customerInfo,
				});
			}

			const { userId } = get();
			if (userId) {
				await syncSubscriptionToDatabase(userId, result.customerInfo, entitlementId);
			}

			if (result.purchased && !get().isPro) {
				setTimeout(() => get().refreshSubscription(), 3000);
			}

			return newIsPro || get().isPro;
		}

		if (!result.presented && (result.error || getLastRevenueCatError())) {
			set({
				error: result.error || getLastRevenueCatError() || "Unable to load the upgrade screen",
			});
		}

		return false;
	},

	showCustomerCenter: async () => {
		const { userId } = get();
		if (!(await ensureRevenueCatConfigured(userId))) {
			const errorMessage = getLastRevenueCatError() || "RevenueCat not configured";
			set({ error: errorMessage });
			return false;
		}

		const result = await presentCustomerCenter();
		if (!result.presented && result.error) {
			set({ error: result.error });
			return false;
		}

		return result.presented;
	},

	getMonthlyPackage: () => {
		const { offerings } = get();
		if (!offerings) return null;
		return getMonthlyPackage(offerings);
	},

	getYearlyPackage: () => {
		const { offerings } = get();
		if (!offerings) return null;
		return getYearlyPackage(offerings);
	},

	clearError: () => {
		set({ error: null });
	},
}));

export function useIsPro(): boolean {
	const isPro = useSubscriptionStore((state) => state.isPro);
	if (!SUBSCRIPTIONS_ENABLED) {
		return true;
	}
	return isPro;
}

export function useSubscriptionStatus(): SubscriptionStatus {
	return useSubscriptionStore((state) => state.status);
}

export function useSubscriptionPlanId(): SubscriptionTier {
	return useSubscriptionStore((state) => state.planId);
}

export function useSubscriptionPlans(): SubscriptionPlanCatalog {
	return useSubscriptionStore((state) => state.plans);
}
