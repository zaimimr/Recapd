import type { GalleryItem } from "./mediaList";

export const SIGNED_URL_TTL_SECONDS = 60 * 60;
export const REFRESH_BUFFER_MS = 10 * 60 * 1000;
const TRANSFORM_CONCURRENCY = 6;
const THUMB_RESIGN_LIMIT = 1;

export const THUMBNAIL_TRANSFORM = {
	width: 720,
	height: 720,
	resize: "cover" as const,
	quality: 60,
};

type SignOptions = { transform: typeof THUMBNAIL_TRANSFORM };

type SignResult<T> = Promise<{ data: T | null; error: unknown }>;

export type StorageSigner = {
	from(bucket: string): {
		createSignedUrls(
			paths: string[],
			expiresIn: number
		): SignResult<{ path: string | null; signedUrl: string | null }[]>;
		createSignedUrl(
			path: string,
			expiresIn: number,
			options?: SignOptions
		): SignResult<{ signedUrl: string }>;
	};
};

export type ThumbSource =
	| { kind: "thumbnail"; path: string }
	| { kind: "transform"; path: string }
	| { kind: "placeholder" };

type ThumbInput = Pick<GalleryItem, "id" | "media_type" | "storage_path" | "thumbnail_path">;

export function isHeicPath(path: string | null | undefined): boolean {
	return Boolean(path && /\.(heic|heif)$/i.test(path));
}

export function pickThumbSource(item: Omit<ThumbInput, "id">): ThumbSource {
	if (item.thumbnail_path) return { kind: "thumbnail", path: item.thumbnail_path };
	if (item.media_type === "photo" && item.storage_path && !isHeicPath(item.storage_path)) {
		return { kind: "transform", path: item.storage_path };
	}
	return { kind: "placeholder" };
}

export function latestOnly() {
	let started = 0;
	let applied = 0;
	return () => {
		const run = ++started;
		return () => {
			if (run < applied) return false;
			applied = run;
			return true;
		};
	};
}

export function createSignedUrlResolver(storage: StorageSigner, now: () => number = Date.now) {
	const cache = new Map<string, { url: string; expiresAt: number }>();
	const failures = new Map<string, number>();

	function cached(key: string, buffer = REFRESH_BUFFER_MS): string | null {
		const entry = cache.get(key);
		return entry && entry.expiresAt - now() > buffer ? entry.url : null;
	}

	function remember(key: string, url: string) {
		cache.set(key, { url, expiresAt: now() + SIGNED_URL_TTL_SECONDS * 1000 });
	}

	const thumbKey = (path: string) => JSON.stringify(["thumbnails", path, null]);
	const transformKey = (path: string) => JSON.stringify(["event-photos", path, "t"]);
	const exhausted = (key: string) => (failures.get(key) ?? 0) > THUMB_RESIGN_LIMIT;

	function sourceFor(item: ThumbInput): ThumbSource {
		const stored = pickThumbSource(item);
		const source =
			stored.kind === "thumbnail" && exhausted(thumbKey(stored.path))
				? pickThumbSource({ ...item, thumbnail_path: null })
				: stored;
		return source.kind === "transform" && exhausted(transformKey(source.path))
			? { kind: "placeholder" }
			: source;
	}

	async function signOne(bucket: string, path: string, options?: SignOptions) {
		const key = JSON.stringify([bucket, path, options ? "t" : null]);
		const hit = cached(key);
		if (hit) return hit;
		const { data, error } = await storage
			.from(bucket)
			.createSignedUrl(path, SIGNED_URL_TTL_SECONDS, options);
		if (error || !data?.signedUrl) throw error ?? new Error("Signed URL was not returned");
		remember(key, data.signedUrl);
		return data.signedUrl;
	}

	async function thumbnails(items: ThumbInput[]): Promise<Record<string, string>> {
		const urls: Record<string, string> = {};
		const pending = new Map<string, ThumbInput[]>();
		const transforms: ThumbInput[] = [];
		for (const item of items) {
			const source = sourceFor(item);
			if (source.kind === "thumbnail") {
				const hit = cached(thumbKey(source.path));
				if (hit) urls[item.id] = hit;
				else pending.set(source.path, [...(pending.get(source.path) ?? []), item]);
			} else if (source.kind === "transform") {
				transforms.push(item);
			}
		}
		if (pending.size > 0) {
			const { data } = await storage
				.from("thumbnails")
				.createSignedUrls([...pending.keys()], SIGNED_URL_TTL_SECONDS)
				.catch(() => ({ data: null }));
			for (const entry of data ?? []) {
				if (!entry.path || !entry.signedUrl) continue;
				remember(thumbKey(entry.path), entry.signedUrl);
				for (const item of pending.get(entry.path) ?? []) urls[item.id] = entry.signedUrl;
				pending.delete(entry.path);
			}
			for (const [path, waiting] of pending) {
				const valid = cached(thumbKey(path), 0);
				for (const item of waiting) {
					if (valid) urls[item.id] = valid;
					else if (pickThumbSource({ ...item, thumbnail_path: null }).kind === "transform") {
						transforms.push(item);
					}
				}
			}
		}
		let next = 0;
		const worker = async () => {
			while (next < transforms.length) {
				const item = transforms[next++];
				const url = await signOne("event-photos", item.storage_path, {
					transform: THUMBNAIL_TRANSFORM,
				}).catch(() => cached(transformKey(item.storage_path), 0));
				if (url) urls[item.id] = url;
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(TRANSFORM_CONCURRENCY, transforms.length) }, worker)
		);
		return urls;
	}

	async function retryThumbnail(item: ThumbInput, failedUrl: string): Promise<string | null> {
		const source = sourceFor(item);
		if (source.kind !== "placeholder") {
			const key = source.kind === "thumbnail" ? thumbKey(source.path) : transformKey(source.path);
			if (cache.get(key)?.url === failedUrl) {
				cache.delete(key);
				failures.set(key, (failures.get(key) ?? 0) + 1);
			}
		}
		const url = (await thumbnails([item]))[item.id] ?? null;
		return url === failedUrl ? null : url;
	}

	function original(path: string, fresh = false): Promise<string> {
		if (fresh) cache.delete(JSON.stringify(["event-photos", path, null]));
		return signOne("event-photos", path);
	}

	return { thumbnails, retryThumbnail, original };
}

export type SignedUrlResolver = ReturnType<typeof createSignedUrlResolver>;
