import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import { create } from "zustand";
import { hasActiveProfile } from "@/lib/activeProfile";
import { track } from "@/lib/analytics";
import { SUBSCRIPTIONS_ENABLED } from "@/lib/billing/config";
import { safeDate } from "@/lib/dateUtils";
import { logger } from "@/lib/logger";
import type { LocalPhoto } from "@/lib/mediaLibrary";
import { addUploadBreadcrumb } from "@/lib/sentry";
import type { UploadFailureReason } from "@/lib/storage";
import { createVideoThumbnailUri, deletePhotoGridThumbnail } from "@/lib/storage";
import { supabase } from "@/lib/supabase";
import {
	generateUploadId,
	type PendingUpload,
	processUploadQueue,
	setUploadCallbacks,
} from "@/lib/uploadQueue";
import { useAuthStore } from "@/store/authStore";
import { useSubscriptionStore } from "@/store/subscriptionStore";
import type {
	Event,
	EventInsert,
	EventParticipant,
	EventPreviewResult,
	EventUpdate,
	MediaItemWithUser,
} from "@/types/database";
import { getParticipantLimit } from "@/types/subscription";

const PENDING_UPLOADS_KEY = "recapd_pending_uploads";
const SCAN_MATCH_TOLERANCE_MS = 1000;
const VIDEO_DURATION_TOLERANCE_MS = 1500;
const VIDEO_THUMBNAIL_BATCH_SIZE = 3;
const MAX_PERSISTED_UPLOAD_ERROR_LENGTH = 256;

type PersistedPendingUpload = Omit<PendingUpload, "capturedAt" | "thumbnailUri"> & {
	capturedAt: string;
	thumbnailUri?: null;
};

async function generateUuid(): Promise<string> {
	const randomBytes = await Crypto.getRandomBytesAsync(16);

	// Set version 4 and RFC 4122 variant bits.
	randomBytes[6] = (randomBytes[6] & 0x0f) | 0x40;
	randomBytes[8] = (randomBytes[8] & 0x3f) | 0x80;

	const hex = Array.from(randomBytes)
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");

	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function createPersistedPendingUpload(upload: PendingUpload): PersistedPendingUpload {
	return {
		...upload,
		capturedAt: safeDate(upload.capturedAt).toISOString(),
		error:
			typeof upload.error === "string" && upload.error.length > MAX_PERSISTED_UPLOAD_ERROR_LENGTH
				? `${upload.error.slice(0, MAX_PERSISTED_UPLOAD_ERROR_LENGTH - 3)}...`
				: upload.error,
		// Generated thumbnails are transient UI state. Persisting them can serialize oversized URIs.
		thumbnailUri: null,
	};
}

function createMinimalPersistedPendingUpload(upload: PendingUpload): PersistedPendingUpload {
	return {
		id: upload.id,
		localUri: upload.localUri,
		objectName: upload.objectName,
		eventId: upload.eventId,
		userId: upload.userId,
		capturedAt: safeDate(upload.capturedAt).toISOString(),
		width: upload.width,
		height: upload.height,
		status: upload.status === "syncing" ? "pending" : upload.status,
		retryCount: upload.retryCount,
		assetId: upload.assetId,
		fileSize: upload.fileSize,
		mediaType: upload.mediaType,
		duration: upload.duration,
		latitude: upload.latitude,
		longitude: upload.longitude,
		thumbnailUri: null,
		thumbnailPath: upload.thumbnailPath ?? null,
		error: undefined,
		failureReason: undefined,
		startedAt: undefined,
		lastAttemptAt: undefined,
		finishedAt: undefined,
	};
}

function pendingKey(userId: string) {
	return `${PENDING_UPLOADS_KEY}:${userId}`;
}

async function persistPendingUploads(uploads: PendingUpload[], owner = uploads[0]?.userId) {
	if (!owner || uploads.some((upload) => upload.userId !== owner)) return;
	const snapshots = [
		uploads.map(createPersistedPendingUpload),
		uploads.map(createMinimalPersistedPendingUpload),
	];

	for (const snapshot of snapshots) {
		try {
			await AsyncStorage.setItem(pendingKey(owner), JSON.stringify(snapshot));
			return;
		} catch {
			// Fall through to a smaller snapshot. Pending upload persistence should never crash the app.
		}
	}

	logger.warn("Could not persist pending uploads");
}

async function mapWithConcurrency<T, R>(
	items: T[],
	concurrency: number,
	mapper: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	if (items.length === 0) return [];

	const results = new Array<R>(items.length);
	let nextIndex = 0;
	const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
		while (nextIndex < items.length) {
			const currentIndex = nextIndex;
			nextIndex += 1;
			results[currentIndex] = await mapper(items[currentIndex], currentIndex);
		}
	});

	await Promise.all(workers);
	return results;
}

function sortMediaItems(items: MediaItemWithUser[]) {
	return [...items].sort(
		(a, b) => new Date(a.captured_at).getTime() - new Date(b.captured_at).getTime()
	);
}

function upsertMediaItem(
	items: MediaItemWithUser[],
	newItem: MediaItemWithUser
): MediaItemWithUser[] {
	const index = items.findIndex(
		(item) => item.id === newItem.id || item.storage_path === newItem.storage_path
	);

	if (index >= 0) {
		const nextItems = [...items];
		nextItems[index] = {
			...nextItems[index],
			...newItem,
			uploader: newItem.uploader || nextItems[index].uploader,
		};
		return sortMediaItems(nextItems);
	}

	return sortMediaItems([...items, newItem]);
}

const MEDIA_PAGE_SIZE = 1000;

type MediaChange = (items: MediaItemWithUser[]) => MediaItemWithUser[];
type MediaLoad = {
	eventId: string;
	rerun: boolean;
	changes: MediaChange[];
	promise: Promise<void>;
};
let mediaLoad: MediaLoad | null = null;

async function fetchAllRows<T>(
	fetchPage: (
		from: number,
		to: number
	) => PromiseLike<{ data: T[] | null; error: unknown; count: number | null }>,
	onPartial?: (rows: T[]) => void
): Promise<T[]> {
	const rows: T[] = [];
	let total: number | null = null;
	for (;;) {
		const { data, error, count } = await fetchPage(rows.length, rows.length + MEDIA_PAGE_SIZE - 1);
		if (error) throw error;
		const page = data ?? [];
		total = count ?? total;
		rows.push(...page);
		const done = total !== null ? rows.length >= total : page.length < MEDIA_PAGE_SIZE;
		if (page.length === 0 || done) return rows;
		onPartial?.(rows);
	}
}

const MAX_SKELETON_CARDS = 2;

export function buildMergedTimeline(
	mediaItems: MediaItemWithUser[],
	pendingUploads: PendingUpload[],
	eventId: string
) {
	const pending = pendingUploads
		.filter((p) => p.eventId === eventId && p.status !== "skipped")
		.map((p) => ({
			id: p.id,
			event_id: p.eventId,
			uploaded_by_user_id: p.userId,
			captured_at: safeDate(p.capturedAt).toISOString(),
			uploaded_at: new Date().toISOString(),
			media_type: p.mediaType,
			width: p.width,
			height: p.height,
			duration_milliseconds: p.mediaType === "video" ? Math.round(p.duration || 0) : null,
			file_size_bytes: null,
			storage_path: "",
			thumbnail_path: p.thumbnailPath ?? null,
			blurhash: null,
			video_processed_at: null,
			visibility: "shared" as const,
			deleted_at: null,
			latitude: p.latitude ?? null,
			longitude: p.longitude ?? null,
			uploader: null,
			isPending: true,
			isSkeleton: p.status !== "failed",
			localUri: p.localUri,
			localThumbnailUri: p.thumbnailUri ?? null,
			syncStatus: p.status,
			retryCount: p.retryCount,
			error: p.error,
			failureReason: p.failureReason,
			startedAt: p.startedAt,
			lastAttemptAt: p.lastAttemptAt,
			finishedAt: p.finishedAt,
		}));

	const uploadedSection = mediaItems
		.map((m) => ({
			...m,
			isPending: false,
			isSkeleton: false,
			localUri: undefined,
			syncStatus: undefined,
		}))
		.sort((a, b) => new Date(a.captured_at).getTime() - new Date(b.captured_at).getTime());
	const sortedPending = [...pending].sort(
		(a, b) => new Date(a.captured_at).getTime() - new Date(b.captured_at).getTime()
	);
	const failedCards = sortedPending.filter((p) => !p.isSkeleton);
	const skeletonCards = sortedPending.filter((p) => p.isSkeleton).slice(0, MAX_SKELETON_CARDS);
	return [...uploadedSection, ...failedCards, ...skeletonCards];
}

function getCaptureTime(value: string | number | Date) {
	return new Date(value).getTime();
}

function scoreMediaMatch(
	localPhoto: LocalPhoto,
	uploadedPhoto: {
		captured_at: string;
		width: number | null;
		height: number | null;
		media_type?: string | null;
		duration_milliseconds: number | null;
	}
) {
	if (uploadedPhoto.media_type && uploadedPhoto.media_type !== localPhoto.mediaType) {
		return null;
	}

	const capturedAt = getCaptureTime(uploadedPhoto.captured_at);
	const timeDiff = Math.abs(localPhoto.creationTime - capturedAt);
	if (timeDiff > SCAN_MATCH_TOLERANCE_MS) {
		return null;
	}

	let score = timeDiff;

	if (uploadedPhoto.width != null && uploadedPhoto.height != null) {
		if (localPhoto.width !== uploadedPhoto.width || localPhoto.height !== uploadedPhoto.height) {
			return null;
		}
	}

	if (localPhoto.mediaType === "video" && uploadedPhoto.duration_milliseconds != null) {
		const durationDiff = Math.abs((localPhoto.duration || 0) - uploadedPhoto.duration_milliseconds);
		if (durationDiff > VIDEO_DURATION_TOLERANCE_MS) {
			return null;
		}
		score += durationDiff;
	}

	return score;
}

function matchLocalToUploaded(
	localPhotos: LocalPhoto[],
	uploadedPhotos: Parameters<typeof scoreMediaMatch>[1][]
): Set<string> {
	const uploadedCandidates = uploadedPhotos
		.map((photo) => ({
			...photo,
			capturedAt: new Date(photo.captured_at).getTime(),
		}))
		.sort((a, b) => a.capturedAt - b.capturedAt);
	const matchedUploadedIndexes = new Set<number>();
	const uploadedLocalIds = new Set<string>();
	const sortedLocalPhotos = [...localPhotos].sort((a, b) => a.creationTime - b.creationTime);
	for (const localPhoto of sortedLocalPhotos) {
		let bestIndex = -1;
		let bestScore = Number.POSITIVE_INFINITY;

		for (let i = 0; i < uploadedCandidates.length; i++) {
			if (matchedUploadedIndexes.has(i)) continue;
			const score = scoreMediaMatch(localPhoto, uploadedCandidates[i]);
			if (score === null) continue;
			if (score < bestScore) {
				bestScore = score;
				bestIndex = i;
			}
		}

		if (bestIndex >= 0) {
			matchedUploadedIndexes.add(bestIndex);
			uploadedLocalIds.add(localPhoto.id);
		}
	}

	return uploadedLocalIds;
}

async function migratePendingUploads() {
	const raw = await AsyncStorage.getItem(PENDING_UPLOADS_KEY);
	if (!raw) return;
	let legacy: PersistedPendingUpload[];
	try {
		legacy = JSON.parse(raw);
		if (!Array.isArray(legacy)) throw new Error("Invalid upload queue");
	} catch {
		await AsyncStorage.removeItem(PENDING_UPLOADS_KEY);
		return;
	}
	for (const owner of new Set(legacy.map((item) => item.userId))) {
		if (!owner) continue;
		const key = pendingKey(owner);
		if ((await AsyncStorage.getItem(key)) === null) {
			await AsyncStorage.setItem(
				key,
				JSON.stringify(legacy.filter((item) => item.userId === owner))
			);
		}
	}
	await AsyncStorage.removeItem(PENDING_UPLOADS_KEY);
}

let migrating: Promise<void> | null = null;
let pendingCreation: { requestKey: string; eventId: string; joinCode: string } | null = null;
async function loadPendingUploads(owner: string): Promise<PendingUpload[]> {
	migrating ??= migratePendingUploads().finally(() => {
		migrating = null;
	});
	await migrating;
	const data = await AsyncStorage.getItem(pendingKey(owner));
	if (!data) return [];
	try {
		const uploads = JSON.parse(data);
		return uploads
			.filter((u: PersistedPendingUpload) => u.userId === owner)
			.map((u: PersistedPendingUpload) => ({
				...u,
				capturedAt: safeDate(u.capturedAt),
				status: u.status === "syncing" ? "pending" : u.status,
				thumbnailUri: null,
			}));
	} catch {
		logger.warn("Corrupted pending uploads data, clearing local queue");
		await AsyncStorage.removeItem(pendingKey(owner));
		return [];
	}
}

export const EVENT_NOT_FOUND_ERROR = "Event not found";
export const EVENT_FULL_ERROR = "Event is full";
export const REMOVED_BY_HOST_ERROR = "Removed by host";

export interface ParticipantWithUser extends EventParticipant {
	user?: { display_name: string } | null;
}

export interface EventWithParticipants extends Event {
	participants?: ParticipantWithUser[];
	participant_count?: number;
	userRole?: "host" | "guest";
	hostIsPro?: boolean;
	hostDisplayName?: string;
	coverPath?: string | null;
	photoCount?: number;
	videoCount?: number;
}

export interface ParticipantWithStats {
	userId: string;
	displayName: string;
	role: "host" | "guest";
	photoCount: number;
	joinedAt: string;
	noPhotosToUpload: boolean;
}

interface EventState {
	events: EventWithParticipants[];
	currentEvent: EventWithParticipants | null;
	mediaItems: MediaItemWithUser[];
	mediaLoadedEventId: string | null;
	pendingUploads: PendingUpload[];
	isLoading: boolean;
	error: string | null;
	fetchUserEvents: (userId: string) => Promise<void>;
	fetchEventByCode: (joinCode: string) => Promise<EventWithParticipants | null>;
	fetchEventById: (eventId: string) => Promise<EventWithParticipants | null>;
	createEvent: (
		event: Omit<EventInsert, "join_code" | "expires_at">,
		userId: string
	) => Promise<Event | null>;
	updateEvent: (eventId: string, updates: Partial<EventUpdate>) => Promise<boolean>;
	joinEvent: (
		eventId: string,
		userId: string,
		joinCode: string,
		nickname?: string
	) => Promise<boolean>;
	fetchMediaItems: (eventId: string) => Promise<void>;
	subscribeToMediaItems: (eventId: string) => () => void;
	subscribeToParticipants: (eventId: string) => () => void;
	subscribeToEvent: (eventId: string) => () => void;
	subscribeToUserEvents: (userId: string) => () => void;
	setCurrentEvent: (event: EventWithParticipants | null) => void;
	clearError: () => void;
	addPendingUploads: (
		photos: LocalPhoto[],
		eventId: string,
		userId: string
	) => Promise<{ added: number; skipped: number }>;
	processPendingUploads: () => Promise<void>;
	retryFailedUpload: (id: string) => void;
	skipPendingUpload: (id: string) => Promise<void>;
	removePendingUpload: (id: string) => void;
	clearAllPendingUploads: () => Promise<void>;
	deletePhoto: (mediaItemId: string, eventId: string) => Promise<boolean>;
	deleteEvent: (eventId: string, userId: string) => Promise<boolean>;
	fetchParticipantStats: (eventId: string) => Promise<ParticipantWithStats[]>;
	getMergedTimeline: (eventId: string) => (MediaItemWithUser & {
		isPending?: boolean;
		isSkeleton?: boolean;
		localUri?: string;
		localThumbnailUri?: string | null;
		syncStatus?: string;
		retryCount?: number;
		error?: string;
		failureReason?: UploadFailureReason;
	})[];
	initializePendingUploads: (userId?: string | null) => Promise<void>;
	resetLocalData: (userId: string) => Promise<void>;
	getUploadedPhotoIdsForEvent: (
		eventId: string,
		userId: string,
		localPhotos: LocalPhoto[]
	) => Promise<Set<string>>;
	getAlbumPhotoIdsForEvent: (eventId: string, localPhotos: LocalPhoto[]) => Promise<Set<string>>;
	markNoPhotosToUpload: (eventId: string, userId: string) => Promise<boolean>;
	getNoPhotosToUpload: (eventId: string, userId: string) => Promise<boolean>;
	leaveEvent: (
		eventId: string,
		userId: string,
		removeMedia?: boolean
	) => Promise<{ success: boolean; isLastHost?: boolean }>;
	removeParticipant: (
		eventId: string,
		targetUserId: string,
		hostUserId: string
	) => Promise<boolean>;
}

function generateJoinCode(): string {
	const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	let code = "";
	for (let i = 0; i < 6; i++) {
		code += chars.charAt(Math.floor(Math.random() * chars.length));
	}
	return code;
}

const mediaRefetchTimers = new Map<string, ReturnType<typeof setTimeout>>();
const mediaRefetchWindowStart = new Map<string, number>();
const MEDIA_REFETCH_DEBOUNCE_MS = 1000;
const MEDIA_REFETCH_MAX_WAIT_MS = 2500;
function scheduleMediaRefetch(eventId: string, run: () => void) {
	const existing = mediaRefetchTimers.get(eventId);
	if (existing) clearTimeout(existing);

	const now = Date.now();
	const windowStart = mediaRefetchWindowStart.get(eventId) ?? now;
	if (!mediaRefetchWindowStart.has(eventId)) {
		mediaRefetchWindowStart.set(eventId, now);
	}

	const fire = () => {
		mediaRefetchTimers.delete(eventId);
		mediaRefetchWindowStart.delete(eventId);
		run();
	};

	if (now - windowStart >= MEDIA_REFETCH_MAX_WAIT_MS) {
		fire();
		return;
	}

	mediaRefetchTimers.set(eventId, setTimeout(fire, MEDIA_REFETCH_DEBOUNCE_MS));
}

export const useEventStore = create<EventState>((set, get) => {
	let queueGeneration = 0;
	const applyMediaChange = (change: MediaChange) => {
		mediaLoad?.changes.push(change);
		set((state) => ({ mediaItems: change(state.mediaItems) }));
	};
	const loadMediaItems = async (load: MediaLoad) => {
		const { eventId } = load;
		const show = (rows: MediaItemWithUser[], complete: boolean) => {
			if (mediaLoad !== load) return;
			const unique = [...new Map(rows.map((row) => [row.id, row])).values()];
			set({
				mediaItems: load.changes.reduce((items, change) => change(items), sortMediaItems(unique)),
				isLoading: false,
				...(complete && { mediaLoadedEventId: eventId }),
			});
		};
		try {
			set({ isLoading: true, error: null });
			const refreshing = get().mediaLoadedEventId === eventId;
			const rows = await fetchAllRows(
				(from, to) =>
					supabase
						.from("media_items")
						.select(
							"*, uploader:users!uploaded_by_user_id(display_name)",
							from === 0 ? { count: "exact" } : undefined
						)
						.eq("event_id", eventId)
						.eq("visibility", "shared")
						.order("captured_at", { ascending: true })
						.order("id", { ascending: true })
						.range(from, to),
				refreshing ? undefined : (partial) => show(partial as MediaItemWithUser[], false)
			);
			show(rows as MediaItemWithUser[], true);
		} catch (error) {
			if (mediaLoad === load) {
				logger.error("Fetch media items error", error, { eventId });
				set({ error: "Failed to load photos", isLoading: false });
			}
		}
		if (mediaLoad !== load) return;
		mediaLoad = null;
		if (load.rerun) await get().fetchMediaItems(eventId);
	};
	setUploadCallbacks({
		getUploads: () => get().pendingUploads,
		onComplete: async (upload, result) => {
			const currentUpload = get().pendingUploads.find((u) => u.id === upload.id);
			if (!currentUpload || currentUpload.userId !== upload.userId) return;
			const remainingUploads = get().pendingUploads.filter((u) => u.id !== upload.id);
			set({ pendingUploads: remainingUploads });
			await persistPendingUploads(remainingUploads, upload.userId);
			void deletePhotoGridThumbnail(upload.id);

			if (useAuthStore.getState().user?.id !== upload.userId) return;

			if (currentUpload.status === "skipped") {
				return;
			}

			if (result.mediaItem) {
				applyMediaChange((items) => upsertMediaItem(items, result.mediaItem as MediaItemWithUser));
			} else {
				// Native uploads insert the row themselves and realtime delivers it.
				// Coalesce refetches so a burst of completions doesn't trigger one
				// full grid refetch per item.
				scheduleMediaRefetch(upload.eventId, () => {
					get()
						.fetchMediaItems(upload.eventId)
						.catch((error) => {
							logger.error("Failed to refresh media items after upload", error, {
								eventId: upload.eventId,
							});
						});
				});
			}
		},
		onFailed: async (upload, error, failureReason) => {
			const newUploads = get().pendingUploads.map((u) =>
				u.id === upload.id
					? {
							...u,
							status: "failed" as const,
							error,
							failureReason,
							finishedAt: new Date().toISOString(),
						}
					: u
			);
			set({ pendingUploads: newUploads });
			await persistPendingUploads(newUploads);
		},
		onStatusChange: async (id, updates) => {
			const newUploads = get().pendingUploads.map((u) => (u.id === id ? { ...u, ...updates } : u));
			set({ pendingUploads: newUploads });
			await persistPendingUploads(newUploads);
		},
	});

	return {
		events: [],
		currentEvent: null,
		mediaItems: [],
		mediaLoadedEventId: null,
		pendingUploads: [],
		isLoading: false,
		error: null,

		fetchUserEvents: async (userId: string) => {
			try {
				set({ isLoading: true, error: null });

				const { data: participations, error: partError } = await supabase
					.from("event_participants")
					.select("event_id, role")
					.eq("user_id", userId);

				if (partError) throw partError;

				if (!participations || participations.length === 0) {
					set({ events: [], isLoading: false });
					return;
				}

				const eventIds = participations.map((p) => p.event_id);
				const roleMap = new Map(participations.map((p) => [p.event_id, p.role]));

				const { data: events, error: eventsError } = await supabase
					.from("events")
					.select("*")
					.in("id", eventIds)
					.order("starts_at", { ascending: false });

				if (eventsError) throw eventsError;

				const { data: summaries } = await supabase.rpc("event_media_summaries", {
					p_event_ids: eventIds,
				});

				const summaryByEvent = new Map((summaries || []).map((row) => [row.event_id, row]));

				const eventsWithCounts = await Promise.all(
					(events || []).map(async (event) => {
						const { count } = await supabase
							.from("event_participants")
							.select("*", { count: "exact", head: true })
							.eq("event_id", event.id);

						return {
							...(event as Event),
							participant_count: count || 0,
							userRole: roleMap.get(event.id) as "host" | "guest",
							coverPath: summaryByEvent.get(event.id)?.cover_path ?? null,
							photoCount: summaryByEvent.get(event.id)?.photo_count || 0,
							videoCount: summaryByEvent.get(event.id)?.video_count || 0,
						};
					})
				);

				set({ events: eventsWithCounts, isLoading: false });
			} catch (error) {
				logger.error("Fetch events error", error, { userId });
				set({ error: "Failed to load events", isLoading: false });
			}
		},

		fetchEventByCode: async (joinCode: string) => {
			try {
				set({ isLoading: true, error: null });

				const { data, error } = await supabase.rpc("get_event_preview", {
					join_code_input: joinCode.toUpperCase(),
				});

				if (error) {
					throw error;
				}

				const preview = (data as EventPreviewResult[] | null)?.[0];
				if (!preview) {
					set({ error: EVENT_NOT_FOUND_ERROR, isLoading: false });
					return null;
				}

				const eventWithCount: EventWithParticipants = {
					location: null,
					dress_code: null,
					details: null,
					schedule: [],
					...(preview as Omit<Event, "location" | "dress_code" | "details" | "schedule">),
					participant_count: preview.participant_count || 0,
					hostIsPro: preview.host_is_pro,
				};
				set({ isLoading: false });
				return eventWithCount;
			} catch {
				logger.error("Fetch event by code error");
				set({ error: "Failed to find event", isLoading: false });
				return null;
			}
		},

		fetchEventById: async (eventId: string) => {
			try {
				set({ isLoading: true, error: null });

				const { data, error } = await supabase
					.from("events")
					.select("*")
					.eq("id", eventId)
					.single();

				if (error) throw error;

				const { data: participants } = await supabase
					.from("event_participants")
					.select("*, user:users(display_name)")
					.eq("event_id", eventId);

				const host = participants?.find((p) => p.role === "host");
				let hostIsPro = Boolean((data as Event).event_pass_at);
				let hostDisplayName = "the host";

				if (host) {
					const { data: hostUser } = await supabase
						.from("users")
						.select("subscription_tier, display_name")
						.eq("id", host.user_id)
						.single();

					if (hostUser) {
						hostIsPro = hostIsPro || hostUser.subscription_tier === "pro";
						hostDisplayName = hostUser.display_name || "the host";
					}
				}

				const eventWithParticipants: EventWithParticipants = {
					...(data as Event),
					participants: (participants || []) as ParticipantWithUser[],
					participant_count: participants?.length || 0,
					hostIsPro,
					hostDisplayName,
				};

				set({ currentEvent: eventWithParticipants, isLoading: false });
				return eventWithParticipants;
			} catch (error) {
				logger.error("Fetch event by id error", error, { eventId });
				set({ error: "Failed to load event", isLoading: false });
				return null;
			}
		},

		createEvent: async (eventData, userId) => {
			const requestKey = JSON.stringify([userId, eventData]);
			try {
				set({ isLoading: true, error: null });

				if (pendingCreation?.requestKey !== requestKey) {
					pendingCreation = {
						requestKey,
						eventId: await generateUuid(),
						joinCode: generateJoinCode(),
					};
				}
				const { eventId, joinCode } = pendingCreation;

				const insertData: EventInsert = {
					id: eventId,
					...eventData,
					join_code: joinCode,
					created_by_user_id: userId,
				};

				const { error } = await supabase.rpc("create_event_with_host", { p_event: insertData });

				if (error) {
					if (error.code === "23505" || error.code === "42501") pendingCreation = null;
					throw error;
				}

				const createdEvent = await get().fetchEventById(eventId);
				if (!createdEvent) {
					throw new Error("Created event could not be loaded");
				}

				pendingCreation = null;
				set({ isLoading: false });
				track("event_created");
				return createdEvent;
			} catch (error) {
				logger.error("Create event error", error, { userId });
				set({ error: "Failed to create event", isLoading: false });
				return null;
			}
		},

		updateEvent: async (eventId: string, updates: Partial<EventUpdate>) => {
			try {
				set({ isLoading: true, error: null });

				const { error } = await supabase.from("events").update(updates).eq("id", eventId);

				if (error) throw error;

				await get().fetchEventById(eventId);
				set({ isLoading: false });
				return true;
			} catch (error) {
				logger.error("Update event error", error, { eventId });
				set({ error: "Failed to update event", isLoading: false });
				return false;
			}
		},

		joinEvent: async (eventId: string, userId: string, joinCode: string, nickname?: string) => {
			try {
				set({ isLoading: true, error: null });

				const { data: existing, error: existingError } = await supabase
					.from("event_participants")
					.select("id")
					.eq("event_id", eventId)
					.eq("user_id", userId)
					.single();

				if (existing) {
					set({ isLoading: false });
					return true;
				}

				if (existingError && existingError.code !== "PGRST116") {
					throw existingError;
				}

				if (SUBSCRIPTIONS_ENABLED) {
					const plans = useSubscriptionStore.getState().plans;
					const { count: currentCount } = await supabase
						.from("event_participants")
						.select("*", { count: "exact", head: true })
						.eq("event_id", eventId);

					const { data: eventData } = await supabase
						.from("events")
						.select("created_by_user_id, title")
						.eq("id", eventId)
						.single();

					if (eventData?.created_by_user_id) {
						const { data: hostUser } = await supabase
							.from("users")
							.select("subscription_tier")
							.eq("id", eventData.created_by_user_id)
							.single();

						const participantLimit = getParticipantLimit(
							hostUser?.subscription_tier === "pro",
							plans
						);

						if ((currentCount || 0) >= participantLimit) {
							set({ error: EVENT_FULL_ERROR, isLoading: false });
							return false;
						}
					}
				}

				const { data: joinedEventId, error } = await supabase.rpc("join_event_with_code", {
					p_code: joinCode,
					p_nickname: nickname ?? null,
				});

				if (error) {
					if (error.message?.includes("removed_by_host")) {
						set({ error: REMOVED_BY_HOST_ERROR, isLoading: false });
						return false;
					}
					if (
						error.code === "42501" ||
						error.message?.toLowerCase().includes("row-level security")
					) {
						set({ error: EVENT_FULL_ERROR, isLoading: false });
						return false;
					}
					throw error;
				}
				if (!joinedEventId) throw new Error("Invite code no longer valid");

				set({ isLoading: false });
				track("event_joined");
				return true;
			} catch (error) {
				logger.error("Join event error", error, { eventId, userId });
				set({ error: "Failed to join event", isLoading: false });
				return false;
			}
		},

		fetchMediaItems: (eventId: string) => {
			if (mediaLoad?.eventId === eventId) {
				mediaLoad.rerun = true;
				return mediaLoad.promise;
			}
			const load: MediaLoad = { eventId, rerun: false, changes: [], promise: Promise.resolve() };
			mediaLoad = load;
			load.promise = loadMediaItems(load);
			return load.promise;
		},

		subscribeToMediaItems: (eventId: string) => {
			const channel = supabase
				.channel(`media_items:${eventId}`)
				.on(
					"postgres_changes",
					{
						event: "*",
						schema: "public",
						table: "media_items",
						filter: `event_id=eq.${eventId}`,
					},
					async (payload) => {
						if (payload.eventType === "INSERT") {
							const newItem = payload.new as MediaItemWithUser;
							if (newItem.visibility === "shared") {
								if (newItem.uploaded_by_user_id) {
									const { data: userData } = await supabase
										.from("users")
										.select("display_name")
										.eq("id", newItem.uploaded_by_user_id)
										.single();
									newItem.uploader = userData ?? { display_name: "Unknown" };
								}
								applyMediaChange((items) => upsertMediaItem(items, newItem));
							}
						} else if (payload.eventType === "DELETE") {
							const oldItem = payload.old as { id: string };
							applyMediaChange((items) => items.filter((item) => item.id !== oldItem.id));
						} else if (payload.eventType === "UPDATE") {
							const updatedItem = payload.new as MediaItemWithUser;
							if (updatedItem.visibility !== "shared") {
								applyMediaChange((items) => items.filter((item) => item.id !== updatedItem.id));
							} else {
								applyMediaChange((items) => upsertMediaItem(items, updatedItem));
							}
						}
					}
				)
				.subscribe();

			return () => {
				supabase.removeChannel(channel);
			};
		},

		subscribeToParticipants: (eventId: string) => {
			const channel = supabase
				.channel(`participants:${eventId}`)
				.on(
					"postgres_changes",
					{
						event: "*",
						schema: "public",
						table: "event_participants",
						filter: `event_id=eq.${eventId}`,
					},
					async (payload) => {
						const { currentEvent } = get();
						if (!currentEvent || currentEvent.id !== eventId) return;

						if (payload.eventType === "INSERT") {
							const newParticipant = payload.new as EventParticipant;
							const { data: userData } = await supabase
								.from("users")
								.select("display_name")
								.eq("id", newParticipant.user_id)
								.single();

							if (!userData) return;

							const alreadyPresent = (currentEvent.participants || []).some(
								(p) => p.user_id === newParticipant.user_id
							);
							if (alreadyPresent) return;

							const participantWithUser = {
								...newParticipant,
								user: userData,
							};

							const nextParticipants = [...(currentEvent.participants || []), participantWithUser];
							set({
								currentEvent: {
									...currentEvent,
									participants: nextParticipants,
									participant_count: nextParticipants.length,
								},
							});
						} else if (payload.eventType === "DELETE") {
							const oldParticipant = payload.old as { user_id: string };
							const remainingParticipants = (currentEvent.participants || []).filter(
								(p) => p.user_id !== oldParticipant.user_id
							);
							set({
								currentEvent: {
									...currentEvent,
									participants: remainingParticipants,
									participant_count: remainingParticipants.length,
								},
							});
						}
					}
				)
				.subscribe();

			return () => {
				supabase.removeChannel(channel);
			};
		},

		subscribeToEvent: (eventId: string) => {
			const channel = supabase
				.channel(`event:${eventId}`)
				.on(
					"postgres_changes",
					{
						event: "UPDATE",
						schema: "public",
						table: "events",
						filter: `id=eq.${eventId}`,
					},
					(payload) => {
						const { currentEvent } = get();
						if (!currentEvent || currentEvent.id !== eventId) return;

						const updatedEvent = payload.new as Event;
						set({
							currentEvent: {
								...currentEvent,
								...updatedEvent,
							},
						});

						// Also update in the events list
						set((state) => ({
							events: state.events.map((e) => (e.id === eventId ? { ...e, ...updatedEvent } : e)),
						}));
					}
				)
				.on(
					"postgres_changes",
					{
						event: "DELETE",
						schema: "public",
						table: "events",
						filter: `id=eq.${eventId}`,
					},
					() => {
						const { currentEvent } = get();
						if (currentEvent?.id === eventId) {
							set({ currentEvent: null });
						}
						set((state) => ({
							events: state.events.filter((e) => e.id !== eventId),
						}));
					}
				)
				.subscribe();

			return () => {
				supabase.removeChannel(channel);
			};
		},

		subscribeToUserEvents: (userId: string) => {
			const participantChannel = supabase
				.channel(`user_participations:${userId}`)
				.on(
					"postgres_changes",
					{
						event: "INSERT",
						schema: "public",
						table: "event_participants",
						filter: `user_id=eq.${userId}`,
					},
					async (payload) => {
						const participation = payload.new as EventParticipant;
						// Fetch the event details
						const { data: eventData } = await supabase
							.from("events")
							.select("*")
							.eq("id", participation.event_id)
							.single();

						if (eventData) {
							const { count } = await supabase
								.from("event_participants")
								.select("*", { count: "exact", head: true })
								.eq("event_id", eventData.id);

							const newEvent: EventWithParticipants = {
								...(eventData as Event),
								participant_count: count || 0,
								userRole: participation.role as "host" | "guest",
							};

							// Add to events list if not already there
							set((state) => {
								const exists = state.events.some((e) => e.id === newEvent.id);
								if (exists) {
									return {
										events: state.events.map((e) => (e.id === newEvent.id ? newEvent : e)),
									};
								}
								return {
									events: [newEvent, ...state.events].sort(
										(a, b) => new Date(b.starts_at).getTime() - new Date(a.starts_at).getTime()
									),
								};
							});
						}
					}
				)
				.on(
					"postgres_changes",
					{
						event: "DELETE",
						schema: "public",
						table: "event_participants",
						filter: `user_id=eq.${userId}`,
					},
					(payload) => {
						const oldParticipation = payload.old as { event_id: string };
						// Remove event from list if user left
						set((state) => ({
							events: state.events.filter((e) => e.id !== oldParticipation.event_id),
						}));
					}
				)
				.subscribe();

			// Subscribe to updates on all events the user participates in
			const eventsChannel = supabase
				.channel(`user_events_updates:${userId}`)
				.on(
					"postgres_changes",
					{
						event: "UPDATE",
						schema: "public",
						table: "events",
					},
					(payload) => {
						const updatedEvent = payload.new as Event;
						// Update in events list if user has this event
						set((state) => ({
							events: state.events.map((e) =>
								e.id === updatedEvent.id ? { ...e, ...updatedEvent } : e
							),
						}));
					}
				)
				.subscribe();

			return () => {
				supabase.removeChannel(participantChannel);
				supabase.removeChannel(eventsChannel);
			};
		},

		setCurrentEvent: (event) => {
			set({ currentEvent: event });
		},

		clearError: () => {
			set({ error: null });
		},

		addPendingUploads: async (photos: LocalPhoto[], eventId: string, userId: string) => {
			const generation = queueGeneration;
			// Only check for pending uploads - uploaded photos are already filtered by the caller
			const currentPendingIds = new Set(
				get()
					.pendingUploads.filter((u) => u.eventId === eventId)
					.map((u) => u.assetId)
			);

			const newPhotos = photos.filter((photo) => !currentPendingIds.has(photo.id));

			if (newPhotos.length === 0) {
				return { added: 0, skipped: photos.length };
			}

			const startedVideos = newPhotos.filter((photo) => photo.mediaType === "video").length;
			track("upload_started", {
				count: newPhotos.length,
				photos: newPhotos.length - startedVideos,
				videos: startedVideos,
			});

			const newUploads = await mapWithConcurrency(
				newPhotos,
				VIDEO_THUMBNAIL_BATCH_SIZE,
				async (photo) => {
					const thumbnailUri =
						photo.mediaType === "video" ? await createVideoThumbnailUri(photo.uri, 0) : null;
					const uploadId = generateUploadId();

					return {
						id: uploadId,
						localUri: photo.uri,
						eventId,
						userId,
						capturedAt: safeDate(photo.creationTime),
						width: photo.width,
						height: photo.height,
						status: "pending" as const,
						retryCount: 0,
						assetId: photo.id,
						fileSize: photo.fileSize,
						mediaType: photo.mediaType,
						duration: photo.duration,
						latitude: photo.latitude,
						longitude: photo.longitude,
						thumbnailUri,
						thumbnailPath: null,
					};
				}
			);

			if (
				generation !== queueGeneration ||
				get().pendingUploads.some((item) => item.userId !== userId)
			)
				return { added: 0, skipped: photos.length };
			const allUploads = [...get().pendingUploads, ...newUploads];
			set({ pendingUploads: allUploads });
			await persistPendingUploads(allUploads);

			const totalBytes = newUploads.reduce((sum, u) => sum + (u.fileSize ?? 0), 0);
			const photoCount = newUploads.filter((u) => u.mediaType === "photo").length;
			const videoCount = newUploads.filter((u) => u.mediaType === "video").length;
			addUploadBreadcrumb("eventStore.enqueue", {
				eventId,
				userId,
				added: newUploads.length,
				skipped: photos.length - newPhotos.length,
				photoCount,
				videoCount,
				totalBytes,
				queueDepth: allUploads.length,
			});

			get().processPendingUploads();
			return {
				added: newPhotos.length,
				skipped: photos.length - newPhotos.length,
			};
		},

		processPendingUploads: async () => {
			const { pendingUploads } = get();
			await processUploadQueue(
				pendingUploads,
				() => get().pendingUploads,
				(id, updates) => {
					set((state) => {
						const nextUploads = state.pendingUploads.map((u) =>
							u.id === id ? { ...u, ...updates } : u
						);
						void persistPendingUploads(nextUploads);
						return {
							pendingUploads: nextUploads,
						};
					});
				}
			);
		},

		retryFailedUpload: async (id: string) => {
			const newUploads = get().pendingUploads.map((u) =>
				u.id === id
					? { ...u, status: "pending" as const, error: undefined, failureReason: undefined }
					: u
			);
			set({ pendingUploads: newUploads });
			await persistPendingUploads(newUploads);
			get().processPendingUploads();
		},

		skipPendingUpload: async (id: string) => {
			const newUploads = get().pendingUploads.map((u) =>
				u.id === id
					? {
							...u,
							status: "skipped" as const,
							finishedAt: new Date().toISOString(),
						}
					: u
			);
			set({ pendingUploads: newUploads });
			await persistPendingUploads(newUploads);
		},

		removePendingUpload: async (id: string) => {
			const owner = get().pendingUploads.find((u) => u.id === id)?.userId;
			const newUploads = get().pendingUploads.filter((u) => u.id !== id);
			set({ pendingUploads: newUploads });
			await persistPendingUploads(newUploads, owner);
			void deletePhotoGridThumbnail(id);
		},

		clearAllPendingUploads: async () => {
			const cleared = get().pendingUploads;
			set({ pendingUploads: [] });
			await persistPendingUploads([], cleared[0]?.userId);
			for (const upload of cleared) void deletePhotoGridThumbnail(upload.id);
		},

		deletePhoto: async (mediaItemId: string, _eventId: string) => {
			const { mediaItems } = get();
			const photoToDelete = mediaItems.find((m) => m.id === mediaItemId);

			if (!photoToDelete) {
				return false;
			}

			// Optimistically remove from UI
			set((state) => ({
				mediaItems: state.mediaItems.filter((m) => m.id !== mediaItemId),
			}));

			try {
				if (photoToDelete.storage_path) {
					const { error: storageError } = await supabase.storage
						.from("event-photos")
						.remove([photoToDelete.storage_path]);

					if (storageError) {
						logger.error("Storage delete error", storageError, { mediaItemId });
						throw storageError;
					}
				}

				if (photoToDelete.thumbnail_path) {
					const { error: thumbnailDeleteError } = await supabase.storage
						.from("thumbnails")
						.remove([photoToDelete.thumbnail_path]);

					if (thumbnailDeleteError) {
						logger.error("Thumbnail delete error", thumbnailDeleteError, { mediaItemId });
						throw thumbnailDeleteError;
					}
				}

				// Then delete the row from database
				const { error: dbError } = await supabase
					.from("media_items")
					.delete()
					.eq("id", mediaItemId);

				if (dbError) {
					logger.error("Database delete error", dbError, { mediaItemId });
					throw dbError;
				}

				return true;
			} catch (error) {
				logger.error("Delete photo error", error, { mediaItemId });
				// Restore photo on failure
				set((state) => ({
					mediaItems: [...state.mediaItems, photoToDelete].sort(
						(a, b) => new Date(b.captured_at).getTime() - new Date(a.captured_at).getTime()
					),
				}));
				return false;
			}
		},

		fetchParticipantStats: async (eventId: string) => {
			const { data: participants, error: partError } = await supabase
				.from("event_participants")
				.select("*, user:users(id, display_name)")
				.eq("event_id", eventId);

			if (partError || !participants) return [];

			const photoCounts = await fetchAllRows((from, to) =>
				supabase
					.from("media_items")
					.select("uploaded_by_user_id", from === 0 ? { count: "exact" } : undefined)
					.eq("event_id", eventId)
					.eq("visibility", "shared")
					.order("id", { ascending: true })
					.range(from, to)
			).catch(() => []);

			const countMap: Record<string, number> = {};
			photoCounts.forEach((item) => {
				if (item.uploaded_by_user_id) {
					countMap[item.uploaded_by_user_id] = (countMap[item.uploaded_by_user_id] || 0) + 1;
				}
			});

			return participants.map((p) => ({
				userId: p.user_id,
				displayName: (p.user as { display_name: string })?.display_name || "Unknown",
				role: p.role as "host" | "guest",
				photoCount: countMap[p.user_id] || 0,
				joinedAt: p.joined_at,
				noPhotosToUpload: p.no_photos_to_upload ?? false,
			}));
		},

		getMergedTimeline: (eventId: string) => {
			const { mediaItems, pendingUploads } = get();
			return buildMergedTimeline(mediaItems, pendingUploads, eventId);
		},

		deleteEvent: async (eventId: string, userId: string) => {
			set({ isLoading: true, error: null });

			try {
				if (!(await hasActiveProfile(userId))) throw new Error("Session changed");
				const { data, error } = await supabase.functions.invoke("cleanup-expired-events", {
					body: { event_id: eventId },
				});
				if (error || data?.success !== true || data.deletedEventId !== eventId) {
					throw new Error("Failed to delete event");
				}

				const pendingWithoutEvent = get().pendingUploads.filter((u) => u.eventId !== eventId);
				await persistPendingUploads(pendingWithoutEvent, userId);

				set((state) => ({
					events: state.events.filter((e) => e.id !== eventId),
					currentEvent: state.currentEvent?.id === eventId ? null : state.currentEvent,
					pendingUploads: pendingWithoutEvent,
					isLoading: false,
				}));

				track("event_deleted");
				return true;
			} catch (error) {
				logger.error("Delete event error", error, { eventId, userId });
				set({
					error: error instanceof Error ? error.message : "Failed to delete event",
					isLoading: false,
				});
				return false;
			}
		},

		initializePendingUploads: async (userId?: string | null) => {
			const generation = ++queueGeneration;
			const activeUserId = userId === undefined ? useAuthStore.getState().user?.id : userId;
			set({ pendingUploads: [] });
			if (!activeUserId) return;
			try {
				const pendingUploads = await loadPendingUploads(activeUserId);
				if (generation !== queueGeneration) return;
				set({ pendingUploads });
				if (pendingUploads.length) void get().processPendingUploads();
			} catch {
				logger.warn("Could not restore pending uploads");
			}
		},

		resetLocalData: async (userId: string) => {
			queueGeneration++;
			const cleared = get().pendingUploads;
			set({
				events: [],
				currentEvent: null,
				mediaItems: [],
				mediaLoadedEventId: null,
				pendingUploads: [],
				error: null,
			});
			await AsyncStorage.removeItem(pendingKey(userId));
			await Promise.all(cleared.map((upload) => deletePhotoGridThumbnail(upload.id)));
		},

		getUploadedPhotoIdsForEvent: async (
			eventId: string,
			userId: string,
			localPhotos: LocalPhoto[]
		) => {
			// Fetch all photos uploaded by this user for this event from Supabase
			const uploadedPhotos = await fetchAllRows((from, to) =>
				supabase
					.from("media_items")
					.select(
						"captured_at, width, height, media_type, duration_milliseconds",
						from === 0 ? { count: "exact" } : undefined
					)
					.eq("event_id", eventId)
					.eq("uploaded_by_user_id", userId)
					.order("captured_at", { ascending: true })
					.order("id", { ascending: true })
					.range(from, to)
			).catch((error) => {
				logger.error("Error fetching uploaded photos", error, { eventId, userId });
				return null;
			});

			if (!uploadedPhotos) return new Set<string>();

			return matchLocalToUploaded(localPhotos, uploadedPhotos);
		},

		getAlbumPhotoIdsForEvent: async (eventId: string, localPhotos: LocalPhoto[]) => {
			const uploadedPhotos = await fetchAllRows((from, to) =>
				supabase
					.from("media_items")
					.select(
						"captured_at, width, height, media_type, duration_milliseconds",
						from === 0 ? { count: "exact" } : undefined
					)
					.eq("event_id", eventId)
					.order("captured_at", { ascending: true })
					.order("id", { ascending: true })
					.range(from, to)
			).catch((error) => {
				logger.error("Error fetching album photos", error, { eventId });
				return null;
			});

			if (!uploadedPhotos) return new Set<string>();

			return matchLocalToUploaded(localPhotos, uploadedPhotos);
		},

		markNoPhotosToUpload: async (eventId: string, userId: string) => {
			try {
				const { data, error } = await supabase
					.from("event_participants")
					.update({ no_photos_to_upload: true })
					.eq("event_id", eventId)
					.eq("user_id", userId)
					.select();

				if (error) {
					logger.error("Error marking no photos to upload", error, { eventId, userId });
					return false;
				}

				if (!data || data.length === 0) {
					logger.warn("No participant row updated when marking no photos to upload", undefined, {
						eventId,
						userId,
					});
					return false;
				}

				return true;
			} catch (error) {
				logger.error("Error marking no photos to upload", error, { eventId, userId });
				return false;
			}
		},

		getNoPhotosToUpload: async (eventId: string, userId: string) => {
			try {
				const { data, error } = await supabase
					.from("event_participants")
					.select("no_photos_to_upload")
					.eq("event_id", eventId)
					.eq("user_id", userId)
					.single();

				if (error || !data) {
					return false;
				}

				return data.no_photos_to_upload ?? false;
			} catch {
				return false;
			}
		},

		leaveEvent: async (eventId: string, userId: string, removeMedia = false) => {
			try {
				const { data, error } = await supabase.rpc("leave_event", {
					p_event_id: eventId,
					p_remove_media: removeMedia,
				});

				if (error) throw error;
				if (data?.status === "last_host") {
					return { success: false, isLastHost: true };
				}
				if (data?.status !== "left") {
					return { success: false };
				}
				track("event_left", { removed_media: removeMedia });

				const removals: [string, string[]][] = [
					["event-photos", data.storage_paths ?? []],
					["thumbnails", data.thumbnail_paths ?? []],
				];
				for (const [bucket, paths] of removals) {
					for (let i = 0; i < paths.length; i += 100) {
						const { error: storageError } = await supabase.storage
							.from(bucket)
							.remove(paths.slice(i, i + 100));
						if (storageError) {
							logger.error("Leave event storage delete error", storageError, { eventId, bucket });
						}
					}
				}

				const pendingWithoutEvent = get().pendingUploads.filter((u) => u.eventId !== eventId);
				await persistPendingUploads(pendingWithoutEvent, userId);

				set((state) => ({
					events: state.events.filter((e) => e.id !== eventId),
					currentEvent: state.currentEvent?.id === eventId ? null : state.currentEvent,
					pendingUploads: pendingWithoutEvent,
				}));

				return { success: true };
			} catch (error) {
				logger.error("Leave event error", error, { eventId, userId });
				return { success: false };
			}
		},

		removeParticipant: async (eventId: string, targetUserId: string, hostUserId: string) => {
			try {
				const { data: caller, error: callerError } = await supabase
					.from("event_participants")
					.select("role")
					.eq("event_id", eventId)
					.eq("user_id", hostUserId)
					.single();

				if (callerError || !caller || caller.role !== "host") {
					return false;
				}

				const { data: target, error: targetError } = await supabase
					.from("event_participants")
					.select("role")
					.eq("event_id", eventId)
					.eq("user_id", targetUserId)
					.single();

				if (targetError || !target || target.role === "host") {
					return false;
				}

				const { error: deleteError } = await supabase
					.from("event_participants")
					.delete()
					.eq("event_id", eventId)
					.eq("user_id", targetUserId);

				if (deleteError) throw deleteError;

				return true;
			} catch (error) {
				logger.error("Remove participant error", error, {
					eventId,
					targetUserId,
					hostUserId,
				});
				return false;
			}
		},
	};
});
