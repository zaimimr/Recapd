import PostHog from "posthog-react-native";

const POSTHOG_KEY =
	process.env.EXPO_PUBLIC_POSTHOG_KEY ?? "phc_D8c5745dsWj3iDsNj8M56fho7B2RiYERTRLBEGv4UyL9";
const POSTHOG_HOST = "https://eu.i.posthog.com";

type Props = Record<string, string | number | boolean | null>;

let client: PostHog | null = null;

function getClient(): PostHog | null {
	if (client || process.env.NODE_ENV === "test") return client;
	try {
		client = new PostHog(POSTHOG_KEY, {
			host: POSTHOG_HOST,
			captureAppLifecycleEvents: true,
		});
	} catch {
		client = null;
	}
	return client;
}

export function track(event: string, properties?: Props): void {
	getClient()?.capture(event, properties);
}

function withoutIdentifiers(text: string): string {
	return text
		.replace(/\S*[/\\]\S*/g, "")
		.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 80);
}

export function trackUploadFailure(error: string): void {
	track("upload_failed", { reason: withoutIdentifiers(error) || "unknown" });
}

export function trackError(message: string, info?: { cause: string; detail: string | null }): void {
	track("error_logged", {
		message: withoutIdentifiers(message) || "unknown",
		cause: info?.cause ?? "app",
		detail: info?.detail ? withoutIdentifiers(info.detail) : null,
	});
}

export function trackScreen(route: string): void {
	getClient()?.screen(route);
}

export function identifyUser(userId: string | null): void {
	const posthog = getClient();
	if (!posthog) return;
	if (userId) {
		posthog.identify(userId);
	} else {
		posthog.reset();
	}
}
