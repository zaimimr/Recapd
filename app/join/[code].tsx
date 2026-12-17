import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, StyleSheet, Text } from "react-native";
import JoinAlbumPreview from "@/components/JoinAlbumPreview";
import { Button, EmptyState, NavBar, Screen, ScreenScroll } from "@/components/ui";
import { space, theme, type } from "@/constants/theme";
import { logger } from "@/lib/logger";
import {
	EVENT_NOT_FOUND_ERROR,
	type EventWithParticipants,
	useEventStore,
} from "@/store/eventStore";

export default function JoinByCodeScreen() {
	const router = useRouter();
	const { code: rawCode } = useLocalSearchParams<{ code: string }>();
	const code =
		rawCode
			?.toUpperCase()
			.replace(/[^A-Z0-9]/g, "")
			.slice(0, 6) || "";

	const { fetchEventByCode, isLoading, error, clearError } = useEventStore();

	const [eventPreview, setEventPreview] = useState<EventWithParticipants | null>(null);
	const [lookupDone, setLookupDone] = useState(false);

	// Auto-lookup event on mount
	useEffect(() => {
		async function lookupEvent() {
			if (code.length === 6 && !lookupDone) {
				clearError();
				try {
					const event = await fetchEventByCode(code);
					setLookupDone(true);
					if (event) {
						setEventPreview(event);
					}
				} catch {
					logger.error("Event lookup failed");
					setLookupDone(true);
				}
			}
		}
		lookupEvent();
	}, [code, lookupDone, clearError, fetchEventByCode]);

	function handleEnterDifferentCode() {
		router.replace("/event/join");
	}

	if (isLoading && !lookupDone) {
		return (
			<Screen style={styles.centered}>
				<ActivityIndicator size="large" color={theme.accent} />
				<Text style={styles.loadingText}>Looking up the album…</Text>
			</Screen>
		);
	}

	if (lookupDone && !eventPreview && error && error !== EVENT_NOT_FOUND_ERROR) {
		return (
			<Screen edges="both">
				<NavBar title="Join album" onBack={handleEnterDifferentCode} />
				<EmptyState
					icon="wifi-off"
					title="Couldn't load the album"
					body="Check your connection and try again."
					action={<Button label="Try again" onPress={() => setLookupDone(false)} />}
				/>
			</Screen>
		);
	}

	if (lookupDone && !eventPreview) {
		return (
			<Screen edges="both">
				<NavBar title="Join album" onBack={handleEnterDifferentCode} />
				<EmptyState
					icon="alert-circle"
					title="No album with that code"
					body={`Nothing matches "${code}". It may have expired, or the code was mistyped.`}
					action={<Button label="Enter a different code" onPress={handleEnterDifferentCode} />}
				/>
			</Screen>
		);
	}

	if (eventPreview) {
		return (
			<Screen edges="both">
				<NavBar title="Join album" onBack={handleEnterDifferentCode} />
				<KeyboardAvoidingView
					style={styles.flex}
					behavior={Platform.OS === "ios" ? "padding" : "height"}
				>
					<ScreenScroll contentContainerStyle={styles.content}>
						<JoinAlbumPreview event={eventPreview} />
						<Button
							label="Use a different code"
							variant="ghost"
							size="md"
							onPress={handleEnterDifferentCode}
						/>
					</ScreenScroll>
				</KeyboardAvoidingView>
			</Screen>
		);
	}

	return (
		<Screen style={styles.centered}>
			<ActivityIndicator size="large" color={theme.accent} />
		</Screen>
	);
}

const styles = StyleSheet.create({
	flex: {
		flex: 1,
	},
	centered: {
		alignItems: "center",
		justifyContent: "center",
		gap: space.lg,
	},
	loadingText: {
		...type.body,
		color: theme.textMuted,
	},
	content: {
		paddingHorizontal: space.lg,
		paddingTop: space.sm,
		paddingBottom: space.xxl,
		gap: space.lg,
	},
});
