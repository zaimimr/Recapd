import { describe, expect, it, vi } from "vitest";
import type { GalleryItem } from "../mediaList";
import {
	createSignedUrlResolver,
	latestOnly,
	pickThumbSource,
	REFRESH_BUFFER_MS,
	SIGNED_URL_TTL_SECONDS,
	THUMBNAIL_TRANSFORM,
} from "../signedUrls";

type ItemInput = Pick<GalleryItem, "id" | "media_type" | "storage_path" | "thumbnail_path">;

function item(overrides: Partial<ItemInput> = {}): ItemInput {
	return {
		id: "a",
		media_type: "photo",
		storage_path: "e/u/1_a.jpg",
		thumbnail_path: "e/u/1_a_thumb.jpg",
		...overrides,
	};
}

describe("pickThumbSource", () => {
	it("uses the thumbnail when there is one", () => {
		expect(pickThumbSource(item())).toEqual({
			kind: "thumbnail",
			path: "e/u/1_a_thumb.jpg",
		});
	});

	it("uses a video thumbnail when there is one", () => {
		const video = item({ media_type: "video", storage_path: "e/u/1_a.mov" });
		expect(pickThumbSource(video).kind).toBe("thumbnail");
	});

	it("falls back to the transformed original for a photo without a thumbnail", () => {
		expect(pickThumbSource(item({ thumbnail_path: null }))).toEqual({
			kind: "transform",
			path: "e/u/1_a.jpg",
		});
		expect(THUMBNAIL_TRANSFORM).toEqual({ width: 720, height: 720, resize: "cover", quality: 60 });
	});

	it("shows a placeholder for HEIC or HEIF without a thumbnail", () => {
		expect(pickThumbSource(item({ thumbnail_path: null, storage_path: "e/u/1_a.HEIC" }))).toEqual({
			kind: "placeholder",
		});
		expect(pickThumbSource(item({ thumbnail_path: null, storage_path: "e/u/1_a.heif" }))).toEqual({
			kind: "placeholder",
		});
	});

	it("shows a placeholder for a video without a thumbnail", () => {
		const video = item({ media_type: "video", storage_path: "e/u/1_a.mp4", thumbnail_path: null });
		expect(pickThumbSource(video)).toEqual({ kind: "placeholder" });
	});
});

function fakeStorage() {
	const batch = vi.fn(async (paths: string[]) => ({
		data: paths.map((path) => ({
			path,
			signedUrl: `https://t/${path}?n=${batch.mock.calls.length}`,
		})),
		error: null,
	}));
	const single = vi.fn(async (path: string) => ({
		data: { signedUrl: `https://o/${path}?n=${single.mock.calls.length}` },
		error: null,
	}));
	const buckets: string[] = [];
	const storage = {
		from(bucket: string) {
			buckets.push(bucket);
			return { createSignedUrls: batch, createSignedUrl: single };
		},
	};
	return { storage, batch, single, buckets };
}

describe("createSignedUrlResolver", () => {
	it("signs all thumbnails in one batch call for one hour", async () => {
		const fake = fakeStorage();
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const urls = await resolver.thumbnails([
			item({ id: "a", thumbnail_path: "e/u/a_thumb.jpg" }),
			item({ id: "b", thumbnail_path: "e/u/b_thumb.jpg" }),
		]);
		expect(fake.batch).toHaveBeenCalledTimes(1);
		expect(fake.batch).toHaveBeenCalledWith(
			["e/u/a_thumb.jpg", "e/u/b_thumb.jpg"],
			SIGNED_URL_TTL_SECONDS
		);
		expect(fake.buckets).toContain("thumbnails");
		expect(urls.a).toContain("e/u/a_thumb.jpg");
		expect(urls.b).toContain("e/u/b_thumb.jpg");
	});

	it("signs the transformed original for photos without a thumbnail and skips placeholders", async () => {
		const fake = fakeStorage();
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const urls = await resolver.thumbnails([
			item({ id: "p", thumbnail_path: null, storage_path: "e/u/p.jpg" }),
			item({ id: "h", thumbnail_path: null, storage_path: "e/u/h.heic" }),
		]);
		expect(fake.batch).not.toHaveBeenCalled();
		expect(fake.single).toHaveBeenCalledTimes(1);
		expect(fake.single).toHaveBeenCalledWith("e/u/p.jpg", SIGNED_URL_TTL_SECONDS, {
			transform: THUMBNAIL_TRANSFORM,
		});
		expect(fake.buckets).toContain("event-photos");
		expect(urls.p).toContain("e/u/p.jpg");
		expect(urls.h).toBeUndefined();
	});

	it("reuses cached urls until 10 minutes before they expire", async () => {
		const fake = fakeStorage();
		let now = 0;
		const resolver = createSignedUrlResolver(fake.storage, () => now);
		const first = await resolver.thumbnails([item()]);
		now = SIGNED_URL_TTL_SECONDS * 1000 - REFRESH_BUFFER_MS - 1000;
		const second = await resolver.thumbnails([item()]);
		expect(fake.batch).toHaveBeenCalledTimes(1);
		expect(second.a).toBe(first.a);
		now = SIGNED_URL_TTL_SECONDS * 1000 - REFRESH_BUFFER_MS + 1000;
		const third = await resolver.thumbnails([item()]);
		expect(fake.batch).toHaveBeenCalledTimes(2);
		expect(third.a).not.toBe(first.a);
	});

	it("keeps the refresh buffer longer than a 5 minute refresh tick", () => {
		expect(REFRESH_BUFFER_MS).toBeGreaterThanOrEqual(10 * 60 * 1000);
	});

	it("re-signs an original with less than 10 minutes left", async () => {
		const fake = fakeStorage();
		let now = 0;
		const resolver = createSignedUrlResolver(fake.storage, () => now);
		const first = await resolver.original("e/u/v.mp4");
		now = SIGNED_URL_TTL_SECONDS * 1000 - 9 * 60 * 1000;
		const second = await resolver.original("e/u/v.mp4");
		expect(fake.single).toHaveBeenCalledTimes(2);
		expect(second).not.toBe(first);
	});

	it("signs at most 6 transformed originals at a time", async () => {
		let active = 0;
		let peak = 0;
		const single = vi.fn(async (path: string) => {
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 5));
			active -= 1;
			return { data: { signedUrl: `https://o/${path}` }, error: null };
		});
		const storage = {
			from: () => ({ createSignedUrls: vi.fn(), createSignedUrl: single }),
		};
		const resolver = createSignedUrlResolver(storage, () => 0);
		const photos = Array.from({ length: 20 }, (_, index) =>
			item({ id: `p${index}`, thumbnail_path: null, storage_path: `e/u/p${index}.jpg` })
		);
		const urls = await resolver.thumbnails(photos);
		expect(single).toHaveBeenCalledTimes(20);
		expect(peak).toBe(6);
		expect(Object.keys(urls)).toHaveLength(20);
	});

	it("signs originals without a transform and caches them", async () => {
		const fake = fakeStorage();
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const first = await resolver.original("e/u/v.mp4");
		const second = await resolver.original("e/u/v.mp4");
		expect(fake.single).toHaveBeenCalledTimes(1);
		expect(fake.single).toHaveBeenCalledWith("e/u/v.mp4", SIGNED_URL_TTL_SECONDS, undefined);
		expect(fake.buckets).toEqual(["event-photos"]);
		expect(second).toBe(first);
	});

	it("signs an original again when a fresh url is asked for", async () => {
		const fake = fakeStorage();
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const first = await resolver.original("e/u/1_a.jpg");
		const second = await resolver.original("e/u/1_a.jpg", true);
		expect(second).not.toBe(first);
		expect(await resolver.original("e/u/1_a.jpg")).toBe(second);
		expect(fake.single).toHaveBeenCalledTimes(2);
	});

	it("leaves out thumbnails the batch could not sign when no transform can stand in", async () => {
		const fake = fakeStorage();
		fake.batch.mockResolvedValueOnce({
			data: [
				{ path: "e/u/a_thumb.jpg", signedUrl: "https://t/a" },
				{ path: "e/u/b_thumb.jpg", signedUrl: null as unknown as string },
			],
			error: null,
		});
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const urls = await resolver.thumbnails([
			item({ id: "a", thumbnail_path: "e/u/a_thumb.jpg" }),
			item({
				id: "b",
				media_type: "video",
				storage_path: "e/u/b.mov",
				thumbnail_path: "e/u/b_thumb.jpg",
			}),
		]);
		expect(urls).toEqual({ a: "https://t/a" });
		expect(fake.single).not.toHaveBeenCalled();
	});

	it("signs a photo transform when the batch omits its stored thumbnail", async () => {
		const fake = fakeStorage();
		fake.batch.mockResolvedValueOnce({ data: [], error: null });
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const urls = await resolver.thumbnails([item()]);
		expect(urls).toEqual({ a: "https://o/e/u/1_a.jpg?n=1" });
		expect(fake.single).toHaveBeenCalledWith("e/u/1_a.jpg", SIGNED_URL_TTL_SECONDS, {
			transform: THUMBNAIL_TRANSFORM,
		});
	});

	it("keeps a url that has not expired when a refresh cannot sign it again", async () => {
		const fake = fakeStorage();
		let time = 0;
		const resolver = createSignedUrlResolver(fake.storage, () => time);
		const video = item({ media_type: "video", storage_path: "e/u/1_a.mov" });
		const first = await resolver.thumbnails([video]);
		time = SIGNED_URL_TTL_SECONDS * 1000 - REFRESH_BUFFER_MS + 1;
		fake.batch.mockRejectedValueOnce(new Error("offline"));
		expect(await resolver.thumbnails([video])).toEqual(first);
	});

	it("drops an expired url when a refresh cannot sign it again", async () => {
		const fake = fakeStorage();
		let time = 0;
		const resolver = createSignedUrlResolver(fake.storage, () => time);
		const video = item({ media_type: "video", storage_path: "e/u/1_a.mov" });
		await resolver.thumbnails([video]);
		time = SIGNED_URL_TTL_SECONDS * 1000 + 1;
		fake.batch.mockResolvedValueOnce({ data: [], error: null });
		expect(await resolver.thumbnails([video])).toEqual({});
	});

	it("re-signs a failed thumbnail once, then falls back to the photo transform", async () => {
		const fake = fakeStorage();
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const first = (await resolver.thumbnails([item()])).a;
		const second = await resolver.retryThumbnail(item(), first);
		expect(second).toBe("https://t/e/u/1_a_thumb.jpg?n=2");
		const third = await resolver.retryThumbnail(item(), second!);
		expect(third).toBe("https://o/e/u/1_a.jpg?n=1");
		expect(await resolver.thumbnails([item()])).toEqual({ a: third });
	});

	it("stops at a placeholder once the transform has also failed twice", async () => {
		const fake = fakeStorage();
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const photo = item({ thumbnail_path: null });
		const first = (await resolver.thumbnails([photo])).a;
		const second = await resolver.retryThumbnail(photo, first);
		expect(second).toBe("https://o/e/u/1_a.jpg?n=2");
		expect(await resolver.retryThumbnail(photo, second!)).toBeNull();
		expect(await resolver.thumbnails([photo])).toEqual({});
		expect(fake.single).toHaveBeenCalledTimes(2);
	});

	it("gives a failed video thumbnail one re-sign and then a placeholder", async () => {
		const fake = fakeStorage();
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const video = item({ media_type: "video", storage_path: "e/u/1_a.mov" });
		const first = (await resolver.thumbnails([video])).a;
		const second = await resolver.retryThumbnail(video, first);
		expect(second).not.toBe(first);
		expect(await resolver.retryThumbnail(video, second!)).toBeNull();
		expect(fake.single).not.toHaveBeenCalled();
	});

	it("ignores a failure report for a url that is no longer current", async () => {
		const fake = fakeStorage();
		const resolver = createSignedUrlResolver(fake.storage, () => 0);
		const current = (await resolver.thumbnails([item()])).a;
		expect(await resolver.retryThumbnail(item(), "https://t/old")).toBe(current);
		expect(fake.batch).toHaveBeenCalledTimes(1);
	});
});

describe("latestOnly", () => {
	it("rejects an older refresh that completes after a newer one", () => {
		const begin = latestOnly();
		const older = begin();
		const newer = begin();
		expect(newer()).toBe(true);
		expect(older()).toBe(false);
	});

	it("accepts refreshes that complete in order", () => {
		const begin = latestOnly();
		const older = begin();
		const newer = begin();
		expect(older()).toBe(true);
		expect(newer()).toBe(true);
	});
});
