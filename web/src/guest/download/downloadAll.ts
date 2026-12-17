import { downloadZip } from "client-zip";
import { countBytes, fetchOriginal, type SaveTarget, triggerDownload } from "./saveItem";

const MB = 1024 * 1024;

export const BATCH_SIZE = 20;
export const BATCH_MAX_BYTES = 300 * MB;
export const DISK_STREAM_BYTES = 500 * MB;
export const ZIP_PART_MAX_BYTES = 400 * MB;
export const UNKNOWN_SIZE_BYTES = 50 * MB;
const BATCH_CONCURRENCY = 3;
const OBJECT_URL_LIFETIME_MS = 60_000;

type Sized = { file_size_bytes?: number | null };

export type DownloadItem = SaveTarget & Sized;

export type Batch = { start: number; end: number };

export type Progress = { done: number; total: number; bytes: number; totalBytes: number };

export function planBatches(
	items: Sized[],
	maxItems: number = BATCH_SIZE,
	maxBytes: number = BATCH_MAX_BYTES
): Batch[] {
	const batches: Batch[] = [];
	let start = 0;
	let bytes = 0;
	items.forEach((item, index) => {
		const size = item.file_size_bytes ?? 0;
		const count = index - start;
		if (count > 0 && (count >= maxItems || bytes + size > maxBytes)) {
			batches.push({ start, end: index });
			start = index;
			bytes = 0;
		}
		bytes += size;
	});
	if (items.length > start) batches.push({ start, end: items.length });
	return batches;
}

export function batchLabel(batch: Batch, total: number): string {
	if (batch.start === 0 && batch.end === total) return `Save all ${total}`;
	if (batch.end - batch.start === 1) return `Save ${batch.end} of ${total}`;
	return `Save ${batch.start + 1}-${batch.end} of ${total}`;
}

export function knownTotalBytes(items: Sized[]): number {
	let sum = 0;
	for (const item of items) {
		if (!item.file_size_bytes) return 0;
		sum += item.file_size_bytes;
	}
	return sum;
}

export function progressPercent({ done, total, bytes, totalBytes }: Progress): number {
	const ratio = totalBytes > 0 ? bytes / totalBytes : total > 0 ? done / total : 0;
	return Math.max(0, Math.min(100, Math.floor(ratio * 100)));
}

export function zipName(code: string): string {
	return `recapd-${code}.zip`;
}

export function planZipParts(items: Sized[], maxBytes: number = ZIP_PART_MAX_BYTES): Batch[] {
	return planBatches(
		items.map((item) => ({ file_size_bytes: item.file_size_bytes ?? UNKNOWN_SIZE_BYTES })),
		Number.POSITIVE_INFINITY,
		maxBytes
	);
}

export function zipPartName(code: string, part: number, parts: number): string {
	return parts > 1 ? `recapd-${code}-part${part + 1}.zip` : zipName(code);
}

export function shouldStreamToDisk(items: Sized[]): boolean {
	return items.reduce((sum, item) => sum + (item.file_size_bytes ?? 0), 0) > DISK_STREAM_BYTES;
}

export type Tracker = {
	onBytes: (bytes: number) => void;
	onItemDone: () => void;
	onItemFailed: () => void;
};

export type TransferDeps = {
	originalUrl: (path: string) => Promise<string>;
	fetchImpl?: typeof fetch;
	signal: AbortSignal;
};

export async function prepareBatch(
	items: DownloadItem[],
	names: string[],
	deps: TransferDeps,
	tracker: Tracker
): Promise<File[]> {
	const files: (File | null)[] = Array(items.length).fill(null);
	let next = 0;
	const worker = async () => {
		while (next < items.length && !deps.signal.aborted) {
			const index = next++;
			try {
				const file = await fetchOriginal(items[index], names[index], {
					...deps,
					onBytes: tracker.onBytes,
				});
				if (navigator.canShare?.({ files: [file] })) {
					files[index] = file;
					tracker.onItemDone();
				} else {
					tracker.onItemFailed();
				}
			} catch {
				if (!deps.signal.aborted) tracker.onItemFailed();
			}
		}
	};
	await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, items.length) }, worker));
	return files.filter((file): file is File => file !== null);
}

const STAGE_MAX_BYTES = 64 * 1024 * 1024;

export function zipStream(
	items: DownloadItem[],
	names: string[],
	{ originalUrl, fetchImpl = fetch, signal }: TransferDeps,
	tracker: Tracker
): Response {
	async function* entries() {
		for (const [index, item] of items.entries()) {
			if (signal.aborted) return;
			let input: Blob | Response;
			try {
				const url = await originalUrl(item.storage_path);
				const response = await fetchImpl(url, { signal });
				if (!response.ok) throw new Error(`Download failed with status ${response.status}`);
				const counted = countBytes(response, tracker.onBytes);
				const size =
					item.file_size_bytes ?? (item.media_type === "video" ? Number.POSITIVE_INFINITY : 0);
				input = size <= STAGE_MAX_BYTES ? await counted.blob() : counted;
			} catch {
				if (signal.aborted) return;
				tracker.onItemFailed();
				continue;
			}
			const modified = new Date(item.captured_at);
			yield {
				input,
				name: names[index],
				lastModified: Number.isNaN(modified.getTime()) ? undefined : modified,
			};
			tracker.onItemDone();
		}
	}
	return downloadZip(entries());
}

type SavePickerWindow = Window & {
	showSaveFilePicker?: (options: {
		suggestedName: string;
		types: { description: string; accept: Record<string, string[]> }[];
	}) => Promise<FileSystemFileHandle>;
};

export function pickZipDestination(name: string): Promise<FileSystemFileHandle> | null {
	const picker = (window as SavePickerWindow).showSaveFilePicker;
	if (typeof picker !== "function") return null;
	return picker.call(window, {
		suggestedName: name,
		types: [{ description: "ZIP archive", accept: { "application/zip": [".zip"] } }],
	});
}

function deliverBlob(blob: Blob, name: string) {
	const url = URL.createObjectURL(blob);
	triggerDownload(url, name);
	setTimeout(() => URL.revokeObjectURL(url), OBJECT_URL_LIFETIME_MS);
}

export async function saveZipPart(
	items: DownloadItem[],
	names: string[],
	name: string,
	deps: TransferDeps,
	tracker: Tracker,
	{
		handle,
		deliver = deliverBlob,
	}: { handle?: FileSystemFileHandle; deliver?: (blob: Blob, name: string) => void } = {}
): Promise<number> {
	let entries = 0;
	const response = zipStream(items, names, deps, {
		...tracker,
		onItemDone: () => {
			entries += 1;
			tracker.onItemDone();
		},
	});
	if (!response.body) throw new Error("ZIP stream is empty");
	if (handle) {
		const writable = await handle.createWritable();
		await response.body.pipeTo(writable, { signal: deps.signal, preventClose: true });
		if (entries > 0) await writable.close();
		else await writable.abort();
		return entries;
	}
	const blob = await response.blob();
	if (deps.signal.aborted || entries === 0) return entries;
	deliver(blob, name);
	return entries;
}
