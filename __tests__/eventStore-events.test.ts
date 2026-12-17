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
			"limit",
			"range",
		];
		methods.forEach((m) => {
			chain[m] = jest.fn().mockReturnValue(chain);
		});
		// biome-ignore lint/suspicious/noThenProperty: mock must be thenable
		chain.then = (resolve: any) => resolve(finalValue);
		Object.defineProperty(chain, "data", { get: () => finalValue.data });
		Object.defineProperty(chain, "error", { get: () => finalValue.error });
		Object.defineProperty(chain, "count", { get: () => finalValue.count ?? null });
		return chain;
	};
	return {
		buildChain,
		supabase: {
			functions: { invoke: jest.fn() },
			from: jest.fn().mockReturnValue(buildChain()),
			rpc: jest.fn(),
			channel: jest.fn().mockReturnValue({
				on: jest.fn().mockReturnThis(),
				subscribe: jest.fn().mockReturnThis(),
			}),
			removeChannel: jest.fn(),
			storage: {
				from: jest.fn().mockReturnValue({
					remove: jest.fn().mockResolvedValue({ error: null }),
				}),
			},
		},
	};
});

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

const { supabase, buildChain } = require("@/lib/supabase");

const mockEvent = {
	id: "event-1",
	title: "Birthday Party",
	starts_at: "2024-06-01T18:00:00Z",
	ends_at: "2024-06-01T22:00:00Z",
	timezone: "UTC",
	expires_at: "2024-06-15T22:00:00Z",
	join_code: "ABC123",
	created_by_user_id: "host-1",
	status: "scheduled",
	created_at: "2024-05-01T00:00:00Z",
	updated_at: "2024-05-01T00:00:00Z",
};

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
	supabase.rpc.mockResolvedValue({ data: [], error: null });
});

describe("host creates a new event", () => {
	const draft = {
		title: "Birthday Party",
		starts_at: "2024-06-01T18:00:00Z",
		ends_at: "2024-06-01T22:00:00Z",
	};

	function mockReadBack(event: typeof mockEvent | null) {
		const insert = jest.fn();
		supabase.from.mockImplementation((table: string) => {
			if (table === "events") {
				return {
					...buildChain({ data: event, error: event ? null : { message: "offline" } }),
					insert,
				};
			}
			if (table === "event_participants") {
				return {
					...buildChain({
						data: [{ event_id: mockEvent.id, user_id: "host-1", role: "host" }],
						error: null,
					}),
					insert,
				};
			}
			return buildChain({
				data: { subscription_tier: "free", display_name: "Host User" },
				error: null,
			});
		});
		return insert;
	}

	function createCalls() {
		return supabase.rpc.mock.calls
			.filter(([name]: [string]) => name === "create_event_with_host")
			.map(([, args]: [string, { p_event: Record<string, string> }]) => args.p_event);
	}

	test("creates the album and host in one server call and leaves expiry to the server", async () => {
		const insert = mockReadBack(mockEvent);
		supabase.rpc.mockResolvedValue({ data: "event-1", error: null });

		const result = await useEventStore.getState().createEvent(draft, "host-1");

		expect(result).toBeTruthy();
		expect(insert).not.toHaveBeenCalled();
		const [payload] = createCalls();
		expect(payload).toEqual(
			expect.objectContaining({
				...draft,
				id: expect.any(String),
				join_code: expect.any(String),
				created_by_user_id: "host-1",
			})
		);
		expect(payload).not.toHaveProperty("expires_at");
	});

	test("replays the same album when the response or the read-back is lost", async () => {
		const consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
		supabase.rpc
			.mockRejectedValueOnce(new Error("Network request failed"))
			.mockResolvedValue({ data: "event-1", error: null });
		mockReadBack(null);

		expect(await useEventStore.getState().createEvent(draft, "host-1")).toBeNull();
		expect(await useEventStore.getState().createEvent(draft, "host-1")).toBeNull();
		mockReadBack(mockEvent);
		expect(await useEventStore.getState().createEvent(draft, "host-1")).toBeTruthy();

		const calls = createCalls();
		expect(calls).toHaveLength(3);
		expect(new Set(calls.map((call: Record<string, string>) => call.id)).size).toBe(1);
		expect(new Set(calls.map((call: Record<string, string>) => call.join_code)).size).toBe(1);

		await useEventStore.getState().createEvent(draft, "host-1");
		expect(createCalls()[3].id).not.toBe(calls[0].id);
		consoleSpy.mockRestore();
	});

	test("starts over with a new album id after a rejected create or a changed draft", async () => {
		const consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
		mockReadBack(null);
		supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: "23505", message: "dup" } });
		supabase.rpc.mockResolvedValue({ data: "event-1", error: null });

		expect(await useEventStore.getState().createEvent(draft, "host-1")).toBeNull();
		await useEventStore.getState().createEvent(draft, "host-1");
		await useEventStore.getState().createEvent({ ...draft, title: "Other" }, "host-1");

		const ids = createCalls().map((call: Record<string, string>) => call.id);
		expect(new Set(ids).size).toBe(3);
		expect(useEventStore.getState().error).toBe("Failed to create event");
		consoleSpy.mockRestore();
	});
});

describe("looking up an event by join code", () => {
	test("does not pass invite values or a raw lookup error to diagnostics", async () => {
		const { logger } = require("@/lib/logger");
		const spy = jest.spyOn(logger, "error").mockImplementation(() => {});
		try {
			supabase.rpc.mockRejectedValueOnce(new Error("Unknown code X4Y5Z6"));
			expect(await useEventStore.getState().fetchEventByCode("X4Y5Z6")).toBeNull();
			expect(spy).toHaveBeenCalledWith("Fetch event by code error");
		} finally {
			spy.mockRestore();
		}
	});
	test("returns the event with participant count and host pro status", async () => {
		supabase.rpc.mockResolvedValue({
			data: [
				{
					...mockEvent,
					participant_count: 5,
					host_is_pro: false,
				},
			],
			error: null,
		});

		const result = await useEventStore.getState().fetchEventByCode("ABC123");

		expect(result).toBeTruthy();
		expect(result?.participant_count).toBe(5);
		expect(result?.hostIsPro).toBe(false);
	});

	test("shows host as Pro when they have an active subscription", async () => {
		supabase.rpc.mockResolvedValue({
			data: [
				{
					...mockEvent,
					participant_count: 5,
					host_is_pro: true,
				},
			],
			error: null,
		});

		const result = await useEventStore.getState().fetchEventByCode("ABC123");

		expect(result?.hostIsPro).toBe(true);
	});

	test("returns null with 'Event not found' when code doesn't match", async () => {
		supabase.rpc.mockResolvedValue({ data: [], error: null });

		const result = await useEventStore.getState().fetchEventByCode("ZZZZZ");

		expect(result).toBeNull();
		expect(useEventStore.getState().error).toBe("Event not found");
	});

	test("normalizes the join code to uppercase", async () => {
		supabase.rpc.mockResolvedValue({
			data: [
				{
					...mockEvent,
					participant_count: 1,
					host_is_pro: false,
				},
			],
			error: null,
		});

		await useEventStore.getState().fetchEventByCode("abc123");

		expect(supabase.rpc).toHaveBeenCalledWith("get_event_preview", {
			join_code_input: "ABC123",
		});
	});
});

describe("loading an event by ID with full details", () => {
	test("includes participants, count, host pro status, and host name", async () => {
		const eventsChain = buildChain({ data: mockEvent, error: null });
		const participantsChain = buildChain({
			data: [
				{ user_id: "host-1", role: "host", joined_at: "2024-05-01T00:00:00Z" },
				{ user_id: "guest-1", role: "guest", joined_at: "2024-06-01T00:00:00Z" },
			],
			error: null,
		});
		const hostUserChain = buildChain({
			data: { subscription_tier: "pro", display_name: "Alice" },
			error: null,
		});

		supabase.from.mockImplementation((table: string) => {
			if (table === "events") return eventsChain;
			if (table === "event_participants") return participantsChain;
			if (table === "users") return hostUserChain;
			return buildChain();
		});

		const result = await useEventStore.getState().fetchEventById("event-1");

		expect(result?.participant_count).toBe(2);
		expect(result?.hostIsPro).toBe(true);
		expect(result?.hostDisplayName).toBe("Alice");
		expect(useEventStore.getState().currentEvent).toEqual(result);
	});

	test("defaults host name to 'the host' when not available", async () => {
		const eventsChain = buildChain({ data: mockEvent, error: null });
		const participantsChain = buildChain({
			data: [{ user_id: "host-1", role: "host" }],
			error: null,
		});
		const hostUserChain = buildChain({
			data: { subscription_tier: "free", display_name: null },
			error: null,
		});

		supabase.from.mockImplementation((table: string) => {
			if (table === "events") return eventsChain;
			if (table === "event_participants") return participantsChain;
			if (table === "users") return hostUserChain;
			return buildChain();
		});

		const result = await useEventStore.getState().fetchEventById("event-1");

		expect(result?.hostDisplayName).toBe("the host");
	});
});

describe("guest joins an event", () => {
	test("adds the user as a guest participant", async () => {
		const existingCheck = buildChain({ data: null, error: { code: "PGRST116" } });
		const countCheck = buildChain({ data: null, error: null, count: 5 });
		const eventDataChain = buildChain({
			data: { created_by_user_id: "host-1" },
			error: null,
		});
		const hostUserChain = buildChain({
			data: { subscription_tier: "free" },
			error: null,
		});
		const insertChain = buildChain({ data: null, error: null });
		const postJoinCountChain = buildChain({ data: null, error: null, count: 6 });

		let epCallIndex = 0;
		supabase.from.mockImplementation((table: string) => {
			if (table === "event_participants") {
				epCallIndex++;
				if (epCallIndex === 1) return existingCheck;
				if (epCallIndex === 2) return countCheck;
				if (epCallIndex === 3) return insertChain;
				return postJoinCountChain;
			}
			if (table === "events") return eventDataChain;
			if (table === "users") return hostUserChain;
			return buildChain();
		});

		const result = await useEventStore.getState().joinEvent("event-1", "guest-1", "ABC123");

		expect(result).toBe(true);
		expect(insertChain.insert).not.toHaveBeenCalled();
		expect(supabase.rpc).toHaveBeenCalledWith("join_event_with_code", {
			p_code: "ABC123",
			p_nickname: null,
		});
	});

	test("silently succeeds if the user already joined", async () => {
		const existingCheck = buildChain({ data: { id: "p-1" }, error: null });

		supabase.from.mockReturnValue(existingCheck);

		const result = await useEventStore.getState().joinEvent("event-1", "guest-1", "ABC123");

		expect(result).toBe(true);
	});

	test("supports optional nickname for the event", async () => {
		const existingCheck = buildChain({ data: null, error: { code: "PGRST116" } });
		const countCheck = buildChain({ data: null, error: null, count: 3 });
		const eventDataChain = buildChain({
			data: { created_by_user_id: "host-1" },
			error: null,
		});
		const hostUserChain = buildChain({
			data: { subscription_tier: "free" },
			error: null,
		});
		const insertChain = buildChain({ data: null, error: null });
		const postJoinCountChain = buildChain({ data: null, error: null, count: 4 });

		let epCallIndex = 0;
		supabase.from.mockImplementation((table: string) => {
			if (table === "event_participants") {
				epCallIndex++;
				if (epCallIndex === 1) return existingCheck;
				if (epCallIndex === 2) return countCheck;
				if (epCallIndex === 3) return insertChain;
				return postJoinCountChain;
			}
			if (table === "events") return eventDataChain;
			if (table === "users") return hostUserChain;
			return buildChain();
		});

		await useEventStore.getState().joinEvent("event-1", "guest-1", "ABC123", "Bobby");

		expect(insertChain.insert).not.toHaveBeenCalled();
		expect(supabase.rpc).toHaveBeenCalledWith("join_event_with_code", {
			p_code: "ABC123",
			p_nickname: "Bobby",
		});
	});
});

describe("free tier participant limit (12 people)", () => {
	test("reports a full album when the server refuses admission", async () => {
		supabase.from.mockReturnValue(buildChain({ data: null, error: { code: "PGRST116" } }));
		supabase.rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "event_full" } });

		const result = await useEventStore.getState().joinEvent("event-1", "guest-13", "ABC123");

		expect(result).toBe(false);
		expect(useEventStore.getState().error).toBe("Event is full");
	});

	test("tells a guest the host removed that they cannot rejoin", async () => {
		supabase.from.mockReturnValue(buildChain({ data: null, error: { code: "PGRST116" } }));
		supabase.rpc.mockResolvedValue({
			data: null,
			error: { code: "42501", message: "removed_by_host" },
		});

		const result = await useEventStore.getState().joinEvent("event-1", "guest-2", "ABC123");

		expect(result).toBe(false);
		expect(useEventStore.getState().error).toBe("Removed by host");
	});

	test("fails the join when the invite code stopped working", async () => {
		supabase.from.mockReturnValue(buildChain({ data: null, error: { code: "PGRST116" } }));
		supabase.rpc.mockResolvedValue({ data: null, error: null });

		const result = await useEventStore.getState().joinEvent("event-1", "guest-2", "ABC123");

		expect(result).toBe(false);
		expect(useEventStore.getState().error).toBe("Failed to join event");
	});

	test("blocks joining when the event already has 12 participants", async () => {
		const existingCheck = buildChain({ data: null, error: { code: "PGRST116" } });
		const countCheck = buildChain({ data: null, error: null, count: 12 });
		const eventDataChain = buildChain({
			data: { created_by_user_id: "host-1" },
			error: null,
		});
		const hostUserChain = buildChain({
			data: { subscription_tier: "free" },
			error: null,
		});

		let epCallIndex = 0;
		supabase.from.mockImplementation((table: string) => {
			if (table === "event_participants") {
				epCallIndex++;
				if (epCallIndex === 1) return existingCheck;
				return countCheck;
			}
			if (table === "events") return eventDataChain;
			if (table === "users") return hostUserChain;
			return buildChain();
		});

		const result = await useEventStore.getState().joinEvent("event-1", "guest-new", "ABC123");

		expect(result).toBe(false);
		expect(useEventStore.getState().error).toBe("Event is full");
	});

	test("allows joining beyond 12 when the host is Pro", async () => {
		const existingCheck = buildChain({ data: null, error: { code: "PGRST116" } });
		const countCheck = buildChain({ data: null, error: null, count: 15 });
		const eventDataChain = buildChain({
			data: { created_by_user_id: "host-1" },
			error: null,
		});
		const hostUserChain = buildChain({
			data: { subscription_tier: "pro" },
			error: null,
		});
		const insertChain = buildChain({ data: null, error: null });
		const postJoinCountChain = buildChain({ data: null, error: null, count: 16 });

		let epCallIndex = 0;
		supabase.from.mockImplementation((table: string) => {
			if (table === "event_participants") {
				epCallIndex++;
				if (epCallIndex === 1) return existingCheck;
				if (epCallIndex === 2) return countCheck;
				if (epCallIndex === 3) return insertChain;
				return postJoinCountChain;
			}
			if (table === "events") return eventDataChain;
			if (table === "users") return hostUserChain;
			return buildChain();
		});

		const result = await useEventStore.getState().joinEvent("event-1", "guest-new", "ABC123");

		expect(result).toBe(true);
	});

	test("allows the 12th participant to join without client-side fanout", async () => {
		const existingCheck = buildChain({ data: null, error: { code: "PGRST116" } });
		const countBefore = buildChain({ data: null, error: null, count: 11 });
		const eventDataChain = buildChain({
			data: { created_by_user_id: "host-1" },
			error: null,
		});
		const hostUserChain = buildChain({
			data: { subscription_tier: "free" },
			error: null,
		});
		const insertChain = buildChain({ data: null, error: null });
		const countAfter = buildChain({ data: null, error: null, count: 12 });

		let epCallIndex = 0;
		supabase.from.mockImplementation((table: string) => {
			if (table === "event_participants") {
				epCallIndex++;
				if (epCallIndex === 1) return existingCheck;
				if (epCallIndex === 2) return countBefore;
				if (epCallIndex === 3) return insertChain;
				return countAfter;
			}
			if (table === "events") return eventDataChain;
			if (table === "users") return hostUserChain;
			return buildChain();
		});

		const result = await useEventStore.getState().joinEvent("event-1", "guest-12", "ABC123");

		expect(result).toBe(true);
		expect(insertChain.insert).not.toHaveBeenCalled();
		expect(supabase.rpc).toHaveBeenCalledWith("join_event_with_code", {
			p_code: "ABC123",
			p_nickname: null,
		});
	});
});

describe("host updates event details", () => {
	test("saves changes and refreshes the event", async () => {
		const updateChain = buildChain({ data: null, error: null });
		const participantsChain = buildChain({ data: [], error: null });

		supabase.from.mockImplementation((table: string) => {
			if (table === "events") return updateChain;
			if (table === "event_participants") return participantsChain;
			if (table === "users") return buildChain({ data: null, error: null });
			return buildChain();
		});

		const result = await useEventStore.getState().updateEvent("event-1", {
			title: "Updated Party",
		});

		expect(result).toBe(true);
		expect(updateChain.update).toHaveBeenCalledWith(
			expect.objectContaining({ title: "Updated Party" })
		);
	});

	test("leaves expiry to the server when end date changes", async () => {
		const updateChain = buildChain({ data: null, error: null });
		const participantsChain = buildChain({ data: [], error: null });

		supabase.from.mockImplementation((table: string) => {
			if (table === "events") return updateChain;
			if (table === "event_participants") return participantsChain;
			if (table === "users") return buildChain({ data: null, error: null });
			return buildChain();
		});

		await useEventStore.getState().updateEvent("event-1", {
			ends_at: "2024-07-01T22:00:00Z",
		});

		expect(updateChain.update).toHaveBeenCalledWith({ ends_at: "2024-07-01T22:00:00Z" });
	});
});

describe("participant leaves an event", () => {
	test("guest can leave and their local data is cleaned up", async () => {
		supabase.rpc.mockResolvedValue({ data: { status: "left" }, error: null });

		useEventStore.setState({
			events: [{ ...mockEvent, userRole: "guest" } as any],
		});

		const result = await useEventStore.getState().leaveEvent("event-1", "guest-1");

		expect(result.success).toBe(true);
		expect(supabase.rpc).toHaveBeenCalledWith("leave_event", {
			p_event_id: "event-1",
			p_remove_media: false,
		});
		expect(supabase.storage.from).not.toHaveBeenCalled();
		expect(useEventStore.getState().events).toHaveLength(0);
	});

	test("leaving with removal deletes the stored files of the removed media", async () => {
		supabase.rpc.mockResolvedValue({
			data: {
				status: "left",
				storage_paths: ["event-1/guest-1/a.jpg", "event-1/guest-1/b.mp4"],
				thumbnail_paths: ["event-1/guest-1/a_thumb.jpg"],
			},
			error: null,
		});
		const remove = jest.fn().mockResolvedValue({ error: null });
		supabase.storage.from.mockReturnValue({ remove });

		const result = await useEventStore.getState().leaveEvent("event-1", "guest-1", true);

		expect(result.success).toBe(true);
		expect(supabase.rpc).toHaveBeenCalledWith("leave_event", {
			p_event_id: "event-1",
			p_remove_media: true,
		});
		expect(supabase.storage.from.mock.calls).toEqual([["event-photos"], ["thumbnails"]]);
		expect(remove.mock.calls).toEqual([
			[["event-1/guest-1/a.jpg", "event-1/guest-1/b.mp4"]],
			[["event-1/guest-1/a_thumb.jpg"]],
		]);
	});

	test("a failed file removal does not undo the leave", async () => {
		supabase.rpc.mockResolvedValue({
			data: { status: "left", storage_paths: ["event-1/guest-1/a.jpg"], thumbnail_paths: [] },
			error: null,
		});
		supabase.storage.from.mockReturnValue({
			remove: jest.fn().mockResolvedValue({ error: new Error("storage down") }),
		});
		useEventStore.setState({ events: [{ ...mockEvent, userRole: "guest" } as any] });

		const result = await useEventStore.getState().leaveEvent("event-1", "guest-1", true);

		expect(result.success).toBe(true);
		expect(useEventStore.getState().events).toHaveLength(0);
	});

	test("last remaining host cannot leave (must delete event instead)", async () => {
		supabase.rpc.mockResolvedValue({ data: { status: "last_host" }, error: null });
		useEventStore.setState({ events: [mockEvent as any] });

		const result = await useEventStore.getState().leaveEvent("event-1", "host-1");

		expect(result.success).toBe(false);
		expect(result.isLastHost).toBe(true);
		expect(useEventStore.getState().events).toHaveLength(1);
	});

	test("leaving fails when the caller is not a member or the request errors", async () => {
		supabase.rpc.mockResolvedValueOnce({ data: { status: "not_member" }, error: null });
		expect(await useEventStore.getState().leaveEvent("event-1", "guest-1")).toEqual({
			success: false,
		});

		supabase.rpc.mockResolvedValueOnce({ data: null, error: new Error("offline") });
		expect(await useEventStore.getState().leaveEvent("event-1", "guest-1")).toEqual({
			success: false,
		});
	});
});

describe("host removes a participant", () => {
	test("host can remove a guest from the event", async () => {
		const callerChain = buildChain({ data: { role: "host" }, error: null });
		const targetChain = buildChain({ data: { role: "guest" }, error: null });
		const deleteChain = buildChain({ data: null, error: null });

		let epCallIndex = 0;
		supabase.from.mockImplementation(() => {
			epCallIndex++;
			if (epCallIndex === 1) return callerChain;
			if (epCallIndex === 2) return targetChain;
			return deleteChain;
		});

		const result = await useEventStore.getState().removeParticipant("event-1", "guest-1", "host-1");

		expect(result).toBe(true);
	});

	test("host cannot remove another host", async () => {
		const callerChain = buildChain({ data: { role: "host" }, error: null });
		const targetChain = buildChain({ data: { role: "host" }, error: null });

		let epCallIndex = 0;
		supabase.from.mockImplementation(() => {
			epCallIndex++;
			return epCallIndex === 1 ? callerChain : targetChain;
		});

		const result = await useEventStore.getState().removeParticipant("event-1", "host-2", "host-1");

		expect(result).toBe(false);
	});

	test("non-hosts cannot remove anyone", async () => {
		const callerChain = buildChain({ data: { role: "guest" }, error: null });

		supabase.from.mockReturnValue(callerChain);

		const result = await useEventStore
			.getState()
			.removeParticipant("event-1", "guest-2", "guest-1");

		expect(result).toBe(false);
	});
});

describe("host deletes an event", () => {
	test("requests server deletion without modifying memberships or storage", async () => {
		supabase.functions.invoke.mockResolvedValueOnce({
			data: { success: true, deletedEventId: "event-1" },
			error: null,
		});
		useEventStore.setState({ events: [mockEvent as any], currentEvent: mockEvent as any });
		expect(await useEventStore.getState().deleteEvent("event-1", "host-1")).toBe(true);
		expect(supabase.functions.invoke).toHaveBeenCalledWith("cleanup-expired-events", {
			body: { event_id: "event-1" },
		});
		expect(supabase.from).not.toHaveBeenCalled();
		expect(supabase.storage.from).not.toHaveBeenCalled();
		expect(useEventStore.getState().events).toHaveLength(0);
		expect(useEventStore.getState().currentEvent).toBeNull();
	});
	test("a mismatched session cannot invoke host deletion", async () => {
		const { hasActiveProfile } = require("@/lib/activeProfile");
		hasActiveProfile.mockResolvedValueOnce(false);
		expect(await useEventStore.getState().deleteEvent("event-1", "host-1")).toBe(false);
		expect(supabase.functions.invoke).not.toHaveBeenCalled();
	});
	test("denied requests cannot remove the event", async () => {
		supabase.functions.invoke.mockResolvedValueOnce({ data: { success: false }, error: null });
		useEventStore.setState({ events: [mockEvent as any] });
		expect(await useEventStore.getState().deleteEvent("event-1", "guest-1")).toBe(false);
		expect(useEventStore.getState().events).toHaveLength(1);
	});
});

describe("loading a user's events", () => {
	test("fetches all events the user participates in with counts", async () => {
		const partChain = buildChain({
			data: [{ event_id: "e1", role: "host" }],
			error: null,
		});
		const eventsChain = buildChain({
			data: [{ ...mockEvent, id: "e1" }],
			error: null,
		});
		const countChain = buildChain({ data: null, error: null, count: 3 });

		let epCallIndex = 0;
		supabase.from.mockImplementation((table: string) => {
			if (table === "event_participants") {
				epCallIndex++;
				return epCallIndex === 1 ? partChain : countChain;
			}
			if (table === "events") return eventsChain;
			return buildChain();
		});

		await useEventStore.getState().fetchUserEvents("user-1");

		const events = useEventStore.getState().events;
		expect(events).toHaveLength(1);
		expect(events[0].userRole).toBe("host");
		expect(events[0].participant_count).toBe(3);
	});

	test("maps the media summary rpc onto each album card", async () => {
		const partChain = buildChain({
			data: [
				{ event_id: "e1", role: "host" },
				{ event_id: "e2", role: "guest" },
			],
			error: null,
		});
		const eventsChain = buildChain({
			data: [
				{ ...mockEvent, id: "e1" },
				{ ...mockEvent, id: "e2" },
			],
			error: null,
		});
		const countChain = buildChain({ data: null, error: null, count: 2 });

		let epCallIndex = 0;
		supabase.from.mockImplementation((table: string) => {
			if (table === "event_participants") {
				epCallIndex++;
				return epCallIndex === 1 ? partChain : countChain;
			}
			if (table === "events") return eventsChain;
			return buildChain();
		});
		supabase.rpc.mockResolvedValue({
			data: [{ event_id: "e1", cover_path: "e1/cover.jpg", photo_count: 7, video_count: 2 }],
			error: null,
		});

		await useEventStore.getState().fetchUserEvents("user-1");

		expect(supabase.rpc).toHaveBeenCalledWith("event_media_summaries", {
			p_event_ids: ["e1", "e2"],
		});

		const events = useEventStore.getState().events;
		expect(events[0].coverPath).toBe("e1/cover.jpg");
		expect(events[0].photoCount).toBe(7);
		expect(events[0].videoCount).toBe(2);

		expect(events[1].coverPath).toBeNull();
		expect(events[1].photoCount).toBe(0);
		expect(events[1].videoCount).toBe(0);
	});

	test("sets empty events list when user has no participations", async () => {
		const partChain = buildChain({ data: [], error: null });
		supabase.from.mockReturnValue(partChain);

		await useEventStore.getState().fetchUserEvents("user-1");

		expect(useEventStore.getState().events).toHaveLength(0);
	});
});

describe("participant marks 'no photos to upload'", () => {
	test("records the flag in the database", async () => {
		const updateChain = buildChain({ data: [{ id: "p-1" }], error: null });
		supabase.from.mockReturnValue(updateChain);

		const result = await useEventStore.getState().markNoPhotosToUpload("event-1", "user-1");

		expect(result).toBe(true);
		expect(updateChain.update).toHaveBeenCalledWith({ no_photos_to_upload: true });
	});

	test("returns false when the participant is not found", async () => {
		const consoleSpy = jest.spyOn(console, "error").mockImplementation(() => {});
		const updateChain = buildChain({ data: [], error: null });
		supabase.from.mockReturnValue(updateChain);

		const result = await useEventStore.getState().markNoPhotosToUpload("event-1", "user-1");

		expect(result).toBe(false);
		consoleSpy.mockRestore();
	});
});

describe("checking if participant marked no photos", () => {
	test("returns true when the flag is set", async () => {
		const chain = buildChain({ data: { no_photos_to_upload: true }, error: null });
		supabase.from.mockReturnValue(chain);

		const result = await useEventStore.getState().getNoPhotosToUpload("event-1", "user-1");

		expect(result).toBe(true);
	});

	test("defaults to false when flag is not set or null", async () => {
		const chain = buildChain({ data: { no_photos_to_upload: null }, error: null });
		supabase.from.mockReturnValue(chain);

		const result = await useEventStore.getState().getNoPhotosToUpload("event-1", "user-1");

		expect(result).toBe(false);
	});
});

describe("fetching participant stats", () => {
	test("returns each participant with their photo count", async () => {
		const participantsChain = buildChain({
			data: [
				{
					user_id: "host-1",
					role: "host",
					joined_at: "2024-01-01",
					no_photos_to_upload: false,
					user: { id: "host-1", display_name: "Alice" },
				},
				{
					user_id: "guest-1",
					role: "guest",
					joined_at: "2024-01-02",
					no_photos_to_upload: true,
					user: { id: "guest-1", display_name: "Bob" },
				},
			],
			error: null,
		});
		const photoCountsChain = buildChain({
			data: [
				{ uploaded_by_user_id: "host-1" },
				{ uploaded_by_user_id: "host-1" },
				{ uploaded_by_user_id: "guest-1" },
			],
			error: null,
		});

		supabase.from.mockImplementation((table: string) => {
			if (table === "event_participants") return participantsChain;
			if (table === "media_items") return photoCountsChain;
			return buildChain();
		});

		const stats = await useEventStore.getState().fetchParticipantStats("event-1");

		expect(stats).toHaveLength(2);
		expect(stats[0].displayName).toBe("Alice");
		expect(stats[0].photoCount).toBe(2);
		expect(stats[0].role).toBe("host");
		expect(stats[1].displayName).toBe("Bob");
		expect(stats[1].photoCount).toBe(1);
		expect(stats[1].noPhotosToUpload).toBe(true);
	});
});

describe("fetching shared media items", () => {
	test("loads only shared-visibility photos ordered by oldest capture time first", async () => {
		const mediaChain = buildChain({
			data: [
				{
					id: "m-1",
					event_id: "event-1",
					captured_at: "2024-06-01T19:00:00Z",
					visibility: "shared",
					uploader: { display_name: "Alice" },
				},
			],
			error: null,
		});
		supabase.from.mockReturnValue(mediaChain);

		await useEventStore.getState().fetchMediaItems("event-1");

		expect(useEventStore.getState().mediaItems).toHaveLength(1);
		expect(mediaChain.eq).toHaveBeenCalledWith("visibility", "shared");
		expect(mediaChain.order).toHaveBeenCalledWith("captured_at", { ascending: true });
	});
});

describe("real-time subscriptions", () => {
	test("subscribes to media_items changes for an event", () => {
		const unsubscribe = useEventStore.getState().subscribeToMediaItems("event-1");

		expect(supabase.channel).toHaveBeenCalledWith("media_items:event-1");
		expect(typeof unsubscribe).toBe("function");

		unsubscribe();
		expect(supabase.removeChannel).toHaveBeenCalled();
	});

	test("subscribes to participant changes for an event", () => {
		const unsubscribe = useEventStore.getState().subscribeToParticipants("event-1");

		expect(supabase.channel).toHaveBeenCalledWith("participants:event-1");
		expect(typeof unsubscribe).toBe("function");
	});

	test("subscribes to event-level updates and deletes", () => {
		const unsubscribe = useEventStore.getState().subscribeToEvent("event-1");

		expect(supabase.channel).toHaveBeenCalledWith("event:event-1");
		expect(typeof unsubscribe).toBe("function");
	});

	test("subscribes to all events for a user (join/leave/update)", () => {
		const unsubscribe = useEventStore.getState().subscribeToUserEvents("user-1");

		expect(supabase.channel).toHaveBeenCalledWith("user_participations:user-1");
		expect(supabase.channel).toHaveBeenCalledWith("user_events_updates:user-1");
		expect(typeof unsubscribe).toBe("function");
	});
});

describe("local state management", () => {
	test("setCurrentEvent updates the active event", () => {
		useEventStore.getState().setCurrentEvent(mockEvent as any);

		expect(useEventStore.getState().currentEvent).toEqual(mockEvent);
	});

	test("clearError resets the error state", () => {
		useEventStore.setState({ error: "Something went wrong" });

		useEventStore.getState().clearError();

		expect(useEventStore.getState().error).toBeNull();
	});

	test("retryFailedUpload resets upload status to pending", async () => {
		useEventStore.setState({
			pendingUploads: [
				{
					id: "u-1",
					status: "failed",
					eventId: "event-1",
					userId: "user-1",
					localUri: "file://photo.jpg",
					capturedAt: new Date(),
					width: 100,
					height: 100,
					retryCount: 1,
				} as any,
			],
		});

		useEventStore.getState().retryFailedUpload("u-1");

		expect(useEventStore.getState().pendingUploads[0].status).toBe("pending");
	});

	test("removePendingUpload removes the upload from the queue", async () => {
		useEventStore.setState({
			pendingUploads: [
				{
					id: "u-1",
					status: "pending",
					eventId: "event-1",
					userId: "user-1",
					localUri: "file://photo.jpg",
					capturedAt: new Date(),
					width: 100,
					height: 100,
					retryCount: 0,
				} as any,
			],
		});

		await useEventStore.getState().removePendingUpload("u-1");

		expect(useEventStore.getState().pendingUploads).toHaveLength(0);
	});
});
