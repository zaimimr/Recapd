jest.mock("@/lib/activeProfile", () => ({ hasActiveProfile: jest.fn().mockResolvedValue(true) }));
jest.mock("@/lib/supabase", () => ({
	supabase: {
		functions: { invoke: jest.fn() },
		from: jest.fn(),
		rpc: jest.fn(),
		channel: jest.fn(),
		removeChannel: jest.fn(),
	},
}));

jest.mock("@react-native-async-storage/async-storage", () => ({
	__esModule: true,
	default: {
		getItem: jest.fn().mockResolvedValue(null),
		setItem: jest.fn().mockResolvedValue(undefined),
		removeItem: jest.fn().mockResolvedValue(undefined),
	},
}));

jest.mock("date-fns", () => ({
	addDays: jest.fn((date: Date, days: number) => {
		const result = new Date(date);
		result.setDate(result.getDate() + days);
		return result;
	}),
	subDays: jest.fn((date: Date, days: number) => {
		const result = new Date(date);
		result.setDate(result.getDate() - days);
		return result;
	}),
	subHours: jest.fn((date: Date, hours: number) => {
		const result = new Date(date);
		result.setHours(result.getHours() - hours);
		return result;
	}),
	subMinutes: jest.fn((date: Date, minutes: number) => {
		const result = new Date(date);
		result.setMinutes(result.getMinutes() - minutes);
		return result;
	}),
}));

let mockRandomByte = 0;
jest.mock("expo-crypto", () => ({
	getRandomBytesAsync: jest.fn(async () => new Uint8Array(16).fill(mockRandomByte++ % 256)),
}));

jest.mock("@/lib/dateUtils", () => ({
	safeDate: (d: any) => (d instanceof Date ? d : new Date(d)),
}));

jest.mock("@/lib/notifications", () => ({}));

jest.mock("@/lib/subscription", () => ({
	SUBSCRIPTIONS_ENABLED: true,
}));

jest.mock("@/lib/uploadQueue", () => ({
	generateUploadId: jest.fn().mockReturnValue("upload-1"),
	processUploadQueue: jest.fn().mockResolvedValue(undefined),
	setUploadCallbacks: jest.fn(),
}));
jest.mock("@/lib/storage", () => ({
	createVideoThumbnailUri: jest.fn().mockResolvedValue("file:///thumb.jpg"),
	deletePhotoGridThumbnail: jest.fn().mockResolvedValue(undefined),
}));

import { useEventStore } from "@/store/eventStore";

const { supabase } = require("@/lib/supabase");

type Row = Record<string, unknown> & { id: string };
type PageResult = { data: Row[] | null; error: unknown; count: number | null };

function makeRows(count: number, eventId = "event-1"): Row[] {
	return Array.from({ length: count }, (_, index) => ({
		id: `m-${String(index).padStart(5, "0")}`,
		event_id: eventId,
		captured_at: "2024-06-01T19:00:00Z",
		storage_path: `${eventId}/${index}.jpg`,
		visibility: "shared",
		media_type: "photo",
		uploaded_by_user_id: index % 2 === 0 ? "user-a" : "user-b",
		uploader: { display_name: "Alice" },
	}));
}

function pagedChain(rows: Row[], gate?: (from: number) => Promise<void>) {
	const chain: any = {};
	for (const method of ["select", "eq", "is", "order"]) {
		chain[method] = jest.fn().mockReturnValue(chain);
	}
	chain.range = jest.fn(async (from: number, to: number): Promise<PageResult> => {
		await gate?.(from);
		return { data: rows.slice(from, to + 1), error: null, count: from === 0 ? rows.length : null };
	});
	return chain;
}

function deferred() {
	let resolve: () => void = () => undefined;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

async function flush() {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

beforeEach(() => {
	useEventStore.setState({
		events: [],
		currentEvent: null,
		mediaItems: [],
		mediaLoadedEventId: null,
		pendingUploads: [],
		isLoading: false,
		error: null,
	});
	jest.clearAllMocks();
});

describe("loading a large album", () => {
	test("loads every item past the 1000 row response cap with a stable order", async () => {
		const chain = pagedChain(makeRows(2500));
		supabase.from.mockReturnValue(chain);

		await useEventStore.getState().fetchMediaItems("event-1");

		const { mediaItems, mediaLoadedEventId } = useEventStore.getState();
		expect(mediaItems).toHaveLength(2500);
		expect(new Set(mediaItems.map((item) => item.id)).size).toBe(2500);
		expect(mediaLoadedEventId).toBe("event-1");
		expect(chain.order).toHaveBeenCalledWith("captured_at", { ascending: true });
		expect(chain.order).toHaveBeenCalledWith("id", { ascending: true });
		expect(chain.range.mock.calls).toEqual([
			[0, 999],
			[1000, 1999],
			[2000, 2999],
		]);
	});

	test("shows the first page before the rest arrives and marks it incomplete", async () => {
		const secondPage = deferred();
		supabase.from.mockReturnValue(
			pagedChain(makeRows(1500), (from) => (from === 0 ? Promise.resolve() : secondPage.promise))
		);

		const load = useEventStore.getState().fetchMediaItems("event-1");
		await flush();

		expect(useEventStore.getState().mediaItems).toHaveLength(1000);
		expect(useEventStore.getState().mediaLoadedEventId).toBeNull();
		expect(useEventStore.getState().isLoading).toBe(false);

		secondPage.resolve();
		await load;

		expect(useEventStore.getState().mediaItems).toHaveLength(1500);
		expect(useEventStore.getState().mediaLoadedEventId).toBe("event-1");
	});

	test("keeps the full list visible while a refetch is paging", async () => {
		supabase.from.mockReturnValue(pagedChain(makeRows(1500)));
		await useEventStore.getState().fetchMediaItems("event-1");

		const secondPage = deferred();
		supabase.from.mockReturnValue(
			pagedChain(makeRows(1501), (from) => (from === 0 ? Promise.resolve() : secondPage.promise))
		);
		const refetch = useEventStore.getState().fetchMediaItems("event-1");
		await flush();

		expect(useEventStore.getState().mediaItems).toHaveLength(1500);
		expect(useEventStore.getState().mediaLoadedEventId).toBe("event-1");

		secondPage.resolve();
		await refetch;

		expect(useEventStore.getState().mediaItems).toHaveLength(1501);
	});

	test("keeps a realtime insert that lands while pages are still loading", async () => {
		let onChange: (payload: unknown) => Promise<void> = async () => undefined;
		const channel: any = {
			on: jest.fn((_type: string, _filter: unknown, handler: typeof onChange) => {
				onChange = handler;
				return channel;
			}),
			subscribe: jest.fn(() => channel),
		};
		supabase.channel.mockReturnValue(channel);
		const secondPage = deferred();
		supabase.from.mockReturnValue(
			pagedChain(makeRows(1500), (from) => (from === 0 ? Promise.resolve() : secondPage.promise))
		);
		useEventStore.getState().subscribeToMediaItems("event-1");

		const load = useEventStore.getState().fetchMediaItems("event-1");
		await flush();
		await onChange({
			eventType: "INSERT",
			new: {
				id: "live-1",
				event_id: "event-1",
				captured_at: "2024-06-01T20:00:00Z",
				storage_path: "event-1/live.jpg",
				visibility: "shared",
				uploaded_by_user_id: null,
			},
		});
		secondPage.resolve();
		await load;

		const ids = useEventStore.getState().mediaItems.map((item) => item.id);
		expect(ids).toHaveLength(1501);
		expect(ids).toContain("live-1");
	});

	test("a refetch requested during a load runs once the load finishes", async () => {
		const secondPage = deferred();
		const chain = pagedChain(makeRows(1500), (from) =>
			from === 0 ? Promise.resolve() : secondPage.promise
		);
		supabase.from.mockReturnValue(chain);

		const load = useEventStore.getState().fetchMediaItems("event-1");
		await flush();
		const second = useEventStore.getState().fetchMediaItems("event-1");
		secondPage.resolve();
		await Promise.all([load, second]);

		expect(chain.range).toHaveBeenCalledTimes(4);
		expect(useEventStore.getState().mediaItems).toHaveLength(1500);
	});

	test("drops a slow load when another album is opened", async () => {
		const secondPage = deferred();
		const slow = pagedChain(makeRows(1500), (from) =>
			from === 0 ? Promise.resolve() : secondPage.promise
		);
		supabase.from.mockReturnValue(slow);
		const first = useEventStore.getState().fetchMediaItems("event-1");
		await flush();

		supabase.from.mockReturnValue(pagedChain(makeRows(3, "event-2")));
		await useEventStore.getState().fetchMediaItems("event-2");
		secondPage.resolve();
		await first;

		expect(useEventStore.getState().mediaItems).toHaveLength(3);
		expect(useEventStore.getState().mediaLoadedEventId).toBe("event-2");
	});

	test("counts each guest's uploads past the 1000 row response cap", async () => {
		supabase.from.mockImplementation((table: string) => {
			if (table === "media_items") return pagedChain(makeRows(2400));
			const participants: any = {};
			participants.select = jest.fn().mockReturnValue(participants);
			participants.eq = jest.fn().mockResolvedValue({
				data: [
					{ user_id: "user-a", role: "host", joined_at: "2024-06-01T00:00:00Z", user: null },
					{ user_id: "user-b", role: "guest", joined_at: "2024-06-01T00:00:00Z", user: null },
				],
				error: null,
			});
			return participants;
		});

		const stats = await useEventStore.getState().fetchParticipantStats("event-1");

		expect(stats.map((entry) => entry.photoCount)).toEqual([1200, 1200]);
	});
});
