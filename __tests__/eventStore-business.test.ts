jest.mock("@/lib/activeProfile", () => ({ hasActiveProfile: jest.fn().mockResolvedValue(true) }));
jest.mock("@/lib/supabase", () => {
	const buildChain = (finalValue: any = { data: null, error: null }): any => {
		const chain: any = {};
		const methods = [
			"select",
			"insert",
			"update",
			"delete",
			"eq",
			"in",
			"order",
			"single",
			"filter",
			"is",
			"range",
		];
		methods.forEach((m) => {
			chain[m] = jest.fn().mockReturnValue(chain);
		});
		// biome-ignore lint/suspicious/noThenProperty: mock must be thenable to simulate Supabase query builder
		chain.then = (resolve: any) => resolve(finalValue);
		Object.defineProperty(chain, "count", { get: () => finalValue.count });
		Object.defineProperty(chain, "data", { get: () => finalValue.data });
		Object.defineProperty(chain, "error", { get: () => finalValue.error });
		return chain;
	};
	return {
		buildChain,
		supabase: {
			functions: { invoke: jest.fn() },
			from: jest.fn().mockReturnValue(buildChain()),
			storage: {
				from: jest.fn().mockReturnValue({
					upload: jest.fn().mockResolvedValue({ data: { path: "test/path" }, error: null }),
					remove: jest.fn().mockResolvedValue({ error: null }),
					getPublicUrl: jest.fn().mockReturnValue({
						data: { publicUrl: "https://example.com/photo" },
					}),
				}),
			},
			channel: jest.fn().mockReturnValue({
				on: jest.fn().mockReturnThis(),
				subscribe: jest.fn(),
			}),
			removeChannel: jest.fn(),
		},
	};
});
jest.mock("@react-native-async-storage/async-storage", () => ({
	__esModule: true,
	default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() },
}));
jest.mock("@/lib/uploadQueue", () => ({
	generateUploadId: jest.fn().mockReturnValue("upload_123_abc"),
	processUploadQueue: jest.fn().mockResolvedValue(undefined),
	setUploadCallbacks: jest.fn(),
}));
jest.mock("@/lib/notifications", () => ({}));
jest.mock("@/lib/subscription", () => ({
	SUBSCRIPTIONS_ENABLED: true,
}));
jest.mock("@/lib/dateUtils", () => ({
	safeDate: jest.fn((v) =>
		v instanceof Date ? v : new Date(typeof v === "number" ? v : Date.now())
	),
}));
jest.mock("@/lib/storage", () => ({
	createVideoThumbnailUri: jest.fn().mockResolvedValue("file:///thumb.jpg"),
	deletePhotoGridThumbnail: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("@/store/authStore", () => ({
	useAuthStore: {
		getState: jest.fn(() => ({ user: null })),
	},
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import { useEventStore } from "@/store/eventStore";
import type { MediaItemWithUser } from "@/types/database";

const { supabase, buildChain } = require("@/lib/supabase");
const { generateUploadId, setUploadCallbacks } = require("@/lib/uploadQueue");
const { useAuthStore } = require("@/store/authStore");

function makeMediaItem(overrides: Partial<MediaItemWithUser> = {}): MediaItemWithUser {
	return {
		id: "media-1",
		event_id: "evt1",
		uploaded_by_user_id: "user1",
		captured_at: new Date(1000).toISOString(),
		uploaded_at: new Date().toISOString(),
		media_type: "photo",
		width: 1920,
		height: 1080,
		duration_milliseconds: null,
		file_size_bytes: null,
		storage_path: "events/evt1/photo1.jpg",
		thumbnail_path: null,
		blurhash: null,
		video_processed_at: null,
		visibility: "shared",
		deleted_at: null,
		latitude: null,
		longitude: null,
		uploader: { display_name: "Test User" },
		...overrides,
	};
}

beforeEach(() => {
	useEventStore.setState({
		events: [],
		currentEvent: null,
		mediaItems: [],
		pendingUploads: [],
		isLoading: false,
		error: null,
	});
	jest.clearAllMocks();
	supabase.from.mockReturnValue(buildChain());
	useAuthStore.getState.mockReturnValue({ user: null });
});

describe("addPendingUploads", () => {
	const basePhotos = [
		{
			id: "photo-1",
			uri: "file://p1.jpg",
			filename: "p1.jpg",
			creationTime: 1000,
			width: 100,
			height: 100,
			duration: 0,
			mediaType: "photo" as const,
		},
		{
			id: "photo-2",
			uri: "file://p2.jpg",
			filename: "p2.jpg",
			creationTime: 2000,
			width: 200,
			height: 200,
			duration: 0,
			mediaType: "photo" as const,
		},
		{
			id: "photo-3",
			uri: "file://p3.jpg",
			filename: "p3.jpg",
			creationTime: 3000,
			width: 300,
			height: 300,
			duration: 0,
			mediaType: "photo" as const,
		},
	];

	let uploadIdCounter: number;

	beforeEach(() => {
		uploadIdCounter = 0;
		generateUploadId.mockImplementation(() => `upload_${++uploadIdCounter}`);
	});

	test("all new photos returns correct counts and populates pendingUploads", async () => {
		const result = await useEventStore.getState().addPendingUploads(basePhotos, "evt1", "user1");

		expect(result).toEqual({ added: 3, skipped: 0 });
		expect(useEventStore.getState().pendingUploads).toHaveLength(3);
	});

	test("duplicate by assetId is skipped", async () => {
		useEventStore.setState({
			pendingUploads: [
				{
					id: "existing_1",
					localUri: "file://p1.jpg",
					eventId: "evt1",
					userId: "user1",
					capturedAt: new Date(1000),
					width: 100,
					height: 100,
					status: "pending" as const,
					retryCount: 0,
					assetId: "photo-1",
					mediaType: "photo" as const,
					duration: 0,
				},
			],
		});

		const result = await useEventStore.getState().addPendingUploads(
			[
				{
					id: "photo-1",
					uri: "file://p1.jpg",
					filename: "p1.jpg",
					creationTime: 1000,
					width: 100,
					height: 100,
					duration: 0,
					mediaType: "photo" as const,
				},
			],
			"evt1",
			"user1"
		);

		expect(result).toEqual({ added: 0, skipped: 1 });
	});

	test("mixed new and duplicate returns correct counts", async () => {
		useEventStore.setState({
			pendingUploads: [
				{
					id: "existing_1",
					localUri: "file://p1.jpg",
					eventId: "evt1",
					userId: "user1",
					capturedAt: new Date(1000),
					width: 100,
					height: 100,
					status: "pending" as const,
					retryCount: 0,
					assetId: "photo-1",
					mediaType: "photo" as const,
					duration: 0,
				},
			],
		});

		const result = await useEventStore.getState().addPendingUploads(basePhotos, "evt1", "user1");

		expect(result).toEqual({ added: 2, skipped: 1 });
		expect(useEventStore.getState().pendingUploads).toHaveLength(3);
	});

	test("same assetId for different event is NOT skipped", async () => {
		useEventStore.setState({
			pendingUploads: [
				{
					id: "existing_1",
					localUri: "file://p1.jpg",
					eventId: "evt1",
					userId: "user1",
					capturedAt: new Date(1000),
					width: 100,
					height: 100,
					status: "pending" as const,
					retryCount: 0,
					assetId: "photo-1",
					mediaType: "photo" as const,
					duration: 0,
				},
			],
		});

		const result = await useEventStore.getState().addPendingUploads(
			[
				{
					id: "photo-1",
					uri: "file://p1.jpg",
					filename: "p1.jpg",
					creationTime: 1000,
					width: 100,
					height: 100,
					duration: 0,
					mediaType: "photo" as const,
				},
			],
			"evt2",
			"user1"
		);

		expect(result).toEqual({ added: 1, skipped: 0 });
	});

	test("persists to AsyncStorage after adding", async () => {
		await useEventStore.getState().addPendingUploads(basePhotos, "evt1", "user1");

		expect(AsyncStorage.setItem).toHaveBeenCalledWith(
			"recapd_pending_uploads:user1",
			expect.any(String)
		);
	});

	test("video upload preserves mediaType and duration", async () => {
		const videoPhoto = {
			id: "video-1",
			uri: "file://v1.mp4",
			filename: "v1.mp4",
			creationTime: 5000,
			width: 1920,
			height: 1080,
			duration: 15000,
			mediaType: "video" as const,
		};

		await useEventStore.getState().addPendingUploads([videoPhoto], "evt1", "user1");

		const pending = useEventStore.getState().pendingUploads[0];
		expect(pending.mediaType).toBe("video");
		expect(pending.duration).toBe(15000);
		expect(pending.thumbnailUri).toBe("file:///thumb.jpg");
	});

	test("video upload persistence omits transient thumbnail URIs", async () => {
		const videoPhoto = {
			id: "video-1",
			uri: "file://v1.mp4",
			filename: "v1.mp4",
			creationTime: 5000,
			width: 1920,
			height: 1080,
			duration: 15000,
			mediaType: "video" as const,
		};

		await useEventStore.getState().addPendingUploads([videoPhoto], "evt1", "user1");

		const [, payload] = (AsyncStorage.setItem as jest.Mock).mock.calls.at(-1) ?? [];
		const persisted = JSON.parse(String(payload));

		expect(persisted).toHaveLength(1);
		expect(persisted[0].thumbnailUri).toBeNull();
		expect(persisted[0].localUri).toBe("file://v1.mp4");
	});
});

describe("getMergedTimeline", () => {
	test("only DB items returns items with isPending=false", () => {
		const item = makeMediaItem({ captured_at: new Date(1000).toISOString() });
		useEventStore.setState({ mediaItems: [item], pendingUploads: [] });

		const timeline = useEventStore.getState().getMergedTimeline("evt1");

		expect(timeline).toHaveLength(1);
		expect(timeline[0].isPending).toBe(false);
		expect(timeline[0].id).toBe("media-1");
	});

	test("only failed uploads returns items with isPending=true and localUri", () => {
		useEventStore.setState({
			mediaItems: [],
			pendingUploads: [
				{
					id: "pending-1",
					localUri: "file://local.jpg",
					eventId: "evt1",
					userId: "user1",
					capturedAt: new Date(2000),
					width: 100,
					height: 100,
					status: "failed" as const,
					retryCount: 0,
					mediaType: "photo" as const,
				},
			],
		});

		const timeline = useEventStore.getState().getMergedTimeline("evt1");

		expect(timeline).toHaveLength(1);
		expect(timeline[0].isPending).toBe(true);
		expect(timeline[0].localUri).toBe("file://local.jpg");
	});

	test("failed video uploads preserve media type and duration in the merged timeline", () => {
		useEventStore.setState({
			mediaItems: [],
			pendingUploads: [
				{
					id: "pending-video",
					localUri: "file://local.mp4",
					eventId: "evt1",
					userId: "user1",
					capturedAt: new Date(3000),
					width: 1920,
					height: 1080,
					status: "failed" as const,
					retryCount: 0,
					mediaType: "video" as const,
					duration: 18000,
				},
			],
		});

		const timeline = useEventStore.getState().getMergedTimeline("evt1");

		expect(timeline).toHaveLength(1);
		expect(timeline[0].media_type).toBe("video");
		expect(timeline[0].duration_milliseconds).toBe(18000);
	});

	test("uploaded items render above failed uploads regardless of capture time", () => {
		const dbItem = makeMediaItem({ captured_at: new Date(100).toISOString() });
		useEventStore.setState({
			mediaItems: [dbItem],
			pendingUploads: [
				{
					id: "pending-1",
					localUri: "file://local.jpg",
					eventId: "evt1",
					userId: "user1",
					capturedAt: new Date(50),
					width: 100,
					height: 100,
					status: "failed" as const,
					retryCount: 0,
					mediaType: "photo" as const,
				},
			],
		});

		const timeline = useEventStore.getState().getMergedTimeline("evt1");

		expect(timeline).toHaveLength(2);
		expect(timeline[0].isPending).toBe(false);
		expect(timeline[1].isPending).toBe(true);
	});

	test("filters failed uploads by eventId", () => {
		useEventStore.setState({
			mediaItems: [],
			pendingUploads: [
				{
					id: "pending-1",
					localUri: "file://local.jpg",
					eventId: "evt1",
					userId: "user1",
					capturedAt: new Date(1000),
					width: 100,
					height: 100,
					status: "failed" as const,
					retryCount: 0,
					mediaType: "photo" as const,
				},
				{
					id: "pending-2",
					localUri: "file://other.jpg",
					eventId: "evt2",
					userId: "user1",
					capturedAt: new Date(2000),
					width: 100,
					height: 100,
					status: "failed" as const,
					retryCount: 0,
					mediaType: "photo" as const,
				},
			],
		});

		const timeline = useEventStore.getState().getMergedTimeline("evt1");

		expect(timeline).toHaveLength(1);
		expect(timeline[0].id).toBe("pending-1");
	});
});

describe("upload callbacks", () => {
	test("skipped uploads do not get inserted into mediaItems when they finish late", async () => {
		let isolatedStore!: typeof useEventStore;
		let isolatedSetUploadCallbacks!: typeof setUploadCallbacks;

		jest.isolateModules(() => {
			isolatedStore = require("@/store/eventStore").useEventStore;
			isolatedSetUploadCallbacks = require("@/lib/uploadQueue").setUploadCallbacks;
		});

		const callbacks = isolatedSetUploadCallbacks.mock.calls.at(-1)?.[0];
		const insertedMedia = makeMediaItem({ id: "late-media" });

		isolatedStore.setState({
			mediaItems: [],
			pendingUploads: [
				{
					id: "pending-1",
					localUri: "file://local.jpg",
					eventId: "evt1",
					userId: "user1",
					capturedAt: new Date(2000),
					width: 100,
					height: 100,
					status: "skipped" as const,
					retryCount: 0,
					mediaType: "photo" as const,
				},
			],
		});

		await callbacks.onComplete(isolatedStore.getState().pendingUploads[0], {
			success: true,
			path: "events/evt1/photo.jpg",
			mediaItem: insertedMedia,
		});

		expect(isolatedStore.getState().mediaItems).toHaveLength(0);
		expect(isolatedStore.getState().pendingUploads).toHaveLength(0);
	});
});

describe("getUploadedPhotoIdsForEvent", () => {
	function setupMediaItemsChain(uploadedPhotos: any[] | null, error: any = null) {
		const chain = buildChain({ data: uploadedPhotos, error });
		supabase.from.mockImplementation((table: string) => {
			if (table === "media_items") return chain;
			return buildChain();
		});
		return chain;
	}

	test("exact timestamp match returns photo id", async () => {
		setupMediaItemsChain([
			{ captured_at: new Date(5000).toISOString(), width: 1920, height: 1080 },
		]);

		const localPhotos = [
			{
				id: "local-1",
				uri: "file://p.jpg",
				filename: "p.jpg",
				creationTime: 5000,
				width: 1920,
				height: 1080,
				duration: 0,
				mediaType: "photo" as const,
			},
		];

		const result = await useEventStore
			.getState()
			.getUploadedPhotoIdsForEvent("evt1", "user1", localPhotos);

		expect(result.has("local-1")).toBe(true);
	});

	test("within 1 second tolerance matches", async () => {
		setupMediaItemsChain([
			{ captured_at: new Date(5000).toISOString(), width: 1920, height: 1080 },
		]);

		const localPhotos = [
			{
				id: "local-1",
				uri: "file://p.jpg",
				filename: "p.jpg",
				creationTime: 5500,
				width: 1920,
				height: 1080,
				duration: 0,
				mediaType: "photo" as const,
			},
		];

		const result = await useEventStore
			.getState()
			.getUploadedPhotoIdsForEvent("evt1", "user1", localPhotos);

		expect(result.has("local-1")).toBe(true);
	});

	test("beyond 1 second does not match", async () => {
		setupMediaItemsChain([
			{ captured_at: new Date(5000).toISOString(), width: 1920, height: 1080 },
		]);

		const localPhotos = [
			{
				id: "local-1",
				uri: "file://p.jpg",
				filename: "p.jpg",
				creationTime: 6500,
				width: 1920,
				height: 1080,
				duration: 0,
				mediaType: "photo" as const,
			},
		];

		const result = await useEventStore
			.getState()
			.getUploadedPhotoIdsForEvent("evt1", "user1", localPhotos);

		expect(result.has("local-1")).toBe(false);
	});

	test("dimension matching when both match", async () => {
		setupMediaItemsChain([
			{ captured_at: new Date(5000).toISOString(), width: 1920, height: 1080 },
		]);

		const localPhotos = [
			{
				id: "local-1",
				uri: "file://p.jpg",
				filename: "p.jpg",
				creationTime: 5000,
				width: 1920,
				height: 1080,
				duration: 0,
				mediaType: "photo" as const,
			},
		];

		const result = await useEventStore
			.getState()
			.getUploadedPhotoIdsForEvent("evt1", "user1", localPhotos);

		expect(result.has("local-1")).toBe(true);
	});

	test("dimension mismatch prevents match", async () => {
		setupMediaItemsChain([
			{ captured_at: new Date(5000).toISOString(), width: 1920, height: 1080 },
		]);

		const localPhotos = [
			{
				id: "local-1",
				uri: "file://p.jpg",
				filename: "p.jpg",
				creationTime: 5000,
				width: 1080,
				height: 1920,
				duration: 0,
				mediaType: "photo" as const,
			},
		];

		const result = await useEventStore
			.getState()
			.getUploadedPhotoIdsForEvent("evt1", "user1", localPhotos);

		expect(result.has("local-1")).toBe(false);
	});

	test("null dimensions act as wildcard", async () => {
		setupMediaItemsChain([
			{ captured_at: new Date(5000).toISOString(), width: null, height: null },
		]);

		const localPhotos = [
			{
				id: "local-1",
				uri: "file://p.jpg",
				filename: "p.jpg",
				creationTime: 5000,
				width: 3000,
				height: 2000,
				duration: 0,
				mediaType: "photo" as const,
			},
		];

		const result = await useEventStore
			.getState()
			.getUploadedPhotoIdsForEvent("evt1", "user1", localPhotos);

		expect(result.has("local-1")).toBe(true);
	});

	test("supabase error returns empty Set", async () => {
		setupMediaItemsChain(null, { message: "DB error" });

		const localPhotos = [
			{
				id: "local-1",
				uri: "file://p.jpg",
				filename: "p.jpg",
				creationTime: 5000,
				width: 1920,
				height: 1080,
				duration: 0,
				mediaType: "photo" as const,
			},
		];

		const result = await useEventStore
			.getState()
			.getUploadedPhotoIdsForEvent("evt1", "user1", localPhotos);

		expect(result.size).toBe(0);
	});

	test("1000 local photos completes efficiently", async () => {
		const uploaded = Array.from({ length: 100 }, (_, i) => ({
			captured_at: new Date(i * 1000).toISOString(),
			width: 1920,
			height: 1080,
		}));
		setupMediaItemsChain(uploaded);

		const localPhotos = Array.from({ length: 1000 }, (_, i) => ({
			id: `local-${i}`,
			uri: `file://p${i}.jpg`,
			filename: `p${i}.jpg`,
			creationTime: i * 1000,
			width: 1920,
			height: 1080,
			duration: 0,
			mediaType: "photo" as const,
		}));

		const start = Date.now();
		const result = await useEventStore
			.getState()
			.getUploadedPhotoIdsForEvent("evt1", "user1", localPhotos);
		const elapsed = Date.now() - start;

		expect(result.size).toBeGreaterThan(0);
		expect(elapsed).toBeLessThan(5000);
	});
});

describe("getAlbumPhotoIdsForEvent", () => {
	test("matches local copies of media already in the album", async () => {
		const chain = buildChain({
			data: [{ captured_at: new Date(5000).toISOString(), width: 1920, height: 1080 }],
			error: null,
		});
		supabase.from.mockReturnValue(chain);

		const localPhotos = [5000, 90000].map((creationTime, index) => ({
			id: `local-${index}`,
			uri: `file://p${index}.jpg`,
			filename: `p${index}.jpg`,
			creationTime,
			width: 1920,
			height: 1080,
			duration: 0,
			mediaType: "photo" as const,
		}));

		const result = await useEventStore.getState().getAlbumPhotoIdsForEvent("evt1", localPhotos);

		expect([...result]).toEqual(["local-0"]);
	});
});

describe("deletePhoto", () => {
	const photo1 = makeMediaItem({
		id: "photo-1",
		storage_path: "events/evt1/p1.jpg",
		captured_at: new Date(1000).toISOString(),
	});
	const photo2 = makeMediaItem({
		id: "photo-2",
		storage_path: "events/evt1/p2.jpg",
		captured_at: new Date(2000).toISOString(),
	});

	beforeEach(() => {
		useEventStore.setState({ mediaItems: [photo1, photo2] });
	});

	test("successful delete returns true and removes photo", async () => {
		const deleteChain = buildChain({ data: null, error: null });
		supabase.from.mockImplementation((table: string) => {
			if (table === "media_items") return deleteChain;
			return buildChain();
		});
		supabase.storage.from.mockReturnValue({
			remove: jest.fn().mockResolvedValue({ error: null }),
			upload: jest.fn(),
			getPublicUrl: jest.fn(),
		});

		const result = await useEventStore.getState().deletePhoto("photo-1", "evt1");

		expect(result).toBe(true);
		expect(useEventStore.getState().mediaItems.find((m) => m.id === "photo-1")).toBeUndefined();
	});

	test("photo not found returns false", async () => {
		const result = await useEventStore.getState().deletePhoto("nonexistent", "evt1");

		expect(result).toBe(false);
	});

	test("storage error restores photo and returns false", async () => {
		supabase.storage.from.mockReturnValue({
			remove: jest.fn().mockResolvedValue({ error: { message: "Storage error" } }),
			upload: jest.fn(),
			getPublicUrl: jest.fn(),
		});

		const result = await useEventStore.getState().deletePhoto("photo-1", "evt1");

		expect(result).toBe(false);
		const items = useEventStore.getState().mediaItems;
		expect(items.find((m) => m.id === "photo-1")).toBeDefined();
	});

	test("DB delete error restores photo sorted by captured_at descending", async () => {
		supabase.storage.from.mockReturnValue({
			remove: jest.fn().mockResolvedValue({ error: null }),
			upload: jest.fn(),
			getPublicUrl: jest.fn(),
		});

		const dbChain = buildChain({ data: null, error: { message: "DB error" } });
		supabase.from.mockImplementation((table: string) => {
			if (table === "media_items") return dbChain;
			return buildChain();
		});

		const result = await useEventStore.getState().deletePhoto("photo-1", "evt1");

		expect(result).toBe(false);
		const items = useEventStore.getState().mediaItems;
		expect(items).toHaveLength(2);
		expect(items[0].id).toBe("photo-2");
		expect(items[1].id).toBe("photo-1");
	});
});

describe("deleteEvent", () => {
	beforeEach(() => {
		useEventStore.setState({
			events: [
				{
					id: "evt1",
					title: "Test Event",
					starts_at: "",
					ends_at: "",
					timezone: "",
					join_code: "ABC123",
					created_by_user_id: "host1",
					status: "live" as const,
					expires_at: "",
					created_at: "",
					updated_at: "",
					last_host_reminder_at: null,
					deletion_delayed_at: null,
					location: null,
					dress_code: null,
					details: null,
					schedule: [],
					userRole: "host" as const,
				},
			],
			currentEvent: {
				id: "evt1",
				title: "Test Event",
				starts_at: "",
				ends_at: "",
				timezone: "",
				join_code: "ABC123",
				created_by_user_id: "host1",
				status: "live" as const,
				expires_at: "",
				created_at: "",
				updated_at: "",
				last_host_reminder_at: null,
				deletion_delayed_at: null,
				location: null,
				dress_code: null,
				details: null,
				schedule: [],
			},
			pendingUploads: [
				{
					id: "pending-1",
					localUri: "file://p1.jpg",
					eventId: "evt1",
					userId: "host1",
					capturedAt: new Date(1000),
					width: 100,
					height: 100,
					status: "pending" as const,
					retryCount: 0,
					mediaType: "photo" as const,
				},
				{
					id: "pending-2",
					localUri: "file://p2.jpg",
					eventId: "evt2",
					userId: "host1",
					capturedAt: new Date(2000),
					width: 100,
					height: 100,
					status: "pending" as const,
					retryCount: 0,
					mediaType: "photo" as const,
				},
			],
		});
	});

	test("a missing confirmation preserves the event and its queue until retry", async () => {
		supabase.functions.invoke.mockResolvedValueOnce({
			data: { success: true, deletedEventId: "other" },
			error: null,
		});
		expect(await useEventStore.getState().deleteEvent("evt1", "host1")).toBe(false);
		expect(useEventStore.getState().pendingUploads).toHaveLength(2);
		expect(useEventStore.getState().events).toHaveLength(1);
		supabase.functions.invoke.mockResolvedValueOnce({
			data: { success: true, deletedEventId: "evt1" },
			error: null,
		});
		expect(await useEventStore.getState().deleteEvent("evt1", "host1")).toBe(true);
		expect(useEventStore.getState().pendingUploads.map((u) => u.eventId)).toEqual(["evt2"]);
		expect(AsyncStorage.setItem).toHaveBeenCalledWith(
			"recapd_pending_uploads:host1",
			expect.any(String)
		);
		expect(useEventStore.getState().events).toHaveLength(0);
		expect(useEventStore.getState().currentEvent).toBeNull();
	});

	test("a failed deletion keeps local data", async () => {
		supabase.functions.invoke.mockResolvedValueOnce({ data: null, error: new Error("failed") });
		expect(await useEventStore.getState().deleteEvent("evt1", "guest1")).toBe(false);
		expect(useEventStore.getState().events).toHaveLength(1);
		expect(useEventStore.getState().pendingUploads).toHaveLength(2);
	});
});

describe("loadPendingUploads (via initializePendingUploads)", () => {
	test("normal load populates pendingUploads with Date capturedAt", async () => {
		const stored = [
			{
				id: "upload-1",
				localUri: "file://p1.jpg",
				eventId: "evt1",
				userId: "user1",
				capturedAt: "2024-01-01T00:00:00.000Z",
				width: 100,
				height: 100,
				status: "pending",
				retryCount: 0,
				mediaType: "photo",
			},
		];
		(AsyncStorage.getItem as jest.Mock).mockResolvedValue(JSON.stringify(stored));

		await useEventStore.getState().initializePendingUploads("user1");

		const uploads = useEventStore.getState().pendingUploads;
		expect(uploads).toHaveLength(1);
		expect(uploads[0].capturedAt).toBeInstanceOf(Date);
	});

	test("syncing status reset to pending on load", async () => {
		const stored = [
			{
				id: "upload-1",
				localUri: "file://p1.jpg",
				eventId: "evt1",
				userId: "user1",
				capturedAt: "2024-01-01T00:00:00.000Z",
				width: 100,
				height: 100,
				status: "syncing",
				retryCount: 0,
				mediaType: "photo",
			},
		];
		(AsyncStorage.getItem as jest.Mock).mockResolvedValue(JSON.stringify(stored));

		await useEventStore.getState().initializePendingUploads("user1");

		expect(useEventStore.getState().pendingUploads[0].status).toBe("pending");
	});

	test("corrupted JSON clears storage and returns empty", async () => {
		(AsyncStorage.getItem as jest.Mock).mockResolvedValue("not valid json{{{");

		await useEventStore.getState().initializePendingUploads("user1");

		expect(useEventStore.getState().pendingUploads).toHaveLength(0);
		expect(AsyncStorage.removeItem).toHaveBeenCalledWith("recapd_pending_uploads");
	});

	test("null from AsyncStorage results in empty pendingUploads", async () => {
		(AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);

		await useEventStore.getState().initializePendingUploads("user1");

		expect(useEventStore.getState().pendingUploads).toHaveLength(0);
	});

	test("resetting local data drops the queue, its thumbnails and the loaded albums", async () => {
		const { deletePhotoGridThumbnail } = require("@/lib/storage");
		(AsyncStorage.removeItem as jest.Mock).mockClear();
		useEventStore.setState({
			events: [{ id: "evt1" }] as any,
			currentEvent: { id: "evt1" } as any,
			mediaItems: [{ id: "m1" }] as any,
			pendingUploads: [{ id: "upload-1", userId: "user1", eventId: "evt1" }] as any,
		});

		await useEventStore.getState().resetLocalData("user1");

		const state = useEventStore.getState();
		expect(state.events).toEqual([]);
		expect(state.currentEvent).toBeNull();
		expect(state.mediaItems).toEqual([]);
		expect(state.pendingUploads).toEqual([]);
		expect(AsyncStorage.removeItem).toHaveBeenCalledWith("recapd_pending_uploads:user1");
		expect(deletePhotoGridThumbnail).toHaveBeenCalledWith("upload-1");
	});

	test("switching and clearing B preserves A and restores A exactly once", async () => {
		const stored = [
			{
				id: "upload-1",
				localUri: "file://p1.jpg",
				eventId: "evt1",
				userId: "old-user",
				capturedAt: "2024-01-01T00:00:00.000Z",
				width: 100,
				height: 100,
				status: "pending",
				retryCount: 0,
				mediaType: "photo",
			},
			{
				id: "upload-2",
				localUri: "file://p2.jpg",
				eventId: "evt1",
				userId: "user1",
				capturedAt: "2024-01-01T00:00:00.000Z",
				width: 100,
				height: 100,
				status: "pending",
				retryCount: 0,
				mediaType: "photo",
			},
		];
		const storage = new Map([["recapd_pending_uploads", JSON.stringify(stored)]]);
		(AsyncStorage.getItem as jest.Mock).mockImplementation(async (key) => storage.get(key) ?? null);
		(AsyncStorage.setItem as jest.Mock).mockImplementation(async (key, value) =>
			storage.set(key, value)
		);
		(AsyncStorage.removeItem as jest.Mock).mockImplementation(async (key) => storage.delete(key));
		const store = useEventStore.getState();
		await store.initializePendingUploads("user1");
		expect(useEventStore.getState().pendingUploads.map((item) => item.id)).toEqual(["upload-2"]);
		expect(storage.has("recapd_pending_uploads")).toBe(false);
		await store.clearAllPendingUploads();
		await store.initializePendingUploads("old-user");
		expect(useEventStore.getState().pendingUploads.map((item) => item.id)).toEqual(["upload-1"]);
		await store.initializePendingUploads(null);
		expect(useEventStore.getState().pendingUploads).toEqual([]);
		await store.initializePendingUploads("user1");
		expect(useEventStore.getState().pendingUploads).toEqual([]);
		await store.initializePendingUploads("old-user");
		expect(useEventStore.getState().pendingUploads.map((item) => item.id)).toEqual(["upload-1"]);
	});
	test("signing out invalidates an outstanding queue read", async () => {
		let release!: (value: string) => void;
		(AsyncStorage.getItem as jest.Mock).mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = resolve;
				})
		);
		const store = useEventStore.getState();
		const loading = store.initializePendingUploads("old-user");
		await store.initializePendingUploads(null);
		release(JSON.stringify([{ id: "photo", userId: "old-user", capturedAt: 1 }]));
		await loading;
		expect(useEventStore.getState().pendingUploads).toEqual([]);
	});
});
