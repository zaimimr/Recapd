jest.mock("@/lib/recapdUploaderBridge", () => ({
	enqueueRecapdUploads: jest.fn(async (items: { uploadId: string }[]) =>
		items.map((item) => item.uploadId)
	),
	setRecapdUploaderHandlers: jest.fn(),
}));

jest.mock("@/lib/sentry", () => ({
	addUploadBreadcrumb: jest.fn(),
}));

jest.mock("@/lib/storage", () => ({
	getContentType: (extension: string, mediaType: string) => {
		if (mediaType === "video") {
			if (extension === "mov") return "video/quicktime";
			return "video/mp4";
		}
		if (extension === "heic") return "image/heic";
		if (extension === "png") return "image/png";
		return "image/jpeg";
	},
	getPathExtension: (uri: string, mediaType: string) => {
		const last = uri.split("/").pop() ?? "";
		const dot = last.lastIndexOf(".");
		if (dot >= 0) return last.slice(dot + 1).toLowerCase();
		return mediaType === "video" ? "mp4" : "jpg";
	},
}));

jest.mock("recapd-uploader", () => ({
	RecapdUploader: {
		configure: jest.fn(),
		enqueue: jest.fn(async () => []),
		cancel: jest.fn(),
		clearFailed: jest.fn(),
		getQueueState: jest.fn(async () => ({ items: [] })),
		retry: jest.fn(),
		kick: jest.fn(),
		addProgressListener: jest.fn(() => ({ remove: jest.fn() })),
		addCompletedListener: jest.fn(() => ({ remove: jest.fn() })),
		addFailedListener: jest.fn(() => ({ remove: jest.fn() })),
		addDrainedListener: jest.fn(() => ({ remove: jest.fn() })),
	},
}));

import { enqueueRecapdUploads, setRecapdUploaderHandlers } from "@/lib/recapdUploaderBridge";
import {
	generateUploadId,
	getUploadProgress,
	type PendingUpload,
	processUploadQueue,
	setUploadCallbacks,
} from "@/lib/uploadQueue";

const mockedEnqueue = enqueueRecapdUploads as jest.MockedFunction<typeof enqueueRecapdUploads>;
const mockedSetHandlers = setRecapdUploaderHandlers as jest.MockedFunction<
	typeof setRecapdUploaderHandlers
>;

function makePendingUpload(overrides: Partial<PendingUpload> = {}): PendingUpload {
	return {
		id: "upload_123",
		localUri: "file:///photo.heic",
		eventId: "event1",
		userId: "user1",
		capturedAt: new Date("2026-05-29T00:00:00Z"),
		width: 1920,
		height: 1080,
		status: "pending",
		retryCount: 0,
		mediaType: "photo",
		...overrides,
	};
}

describe("uploadQueue (native bridge)", () => {
	beforeEach(() => {
		mockedEnqueue.mockClear();
	});

	test("generateUploadId returns a unique-looking string", () => {
		const a = generateUploadId();
		const b = generateUploadId();
		expect(a).not.toBe(b);
		expect(a).toMatch(/^upload_/);
	});

	test("processUploadQueue enqueues only pending uploads via the native bridge", async () => {
		const uploads: PendingUpload[] = [
			makePendingUpload({ id: "u1", status: "pending" }),
			makePendingUpload({ id: "u2", status: "failed" }),
			makePendingUpload({ id: "u3", status: "syncing" }),
			makePendingUpload({
				id: "u4",
				status: "pending",
				mediaType: "video",
				localUri: "file:///vid.mp4",
			}),
		];
		const updates: Array<[string, Partial<PendingUpload>]> = [];

		await processUploadQueue(
			uploads,
			() => uploads,
			(id, u) => updates.push([id, u])
		);

		expect(mockedEnqueue).toHaveBeenCalledTimes(1);
		const items = mockedEnqueue.mock.calls[0][0];
		expect(items).toHaveLength(2);
		expect(items[0].uploadId).toBe("u1");
		expect(items[1].uploadId).toBe("u4");
		expect(items[0].mediaType).toBe("photo");
		expect(items[1].mediaType).toBe("video");
		expect(items[0].objectName).toMatch(/^event1\/user1\/\d+_[a-z0-9]+\.heic$/);
		expect(items[1].objectName).toMatch(/^event1\/user1\/\d+_[a-z0-9]+\.mp4$/);
		expect(items[0].contentType).toBe("image/heic");
		expect(items[1].contentType).toBe("video/mp4");
		expect(updates.find(([id]) => id === "u1")?.[1].status).toBe("syncing");
		expect(updates.find(([id]) => id === "u2")).toBeUndefined();
	});

	test("processUploadQueue is a no-op when nothing is pending", async () => {
		const uploads: PendingUpload[] = [makePendingUpload({ status: "failed" })];
		await processUploadQueue(
			uploads,
			() => uploads,
			() => {}
		);
		expect(mockedEnqueue).not.toHaveBeenCalled();
	});
});

test("an enqueue rejection leaves a retryable upload with the original object name", async () => {
	let item = makePendingUpload();
	mockedEnqueue.mockRejectedValueOnce(new Error("offline"));
	const update = (_id: string, fields: Partial<PendingUpload>) => {
		item = { ...item, ...fields };
	};
	await processUploadQueue([item], () => [item], update);
	expect(item.status).toBe("failed");
	const path = mockedEnqueue.mock.calls.at(-1)?.[0][0].objectName;
	item = { ...item, status: "pending" };
	mockedEnqueue.mockResolvedValueOnce([item.id]);
	await processUploadQueue([item], () => [item], update);
	expect(mockedEnqueue.mock.calls.at(-1)?.[0][0].objectName).toEqual(path);
	expect(item.status).toBe("syncing");
});
test("only unacknowledged IDs require retry", async () => {
	const queue = [makePendingUpload({ id: "one" }), makePendingUpload({ id: "two" })];
	mockedEnqueue.mockResolvedValueOnce(["two"]);
	await processUploadQueue(
		queue,
		() => queue,
		(id, fields) => Object.assign(queue.find((u) => u.id === id)!, fields)
	);
	expect(queue.map((u) => u.status)).toEqual(["failed", "syncing"]);
});

describe("native progress events", () => {
	function connect(initial: PendingUpload[]) {
		let uploads = initial;
		const onStatusChange = jest.fn((id: string, updates: Partial<PendingUpload>) => {
			uploads = uploads.map((u) => (u.id === id ? { ...u, ...updates } : u));
		});
		const onComplete = jest.fn();
		setUploadCallbacks({
			onComplete,
			onFailed: jest.fn(),
			onStatusChange,
			getUploads: () => uploads,
		});
		const handlers = mockedSetHandlers.mock.calls[mockedSetHandlers.mock.calls.length - 1][0];
		return { handlers, onStatusChange, onComplete };
	}

	test("500 progress callbacks change the queue status once and keep bytes in memory", () => {
		const { handlers, onStatusChange } = connect([makePendingUpload({ id: "progress_1" })]);

		for (let i = 1; i <= 500; i++) {
			handlers.onProgress?.("progress_1", i * 1000, 500_000);
		}

		expect(onStatusChange).toHaveBeenCalledTimes(1);
		expect(onStatusChange).toHaveBeenCalledWith(
			"progress_1",
			expect.objectContaining({ status: "syncing", fileSize: 500_000 })
		);
		expect(getUploadProgress("progress_1")).toEqual({ bytes: 500_000, total: 500_000 });
	});

	test("progress for an upload that is already syncing changes no queue status", () => {
		const { handlers, onStatusChange } = connect([
			makePendingUpload({ id: "progress_2", status: "syncing" }),
		]);

		handlers.onProgress?.("progress_2", 10, 100);

		expect(onStatusChange).not.toHaveBeenCalled();
		expect(getUploadProgress("progress_2")).toEqual({ bytes: 10, total: 100 });
	});

	test("reported bytes never go backwards", () => {
		const { handlers } = connect([makePendingUpload({ id: "progress_3", status: "syncing" })]);

		handlers.onProgress?.("progress_3", 80, 100);
		handlers.onProgress?.("progress_3", 40, 100);

		expect(getUploadProgress("progress_3")).toEqual({ bytes: 80, total: 100 });
	});

	test("progress is dropped once the upload finishes", () => {
		const { handlers, onComplete } = connect([
			makePendingUpload({ id: "progress_4", status: "syncing" }),
		]);

		handlers.onProgress?.("progress_4", 100, 100);
		handlers.onCompletion?.("progress_4", null);

		expect(onComplete).toHaveBeenCalled();
		expect(getUploadProgress("progress_4")).toBeNull();
	});
});
