import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { encode } from "https://esm.sh/blurhash@2.0.5";
import { decode as decodeJpeg } from "https://esm.sh/jpeg-js@0.4.4";
import { validMediaPaths } from "../_shared/mediaPath.ts";

const jsonHeaders = {
	"Content-Type": "application/json",
};
const CRON_SECRET_HEADER = "x-cron-secret";
const THUMBNAILS_BUCKET = "thumbnails";
const ORIGINALS_BUCKET = "event-photos";
const BLURHASH_COMPONENTS_X = 4;
const BLURHASH_COMPONENTS_Y = 3;

interface MediaRecord {
	event_id: string;
	id: string;
	storage_path: string;
	thumbnail_path: string | null;
	media_type: string;
	blurhash: string | null;
}

const mediaColumns = "id,event_id,storage_path,thumbnail_path,media_type,blurhash";
const maxBytes = 2 * 1024 * 1024;

async function validWebhook(headers: Headers, secret: string, id: string) {
	const time = headers.get("x-blurhash-time");
	const signature = headers.get("x-blurhash-signature");
	if (
		!time ||
		!signature ||
		!/^\d{10}$/.test(time) ||
		Math.abs(Date.now() / 1000 - Number(time)) > 300 ||
		!/^[0-9a-f]{64}$/.test(signature)
	)
		return false;
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["verify"]
	);
	const bytes = Uint8Array.from(signature.match(/../g)!, (pair) => Number.parseInt(pair, 16));
	return crypto.subtle.verify("HMAC", key, bytes, encoder.encode(`blurhash:${time}:${id}`));
}

function isHeic(path: string): boolean {
	return /\.(heic|heif)$/i.test(path);
}

async function fetchDecodableBytes(
	supabase: SupabaseClient,
	record: MediaRecord
): Promise<{ data: Uint8Array; width: number; height: number } | null> {
	if (record.thumbnail_path) {
		const { data, error } = await supabase.storage
			.from(THUMBNAILS_BUCKET)
			.createSignedUrl(record.thumbnail_path, 600);
		if (!error && data?.signedUrl) {
			const decoded = await downloadAndDecode(data.signedUrl);
			if (decoded) return decoded;
		}
	}

	if (record.media_type === "photo" && !isHeic(record.storage_path)) {
		const transform = { width: 128, height: 128, resize: "cover" as const, quality: 60 };
		const { data, error } = await supabase.storage
			.from(ORIGINALS_BUCKET)
			.createSignedUrl(record.storage_path, 600, { transform });
		if (!error && data?.signedUrl) {
			const decoded = await downloadAndDecode(data.signedUrl);
			if (decoded) return decoded;
		}
	}

	return null;
}

async function downloadAndDecode(
	url: string
): Promise<{ data: Uint8Array; width: number; height: number } | null> {
	try {
		const response = await fetch(url, { headers: { Accept: "image/jpeg" } });
		if (!response.ok) return null;
		if (!response.body || Number(response.headers.get("content-length")) > maxBytes) return null;
		const buffer = new Uint8Array(maxBytes);
		let length = 0;
		for await (const chunk of response.body) {
			if (length + chunk.length > maxBytes) return null;
			buffer.set(chunk, length);
			length += chunk.length;
		}
		const decoded = decodeJpeg(buffer.subarray(0, length), {
			useTArray: true,
			maxResolutionInMP: 2,
			maxMemoryUsageInMB: 32,
		});
		return { data: decoded.data, width: decoded.width, height: decoded.height };
	} catch (error) {
		console.error("Decode failed", error);
		return null;
	}
}

function computeBlurhash(pixels: { data: Uint8Array; width: number; height: number }): string {
	return encode(
		new Uint8ClampedArray(pixels.data),
		pixels.width,
		pixels.height,
		BLURHASH_COMPONENTS_X,
		BLURHASH_COMPONENTS_Y
	);
}

async function processRecord(supabase: SupabaseClient, record: MediaRecord): Promise<boolean> {
	if (!validMediaPaths(record)) return false;
	const pixels = await fetchDecodableBytes(supabase, record);
	if (!pixels) return false;
	const blurhash = computeBlurhash(pixels);
	const update = supabase
		.from("media_items")
		.update({ blurhash })
		.eq("id", record.id)
		.eq("event_id", record.event_id)
		.eq("storage_path", record.storage_path)
		.eq("media_type", record.media_type)
		.is("deleted_at", null)
		.is("blurhash", null);
	const { data, error } = await (record.thumbnail_path === null
		? update.is("thumbnail_path", null)
		: update.eq("thumbnail_path", record.thumbnail_path)
	)
		.select("id")
		.maybeSingle();
	if (error) throw error;
	return Boolean(data);
}

Deno.serve(async (req) => {
	const secret = Deno.env.get("CRON_SECRET");
	const unauthorized = () =>
		new Response(JSON.stringify({ success: false, error: "Unauthorized" }), {
			headers: jsonHeaders,
			status: 401,
		});
	if (!secret || req.method !== "POST") return unauthorized();
	const backfill = req.headers.get(CRON_SECRET_HEADER) === secret;
	if (!backfill && !req.headers.has("x-blurhash-signature")) return unauthorized();
	const payload = await req.json().catch(() => null);
	const id = payload?.record?.id;
	if (!backfill && (typeof id !== "string" || !(await validWebhook(req.headers, secret, id))))
		return unauthorized();
	const supabase = createClient(
		Deno.env.get("SUPABASE_URL")!,
		Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
		{ auth: { autoRefreshToken: false, persistSession: false } }
	);
	if (!backfill) {
		try {
			const { data, error } = await supabase
				.from("media_items")
				.select(mediaColumns)
				.eq("id", id)
				.is("blurhash", null)
				.is("deleted_at", null)
				.maybeSingle();
			if (error) throw error;
			const handled = data ? await processRecord(supabase, data) : false;
			return new Response(JSON.stringify({ success: true, handled }), { headers: jsonHeaders });
		} catch {
			return new Response(JSON.stringify({ success: false, error: "Processing failed" }), {
				headers: jsonHeaders,
				status: 500,
			});
		}
	}
	const batchSize = Number.isInteger(payload?.batchSize)
		? Math.max(1, Math.min(payload.batchSize, 100))
		: 25;

	const results = {
		processed: 0,
		succeeded: 0,
		skipped: 0,
		failed: 0,
		errors: [] as string[],
	};

	try {
		const { data: rows, error: fetchError } = await supabase
			.from("media_items")
			.select(mediaColumns)
			.is("blurhash", null)
			.is("deleted_at", null)
			.limit(batchSize);

		if (fetchError) {
			throw new Error(`Failed to fetch media items: ${fetchError.message}`);
		}

		for (const record of (rows ?? []) as MediaRecord[]) {
			results.processed++;
			try {
				const handled = await processRecord(supabase, record);
				if (handled) {
					results.succeeded++;
				} else {
					results.skipped++;
				}
			} catch (error) {
				results.failed++;
				results.errors.push(
					`${record.id}: ${error instanceof Error ? error.message : "Unknown error"}`
				);
			}
		}

		return new Response(
			JSON.stringify({ success: true, message: `Processed ${results.processed} rows`, results }),
			{ headers: jsonHeaders }
		);
	} catch (error) {
		console.error("Backfill failed", error);
		return new Response(JSON.stringify({ success: false, error: "Internal server error" }), {
			status: 500,
			headers: jsonHeaders,
		});
	}
});
