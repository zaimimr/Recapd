import Feather from "@expo/vector-icons/Feather";
import {
	DarkTheme as DefaultNavigationTheme,
	type Theme,
	ThemeProvider,
} from "@react-navigation/native";
import { useFonts } from "expo-font";
import { Image as ExpoImage } from "expo-image";
import {
	type ErrorBoundaryProps,
	ErrorBoundary as ExpoRouterErrorBoundary,
	Stack,
	usePathname,
} from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect } from "react";
import { AppState, StatusBar } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import "react-native-reanimated";
import "react-native-url-polyfill/auto";

import { theme } from "@/constants/theme";
import { identifyUser, trackScreen } from "@/lib/analytics";
import { installBackgroundUploadTask } from "@/lib/backgroundUpload";
import {
	flushTelemetryQueue,
	installTelemetry,
	logger,
	normalizeRoute,
	setTelemetryContext,
	traceEvent,
	traceScreen,
} from "@/lib/logger";
import { installUploadQueueKicker } from "@/lib/networkKick";
import {
	registerForPushNotifications,
	savePushToken,
	setupNotificationHandler,
} from "@/lib/notifications";
import { configureRecapdUploader, refreshUploaderConfig } from "@/lib/recapdUploaderBridge";
import { initSentry, Sentry, setSentryUser } from "@/lib/sentry";
import { supabase } from "@/lib/supabase";
import { useAuthStore } from "@/store/authStore";
import { useEventStore } from "@/store/eventStore";
import { useSubscriptionStore } from "@/store/subscriptionStore";

initSentry();

export const unstable_settings = {
	initialRouteName: "(tabs)",
};

SplashScreen.preventAutoHideAsync();

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
	const pathname = usePathname();

	useEffect(() => {
		logger.error("Route render error", error, { route: pathname });
	}, [error, pathname]);

	return <ExpoRouterErrorBoundary error={error} retry={retry} />;
}

function RootLayout() {
	const [loaded, error] = useFonts({
		...Feather.font,
	});
	const initializeAuth = useAuthStore((state) => state.initializeAuth);
	const isInitialized = useAuthStore((state) => state.isInitialized);

	useEffect(() => {
		installTelemetry();
		traceEvent("app.bootstrap.started");
	}, []);

	useEffect(() => {
		if (error) {
			logger.error("Font load failed", error);
			throw error;
		}
	}, [error]);

	useEffect(() => {
		void initializeAuth();
		const {
			data: { subscription },
		} = supabase.auth.onAuthStateChange((event, session) => {
			const current = useAuthStore.getState();
			if (!current.isInitialized || event === "INITIAL_SESSION") return;
			if (current.user && current.user.auth_user_id !== session?.user.id) {
				useAuthStore.setState({ user: null });
				void useEventStore.getState().initializePendingUploads(null);
				useEventStore.setState({ events: [], currentEvent: null, mediaItems: [] });
				useSubscriptionStore.setState(useSubscriptionStore.getInitialState());
			}
			if (session && current.user?.auth_user_id !== session.user.id && !current.isLoading) {
				setTimeout(() => void initializeAuth(), 0);
			}
		});
		return () => subscription.unsubscribe();
	}, [initializeAuth]);

	useEffect(() => {
		if (loaded && isInitialized) {
			SplashScreen.hideAsync();
		}
	}, [loaded, isInitialized]);

	if (!loaded || !isInitialized) {
		return null;
	}

	return <RootLayoutNav />;
}

const navigationTheme: Theme = {
	dark: true,
	colors: {
		primary: theme.accent,
		background: theme.page,
		card: theme.page,
		text: theme.textPrimary,
		border: theme.border,
		notification: theme.accent,
	},
	fonts: DefaultNavigationTheme.fonts,
};

const stackScreenOptions = {
	headerShown: false,
	contentStyle: { backgroundColor: theme.page },
	animation: "slide_from_right",
} as const;

function RootLayoutNav() {
	const pathname = usePathname();
	const user = useAuthStore((state) => state.user);
	const initializePendingUploads = useEventStore((state) => state.initializePendingUploads);
	const initializeSubscription = useSubscriptionStore((state) => state.initialize);

	useEffect(() => {
		setupNotificationHandler();
	}, []);

	useEffect(() => {
		void initializePendingUploads(user?.id ?? null);
	}, [initializePendingUploads, user?.id]);

	useEffect(() => {
		setTelemetryContext({ userId: user?.id ?? null });
		setSentryUser(user?.id ?? null);
		identifyUser(user?.id ?? null);
		if (user?.id) {
			traceEvent("app.user_context.ready", { userId: user.id });
		}
	}, [user?.id]);

	useEffect(() => {
		traceScreen(pathname);
		trackScreen(normalizeRoute(pathname));
	}, [pathname]);

	useEffect(() => {
		if (!user?.id) return;
		registerForPushNotifications().then((token) => {
			if (token) {
				savePushToken(user.id, token);
			}
		});
		initializeSubscription(user.id);
	}, [user?.id, initializeSubscription]);

	useEffect(() => {
		if (!user?.id) return;
		let cancelled = false;

		const configureWith = async (
			session:
				| { user: { id: string }; access_token?: string; refresh_token?: string }
				| null
				| undefined,
			source: string
		) => {
			if (cancelled || !session || session.user.id !== useAuthStore.getState().user?.auth_user_id)
				return;
			const bearer = session?.access_token;
			const refreshToken = session?.refresh_token;
			const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL ?? "";
			const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? "";
			if (!bearer || !supabaseUrl || !anonKey) {
				logger.warn("Recapd uploader configure skipped (missing config)", { source });
				return;
			}
			await configureRecapdUploader({ supabaseUrl, anonKey, bearerToken: bearer, refreshToken });
			traceEvent("recapd.uploader.configured", { source });
		};

		(async () => {
			const { data: sessionData } = await supabase.auth.getSession();
			await configureWith(sessionData.session, "initial");
		})();

		const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
			if (event === "TOKEN_REFRESHED" || event === "SIGNED_IN") {
				void configureWith(session, event);
			}
		});

		return () => {
			cancelled = true;
			authSub.subscription.unsubscribe();
		};
	}, [user?.id]);

	useEffect(() => {
		traceEvent("app.state.changed", { state: AppState.currentState });
		const subscription = AppState.addEventListener("change", (state) => {
			traceEvent("app.state.changed", { state });
			if (state === "active") {
				void flushTelemetryQueue();
				if (!useAuthStore.getState().user) {
					void useAuthStore.getState().initializeAuth();
				}
			}
			if (state === "background" || state === "inactive") {
				void flushTelemetryQueue(true);
				void refreshUploaderConfig();
			}
		});
		const memoryWarningSubscription = AppState.addEventListener(
			"memoryWarning" as Parameters<typeof AppState.addEventListener>[0],
			() => {
				traceEvent("app.memory.warning");
				void ExpoImage.clearMemoryCache();
			}
		);

		return () => {
			subscription.remove();
			memoryWarningSubscription.remove();
		};
	}, []);

	useEffect(() => {
		if (!user?.id) return;
		const processPendingUploads = useEventStore.getState().processPendingUploads;
		const teardown = installUploadQueueKicker(() => processPendingUploads());
		return teardown;
	}, [user?.id]);

	useEffect(() => {
		if (!user?.id) return;
		let uninstall: (() => Promise<void>) | null = null;
		void installBackgroundUploadTask(async () => {
			await useEventStore.getState().processPendingUploads();
		}).then((fn) => {
			uninstall = fn;
		});
		return () => {
			void uninstall?.();
		};
	}, [user?.id]);

	return (
		<SafeAreaProvider>
			<ThemeProvider value={navigationTheme}>
				<StatusBar barStyle="light-content" backgroundColor="transparent" translucent />
				<Stack screenOptions={stackScreenOptions}>
					<Stack.Screen name="(tabs)" options={{ headerShown: false }} />
					<Stack.Screen
						name="event/create"
						options={{ headerShown: false, presentation: "modal" }}
					/>
					<Stack.Screen name="event/join" options={{ headerShown: false, presentation: "modal" }} />
					<Stack.Screen name="event/[id]" options={{ headerShown: false }} />
					<Stack.Screen name="event/edit/[id]" options={{ headerShown: false }} />
					<Stack.Screen
						name="event/share/[id]"
						options={{ headerShown: false, presentation: "modal" }}
					/>
					<Stack.Screen
						name="contribute/[eventId]"
						options={{ headerShown: false, presentation: "modal" }}
					/>
					<Stack.Screen
						name="onboarding"
						options={{
							headerShown: false,
							presentation: "modal",
							gestureEnabled: false,
						}}
					/>
				</Stack>
			</ThemeProvider>
		</SafeAreaProvider>
	);
}

export default Sentry.wrap(RootLayout);
