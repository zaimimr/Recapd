import { useRouter } from "expo-router";
import { useState } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import { Button, Card, Eyebrow, Field, Pill } from "@/components/ui";
import Icon from "@/components/ui/Icon";
import { space, theme, type } from "@/constants/theme";
import { SUBSCRIPTIONS_ENABLED } from "@/lib/billing/config";
import { formatLocalizedDate, formatLocalizedTimeRange } from "@/lib/utils";
import { useAuthStore } from "@/store/authStore";
import {
	EVENT_FULL_ERROR,
	type EventWithParticipants,
	REMOVED_BY_HOST_ERROR,
	useEventStore,
} from "@/store/eventStore";
import { useSubscriptionPlans } from "@/store/subscriptionStore";
import { getParticipantLimit } from "@/types/subscription";

export default function JoinAlbumPreview({ event }: { event: EventWithParticipants }) {
	const router = useRouter();
	const user = useAuthStore((state) => state.user);
	const createUser = useAuthStore((state) => state.createUser);
	const authLoading = useAuthStore((state) => state.isLoading);
	const { joinEvent, isLoading } = useEventStore();
	const plans = useSubscriptionPlans();

	const [displayName, setDisplayName] = useState("");
	const [nameError, setNameError] = useState("");
	const [refusedAsFull, setRefusedAsFull] = useState(false);

	const participantLimit = getParticipantLimit(event.hostIsPro, plans);
	const hasLimit = SUBSCRIPTIONS_ENABLED && participantLimit !== Number.POSITIVE_INFINITY;
	const isEventFull =
		refusedAsFull || (hasLimit && (event.participant_count || 0) >= participantLimit);
	const isJoining = isLoading || authLoading;
	const canJoin = user || displayName.trim().length >= 2;

	async function handleJoin() {
		let currentUser = user;

		if (!currentUser) {
			const trimmedName = displayName.trim();

			if (trimmedName.length < 2) {
				setNameError("Name must be at least 2 characters");
				return;
			}

			if (trimmedName.length > 30) {
				setNameError("Name must be 30 characters or less");
				return;
			}

			setNameError("");
			currentUser = await createUser(trimmedName);

			if (!currentUser) {
				Alert.alert("Error", "Failed to create profile. Please try again.");
				return;
			}
		}

		const success = await joinEvent(event.id, currentUser.id, event.join_code);

		if (success) {
			router.replace(`/event/${event.id}?justJoined=true`);
		} else if (useEventStore.getState().error === EVENT_FULL_ERROR) {
			setRefusedAsFull(true);
		} else if (useEventStore.getState().error === REMOVED_BY_HOST_ERROR) {
			Alert.alert("Can't join", "The host removed you from this album.");
		} else {
			Alert.alert("Error", "Failed to join event. Please try again.");
		}
	}

	return (
		<>
			<Card>
				<Eyebrow>You're invited to</Eyebrow>
				<Text style={styles.previewTitle}>{event.title}</Text>
				<Text style={styles.previewMeta}>
					{formatLocalizedDate(event.starts_at, {
						weekday: "long",
						month: "long",
						day: "numeric",
					})}
					{"\n"}
					{formatLocalizedTimeRange(event.starts_at, event.ends_at)}
				</Text>
				<View style={styles.previewPills}>
					<Pill
						label={`${event.participant_count || 0} ${
							event.participant_count === 1 ? "guest" : "guests"
						}`}
						icon="users"
					/>
					{event.hostDisplayName ? <Pill label={`Hosted by ${event.hostDisplayName}`} /> : null}
				</View>
			</Card>

			{isEventFull ? (
				<Card accent style={styles.fullCard}>
					<View style={styles.fullRow}>
						<Icon name="alert-circle" size={18} color={theme.danger} />
						<Text style={styles.fullText}>
							{hasLimit
								? `This album is at its ${participantLimit}-guest limit. Ask the host to upgrade for more spots.`
								: "This album is full. Ask the host to upgrade for more spots."}
						</Text>
					</View>
				</Card>
			) : null}

			{!user && !isEventFull ? (
				<Field
					label="What should we call you?"
					placeholder="Your first name"
					value={displayName}
					onChangeText={(text) => {
						setDisplayName(text);
						setNameError("");
					}}
					error={nameError || null}
					hint="This is how you show up on the photos you add."
					autoCapitalize="words"
					autoCorrect={false}
					maxLength={30}
					returnKeyType="go"
					onSubmitEditing={handleJoin}
					accessibilityLabel="Your name"
				/>
			) : null}

			<Button
				label={isEventFull ? "Album is full" : "Join the album"}
				icon={isEventFull ? undefined : "log-in"}
				loading={isJoining}
				disabled={!canJoin || isEventFull}
				onPress={handleJoin}
			/>
		</>
	);
}

const styles = StyleSheet.create({
	previewTitle: {
		...type.title,
		color: theme.textPrimary,
		marginTop: space.sm,
	},
	previewMeta: {
		...type.body,
		color: theme.textMuted,
		marginTop: space.sm,
		lineHeight: 22,
	},
	previewPills: {
		flexDirection: "row",
		flexWrap: "wrap",
		gap: 6,
		marginTop: space.lg,
	},
	fullCard: {
		borderColor: theme.danger,
	},
	fullRow: {
		flexDirection: "row",
		gap: space.md,
		alignItems: "flex-start",
	},
	fullText: {
		...type.callout,
		color: theme.textMuted,
		flex: 1,
	},
});
