import AsyncStorage from "@react-native-async-storage/async-storage";
import {
	cacheDirectory,
	copyAsync,
	deleteAsync,
	documentDirectory,
	downloadAsync,
	getInfoAsync,
	makeDirectoryAsync,
	readAsStringAsync,
	readDirectoryAsync,
} from "expo-file-system/legacy";
import * as ImageManipulator from "expo-image-manipulator";
import * as VideoThumbnails from "expo-video-thumbnails";
import { useEffect, useRef, useState } from "react";
import type { MediaItemInsert, MediaItemWithUser } from "@/types/database";
import { safeDate } from "./dateUtils";
import { logger } from "./logger";
import { addUploadBreadcrumb } from "./sentry";
import { supabase } from "./supabase";
import { uploadMediaResumable } from "./tusUpload";
import {
	cleanupOrphanedUploadSources,
	type MaterializedSource,
	materializeUploadSource,
	UploadSourceUnavailableError,
} from "./uploadSource";

export { cleanupOrphanedUploadSources, UploadSourceUnavailableError };

const DOWNLOADED_PHOTOS_KEY = "recapd_downloaded_photos";
const SIGNED_URL_TTL_SECONDS = 60 * 60;
const SIGNED_URL_REFRESH_BUFFER_MS = 60 * 1000;
const SIGN_BATCH_MAX = 100;
const TRANSFORM_SIGN_CONCURRENCY = 4;
const SIGN_RETRY_DELAYS_MS = [2000, 6000];
const TUS_PHOTO_TIMEOUT_MS = 30 * 60 * 1000;
const TUS_VIDEO_TIMEOUT_MS = 60 * 60 * 1000;
interface SignedUrl {
	url: string;
	expiresAt: number;
}

const signedUrlCache = new Map<string, SignedUrl>();
const signedUrlRequests = new Map<string, Promise<SignedUrl>>();
const signedUrlFailureListeners = new Set<(url: string) => void>();
const PHOTO_THUMBNAIL_TRANSFORM = {
	width: 720,
	height: 720,
	quality: 60,
	resize: "cover" as const,
};

export interface UploadResult {
	success: boolean;
	path?: string;
	error?: string;
	failureReason?: UploadFailureReason;
	thumbnailPath?: string | null;
	mediaItem?: MediaItemWithUser;
}

export interface UploadProgress {
	current: number;
	total: number;
	percentage: number;
}

export type MediaType = "photo" | "video";
export type UploadFailureReason =
	| "timeout"
	| "network"
	| "permission"
	| "storage"
	| "database"
	| "thumbnail"
	| "unknown";

export type DownloadFailureReason = "out_of_space" | "network" | "server" | "unknown";

export class DownloadError extends Error {
	readonly reason: DownloadFailureReason;

	constructor(reason: DownloadFailureReason, cause?: unknown) {
		super(`Download failed: ${reason}`);
		this.name = "DownloadError";
		this.reason = reason;
		if (cause !== undefined) {
			(this as { cause?: unknown }).cause = cause;
		}
	}
}

function isOutOfSpaceMessage(message: string): boolean {
	const lower = message.toLowerCase();
	return (
		lower.includes("no space left") ||
		lower.includes("enough space") ||
		lower.includes("nsposixerrordomain code=28") ||
		lower.includes("code=640") ||
		lower.includes("enospc") ||
		lower.includes("disk full")
	);
}

export function classifyDownloadError(error: unknown): DownloadFailureReason {
	const message = error instanceof Error ? error.message : String(error);
	if (isOutOfSpaceMessage(message)) return "out_of_space";
	if (isNetworkErrorMessage(message)) return "network";
	return "unknown";
}

export function describeDownloadFailure(reason: DownloadFailureReason): string {
	switch (reason) {
		case "out_of_space":
			return "Your device is out of storage. Free up some space, then try again.";
		case "network":
			return "Your connection dropped. Reconnect to a stronger network and try again.";
		case "server":
			return "We couldn't reach the photo right now. Please try again in a moment.";
		default:
			return "Something went wrong. Please try again.";
	}
}

function isNetworkErrorMessage(message: string): boolean {
	const lower = message.toLowerCase();
	return (
		lower.includes("network request failed") ||
		lower.includes("network error") ||
		lower.includes("econnreset") ||
		lower.includes("econnaborted") ||
		lower.includes("etimedout") ||
		lower.includes("enotfound") ||
		lower.includes("socket hang up") ||
		lower.includes("fetch failed")
	);
}

function isRetryableHttpStatus(status: number): boolean {
	return status === 408 || status === 429 || (status >= 500 && status < 600);
}

export function classifyUploadError(error: unknown): UploadFailureReason {
	if (error instanceof UploadSourceUnavailableError) {
		return error.reason === "disk" ? "storage" : "permission";
	}
	if (error instanceof Error) {
		if (error.message === "timeout") return "timeout";
		if (isNetworkErrorMessage(error.message)) return "network";
		const httpStatus = (error as Error & { httpStatus?: number }).httpStatus;
		if (typeof httpStatus === "number" && isRetryableHttpStatus(httpStatus)) {
			return "network";
		}
	}
	return "storage";
}

export interface UploadMediaOptions {
	uri: string;
	eventId: string;
	userId: string;
	capturedAt: Date;
	width?: number;
	height?: number;
	fileSize?: number;
	mediaType?: MediaType;
	duration?: number;
	latitude?: number;
	longitude?: number;
	assetId?: string;
	uploadId?: string;
}

export function getContentType(extension: string, mediaType: MediaType): string {
	if (mediaType === "video") {
		switch (extension) {
			case "mov":
				return "video/quicktime";
			case "webm":
				return "video/webm";
			case "avi":
				return "video/x-msvideo";
			case "m4v":
				return "video/x-m4v";
			default:
				return "video/mp4";
		}
	}
	switch (extension) {
		case "png":
			return "image/png";
		case "heic":
			return "image/heic";
		case "heif":
			return "image/heif";
		case "webp":
			return "image/webp";
		default:
			return "image/jpeg";
	}
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
	let timeoutId: ReturnType<typeof setTimeout> | undefined;
	const timeoutPromise = new Promise<T>((_, reject) => {
		timeoutId = setTimeout(() => reject(new Error("timeout")), timeoutMs);
	});

	return Promise.race([promise, timeoutPromise]).finally(() => {
		if (timeoutId) {
			clearTimeout(timeoutId);
		}
	});
}

export function getPathExtension(filePath: string, mediaType: MediaType): string {
	const fallbackExtension = mediaType === "video" ? "mp4" : "jpg";
	const lastSegment = filePath.split("/").pop() || "";
	const match = lastSegment.match(/\.([a-z0-9]+)$/i);
	return match?.[1]?.toLowerCase() || fallbackExtension;
}

async function getCurrentProfileId(): Promise<string | null> {
	const {
		data: { session },
		error: sessionError,
	} = await supabase.auth.getSession();

	if (sessionError) {
		throw sessionError;
	}

	if (!session) {
		return null;
	}

	const { data, error } = await supabase
		.from("users")
		.select("id")
		.eq("auth_user_id", session.user.id)
		.maybeSingle();

	if (error) {
		throw error;
	}

	return data?.id ?? null;
}

async function uploadFileViaTus(args: {
	bucket: string;
	storagePath: string;
	filePath: string;
	fileSize: number;
	contentType: string;
	mediaType: MediaType;
	fileFingerprint: string;
}): Promise<{ path: string }> {
	const { bucket, storagePath, filePath, fileSize, contentType, mediaType, fileFingerprint } = args;
	const timeoutMs = mediaType === "video" ? TUS_VIDEO_TIMEOUT_MS : TUS_PHOTO_TIMEOUT_MS;
	return withTimeout(
		uploadMediaResumable({
			fileUri: filePath.startsWith("file://") ? filePath : `file://${filePath}`,
			fileSize,
			bucket,
			objectName: storagePath,
			contentType,
			fileFingerprint,
		}),
		timeoutMs
	);
}

async function withTempFileCleanup<T>(uri: string, work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} finally {
		try {
			await deleteAsync(uri, { idempotent: true });
		} catch (error) {
			logger.warn("Temp file cleanup failed", error, { uri });
		}
	}
}

const GRID_THUMB_DIR = `${documentDirectory}grid-thumbs/`;
const GRID_THUMB_TARGET_WIDTH = 512;
const GRID_THUMB_MAX_CONCURRENT = 2;
const GRID_THUMB_MAX_BYTES = 150 * 1024 * 1024;
const GRID_THUMB_PRUNE_EVERY = 50;

let gridThumbWritesSincePrune = 0;
let gridThumbPruneInflight: Promise<void> | null = null;

let gridThumbActive = 0;
const gridThumbWaiters: Array<() => void> = [];
const gridThumbInflight = new Map<string, Promise<string | null>>();

async function acquireGridThumbSlot(): Promise<void> {
	if (gridThumbActive < GRID_THUMB_MAX_CONCURRENT) {
		gridThumbActive++;
		return;
	}
	await new Promise<void>((resolve) => gridThumbWaiters.push(resolve));
	gridThumbActive++;
}

function releaseGridThumbSlot(): void {
	gridThumbActive--;
	const next = gridThumbWaiters.shift();
	if (next) next();
}

async function ensureGridThumbDir(): Promise<void> {
	const info = await getInfoAsync(GRID_THUMB_DIR);
	if (!info.exists) {
		await makeDirectoryAsync(GRID_THUMB_DIR, { intermediates: true });
	}
}

async function pruneGridThumbsToBudget(): Promise<void> {
	try {
		const dirInfo = await getInfoAsync(GRID_THUMB_DIR);
		if (!dirInfo.exists) return;

		const names = await readDirectoryAsync(GRID_THUMB_DIR);
		const entries = await Promise.all(
			names.map(async (name) => {
				const uri = `${GRID_THUMB_DIR}${name}`;
				const info = await getInfoAsync(uri);
				return info.exists && !info.isDirectory
					? { uri, size: info.size ?? 0, modificationTime: info.modificationTime ?? 0 }
					: null;
			})
		);

		const files = entries.filter((e): e is NonNullable<typeof e> => e !== null);
		let total = files.reduce((sum, f) => sum + f.size, 0);
		if (total <= GRID_THUMB_MAX_BYTES) return;

		files.sort((a, b) => a.modificationTime - b.modificationTime);
		for (const file of files) {
			if (total <= GRID_THUMB_MAX_BYTES) break;
			await deleteAsync(file.uri, { idempotent: true });
			total -= file.size;
		}
	} catch (error) {
		logger.warn("Grid thumbnail prune failed", error);
	}
}

function scheduleGridThumbPrune(): void {
	gridThumbWritesSincePrune++;
	if (gridThumbWritesSincePrune < GRID_THUMB_PRUNE_EVERY || gridThumbPruneInflight) return;
	gridThumbWritesSincePrune = 0;
	gridThumbPruneInflight = pruneGridThumbsToBudget().finally(() => {
		gridThumbPruneInflight = null;
	});
}

async function generatePhotoGridThumbnail(
	photoId: string,
	sourceUri: string
): Promise<string | null> {
	try {
		await ensureGridThumbDir();
		const target = `${GRID_THUMB_DIR}${photoId}.jpg`;
		const cached = await getInfoAsync(target);
		if (cached.exists && !cached.isDirectory) {
			return target;
		}
		await acquireGridThumbSlot();
		try {
			const recheck = await getInfoAsync(target);
			if (recheck.exists && !recheck.isDirectory) {
				return target;
			}
			const sourceInfo = await getInfoAsync(sourceUri.replace(/[?#].*$/, ""));
			const usableUri =
				sourceInfo.exists && !sourceInfo.isDirectory ? sourceUri.replace(/[?#].*$/, "") : sourceUri;
			const result = await ImageManipulator.manipulateAsync(
				usableUri,
				[{ resize: { width: GRID_THUMB_TARGET_WIDTH } }],
				{ compress: 0.7, format: ImageManipulator.SaveFormat.JPEG }
			);
			try {
				await copyAsync({ from: result.uri, to: target });
				await deleteAsync(result.uri, { idempotent: true });
				scheduleGridThumbPrune();
				return target;
			} catch {
				return result.uri;
			}
		} finally {
			releaseGridThumbSlot();
		}
	} catch (error) {
		addUploadBreadcrumb(
			"grid-thumb.failed",
			{
				photoId,
				uriScheme: sourceUri.startsWith("ph://")
					? "ph"
					: sourceUri.startsWith("file://")
						? "file"
						: "other",
				err: error instanceof Error ? error.message : String(error),
			},
			"warning"
		);
		return null;
	}
}

export function getOrCreatePhotoGridThumbnail(
	photoId: string,
	sourceUri: string
): Promise<string | null> {
	const existing = gridThumbInflight.get(photoId);
	if (existing) return existing;
	const work = generatePhotoGridThumbnail(photoId, sourceUri).finally(() => {
		gridThumbInflight.delete(photoId);
	});
	gridThumbInflight.set(photoId, work);
	return work;
}

export async function deletePhotoGridThumbnail(photoId: string): Promise<void> {
	try {
		const target = `${GRID_THUMB_DIR}${photoId}.jpg`;
		await deleteAsync(target, { idempotent: true });
	} catch {}
}

export async function createVideoThumbnailUri(
	videoUri: string,
	timeMs: number = 1000
): Promise<string | null> {
	try {
		const info = await getInfoAsync(videoUri.replace(/[?#].*$/, ""));
		const usableUri = info.exists && !info.isDirectory ? videoUri.replace(/[?#].*$/, "") : videoUri;
		const { uri } = await withTimeout(
			VideoThumbnails.getThumbnailAsync(usableUri, {
				time: timeMs,
				quality: 0.7,
			}),
			15000
		);

		return uri;
	} catch (error) {
		addUploadBreadcrumb(
			"thumbnail.generation.failed",
			{
				uriScheme: videoUri.startsWith("ph://")
					? "ph"
					: videoUri.startsWith("file://")
						? "file"
						: "other",
				err: error instanceof Error ? error.message : String(error),
			},
			"warning"
		);
		return null;
	}
}

const videoThumbnailBackfillAttempted = new Set<string>();

export async function backfillVideoThumbnail(media: {
	id: string;
	storage_path: string;
	media_type?: MediaType | string;
	thumbnail_path?: string | null;
	isPending?: boolean;
}): Promise<string | null> {
	if (media.media_type !== "video" || media.thumbnail_path || media.isPending) {
		return null;
	}
	if (videoThumbnailBackfillAttempted.has(media.id)) {
		return null;
	}
	videoThumbnailBackfillAttempted.add(media.id);

	try {
		const signedUrl = await resolveStorageUrl(media.storage_path);
		const thumbnailUri = await createVideoThumbnailUri(signedUrl);
		if (!thumbnailUri) {
			return null;
		}

		const thumbInfo = await getInfoAsync(thumbnailUri);
		const thumbSize =
			thumbInfo.exists && !thumbInfo.isDirectory && typeof thumbInfo.size === "number"
				? thumbInfo.size
				: 0;
		if (thumbSize === 0) {
			await deleteAsync(thumbnailUri, { idempotent: true });
			return null;
		}

		const thumbnailPath = `${media.storage_path.replace(/\.[^./]+$/, "")}_thumb.jpg`;

		await withTempFileCleanup(thumbnailUri, () =>
			uploadFileViaTus({
				bucket: "thumbnails",
				storagePath: thumbnailPath,
				filePath: thumbnailUri,
				fileSize: thumbSize,
				contentType: "image/jpeg",
				mediaType: "photo",
				fileFingerprint: `backfill:${media.id}:${thumbSize}`,
			})
		);

		const { error } = await supabase
			.from("media_items")
			.update({ thumbnail_path: thumbnailPath })
			.eq("id", media.id);
		if (error) {
			logger.warn("Video thumbnail backfill DB update failed", error, { mediaId: media.id });
			return null;
		}

		return thumbnailPath;
	} catch (error) {
		logger.warn("Video thumbnail backfill failed", error, { mediaId: media.id });
		return null;
	}
}

async function generateAndUploadThumbnail(args: {
	sourcePath: string;
	eventId: string;
	userId: string;
	timestamp: number;
	uniqueSuffix: string;
	mediaType: MediaType;
	uploadId: string;
}): Promise<string | null> {
	const { sourcePath, eventId, userId, timestamp, uniqueSuffix, mediaType, uploadId } = args;
	if (mediaType === "photo") {
		return null;
	}

	try {
		const thumbnailUri = await createVideoThumbnailUri(sourcePath);
		if (!thumbnailUri) {
			return null;
		}

		const thumbnailPath = `${eventId}/${userId}/${timestamp}_${uniqueSuffix}_thumb.jpg`;
		const thumbInfo = await getInfoAsync(thumbnailUri);
		const thumbSize =
			thumbInfo.exists && !thumbInfo.isDirectory && typeof thumbInfo.size === "number"
				? thumbInfo.size
				: 0;
		if (thumbSize === 0) {
			logger.warn("Generated thumbnail is empty", undefined, { thumbnailUri });
			return null;
		}

		const result = await withTempFileCleanup(thumbnailUri, () =>
			uploadFileViaTus({
				bucket: "thumbnails",
				storagePath: thumbnailPath,
				filePath: thumbnailUri,
				fileSize: thumbSize,
				contentType: "image/jpeg",
				mediaType: "photo",
				fileFingerprint: `${uploadId}:thumb:${thumbSize}`,
			})
		);

		return result.path;
	} catch (error) {
		logger.warn("Thumbnail generation error", error, { eventId, userId });
		return null;
	}
}

export async function uploadMedia(options: UploadMediaOptions): Promise<UploadResult> {
	const {
		uri,
		eventId,
		userId,
		capturedAt,
		width,
		height,
		fileSize,
		mediaType = "photo",
		duration,
		latitude,
		longitude,
		assetId,
		uploadId,
	} = options;

	const effectiveUploadId =
		uploadId ?? `upl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
	const overallStart = Date.now();
	addUploadBreadcrumb("uploadMedia.enter", {
		uploadId: effectiveUploadId,
		eventId,
		userId,
		mediaType,
		knownSize: fileSize,
		hasAssetId: Boolean(assetId),
	});

	const currentProfileId = await getCurrentProfileId();
	if (!currentProfileId) {
		addUploadBreadcrumb(
			"uploadMedia.no-session",
			{ uploadId: effectiveUploadId, eventId, userId },
			"warning"
		);
		logger.warn("Skipping upload without an active profile", undefined, { eventId, userId });
		return {
			success: false,
			error: "Your session expired. Re-open the event and try again.",
			failureReason: "permission",
		};
	}

	if (currentProfileId !== userId) {
		addUploadBreadcrumb(
			"uploadMedia.stale-profile",
			{ uploadId: effectiveUploadId, eventId, userId, currentProfileId },
			"warning"
		);
		logger.warn("Skipping upload for stale profile", undefined, {
			eventId,
			queuedUserId: userId,
			currentProfileId,
		});
		return {
			success: false,
			error: "Your session changed. Re-select the media and try again.",
			failureReason: "permission",
		};
	}

	let materialized: MaterializedSource | null = null;
	try {
		try {
			materialized = await materializeUploadSource({
				uri,
				assetId,
				uploadId: effectiveUploadId,
				mediaType,
				knownSize: fileSize,
			});
		} catch (sourceError) {
			if (sourceError instanceof UploadSourceUnavailableError) {
				addUploadBreadcrumb(
					"uploadMedia.materialize.unavailable",
					{
						uploadId: effectiveUploadId,
						reason: sourceError.reason,
						err: sourceError.message,
					},
					"warning"
				);
				logger.warn("Upload source unavailable", sourceError, {
					eventId,
					userId,
					uri,
					assetId,
					reason: sourceError.reason,
				});
				const userMessage =
					sourceError.reason === "icloud"
						? "This item is in iCloud and could not be downloaded. Open it in Photos first, then retry."
						: sourceError.reason === "disk"
							? sourceError.message
							: "We couldn't read this item. It may have been deleted from your library.";
				return {
					success: false,
					error: userMessage,
					failureReason: sourceError.reason === "disk" ? "storage" : "permission",
				};
			}
			throw sourceError;
		}

		const validCapturedAt = safeDate(capturedAt);
		const timestamp = Date.now();
		const uniqueSuffix = Math.random().toString(36).substring(2, 10);
		const extension = getPathExtension(materialized.path, mediaType);
		const fileName = `${eventId}/${userId}/${timestamp}_${uniqueSuffix}.${extension}`;
		const contentType = getContentType(extension, mediaType);
		const mediaSize = materialized.size;
		const tusFingerprint = `${effectiveUploadId}:${mediaSize}`;

		let uploadData: { path: string };
		try {
			uploadData = await uploadFileViaTus({
				bucket: "event-photos",
				storagePath: fileName,
				filePath: materialized.path,
				fileSize: mediaSize,
				contentType,
				mediaType,
				fileFingerprint: tusFingerprint,
			});
			addUploadBreadcrumb("uploadMedia.tus.ok", {
				uploadId: effectiveUploadId,
				storagePath: uploadData.path,
				sizeBytes: mediaSize,
			});
		} catch (uploadError) {
			const failureReason: UploadFailureReason = classifyUploadError(uploadError);
			addUploadBreadcrumb(
				"uploadMedia.tus.failed",
				{
					uploadId: effectiveUploadId,
					storagePath: fileName,
					sizeBytes: mediaSize,
					failureReason,
					err: uploadError instanceof Error ? uploadError.message : String(uploadError),
					httpStatus:
						uploadError && typeof uploadError === "object" && "httpStatus" in uploadError
							? (uploadError as { httpStatus?: number }).httpStatus
							: undefined,
				},
				"error"
			);
			logger.error("Storage upload error", uploadError, { eventId, userId });
			const baseMessage =
				uploadError instanceof Error ? uploadError.message : "Storage upload failed";
			let userMessage = baseMessage;
			if (failureReason === "timeout") {
				userMessage =
					"Upload took too long. Reconnect to a stable network and we'll retry automatically.";
			} else if (failureReason === "network") {
				userMessage = "Network hiccup during upload. We'll retry automatically.";
			}
			return {
				success: false,
				error: userMessage,
				failureReason,
			};
		}

		const thumbnailPath = await generateAndUploadThumbnail({
			sourcePath: materialized.path,
			eventId,
			userId,
			timestamp,
			uniqueSuffix,
			mediaType,
			uploadId: effectiveUploadId,
		});

		const insertData: MediaItemInsert = {
			event_id: eventId,
			uploaded_by_user_id: userId,
			captured_at: validCapturedAt.toISOString(),
			media_type: mediaType,
			width,
			height,
			duration_milliseconds: mediaType === "video" ? Math.round(duration || 0) : null,
			file_size_bytes: fileSize || mediaSize,
			storage_path: uploadData.path,
			thumbnail_path: thumbnailPath,
			visibility: "shared",
			latitude: latitude ?? null,
			longitude: longitude ?? null,
		};

		const { data: mediaItem, error: dbError } = await supabase
			.from("media_items")
			.insert(insertData)
			.select("*, uploader:users!uploaded_by_user_id(display_name)")
			.single();

		if (dbError) {
			addUploadBreadcrumb(
				"uploadMedia.db.failed",
				{
					uploadId: effectiveUploadId,
					storagePath: uploadData.path,
					dbCode: dbError.code,
					dbMessage: dbError.message,
				},
				"error"
			);
			logger.error("Database insert error", dbError, { eventId, userId });
			await supabase.storage.from("event-photos").remove([uploadData.path]);
			if (thumbnailPath) {
				await supabase.storage.from("thumbnails").remove([thumbnailPath]);
			}
			const isPolicyFailure =
				dbError.code === "42501" || dbError.message?.toLowerCase().includes("row-level security");
			return {
				success: false,
				error: isPolicyFailure
					? mediaType === "video"
						? "This video is too large or too long for this event's plan."
						: "This file is too large for this event's plan."
					: dbError.message,
				failureReason: "database",
			};
		}

		addUploadBreadcrumb("uploadMedia.success", {
			uploadId: effectiveUploadId,
			storagePath: uploadData.path,
			thumbnailPath,
			elapsedMs: Date.now() - overallStart,
		});
		return {
			success: true,
			path: uploadData.path,
			thumbnailPath,
			mediaItem: mediaItem as MediaItemWithUser,
		};
	} catch (error) {
		addUploadBreadcrumb(
			"uploadMedia.unhandled",
			{
				uploadId: effectiveUploadId,
				err: error instanceof Error ? error.message : String(error),
				elapsedMs: Date.now() - overallStart,
			},
			"error"
		);
		logger.error("Upload error", error, { eventId, userId });
		const failureReason: UploadFailureReason = classifyUploadError(error);
		return {
			success: false,
			error: `Failed to upload ${mediaType}`,
			failureReason,
		};
	} finally {
		if (materialized) {
			try {
				await materialized.cleanup();
			} catch (cleanupError) {
				logger.warn("Materialized source cleanup failed", cleanupError, {
					path: materialized.path,
				});
			}
		}
	}
}

function getBucketForPath(storagePath: string) {
	return storagePath.endsWith("_thumb.jpg") || storagePath.endsWith("_thumb.png")
		? "thumbnails"
		: "event-photos";
}

export interface StorageUrlTransformOptions {
	width?: number;
	height?: number;
	quality?: number;
	resize?: "cover" | "contain" | "fill";
	format?: "origin";
}

interface ResolveStorageUrlOptions {
	transform?: StorageUrlTransformOptions;
	bucket?: string;
}

export function isHeicPath(storagePath?: string | null): boolean {
	if (!storagePath) {
		return false;
	}

	return /\.(heic|heif)$/i.test(storagePath);
}

function supportsPhotoThumbnailTransform(storagePath?: string | null): boolean {
	if (!storagePath) {
		return false;
	}

	return !isHeicPath(storagePath);
}

function getSignedUrlCacheKey(storagePath: string, options?: ResolveStorageUrlOptions): string {
	return JSON.stringify([storagePath, options?.transform ?? null, options?.bucket ?? null]);
}

interface SignWaiter {
	resolve: (signedUrl: SignedUrl) => void;
	reject: (error: unknown) => void;
}

interface SignBatch {
	paths: Map<string, SignWaiter[]>;
	options?: ResolveStorageUrlOptions;
}

const signBatches = new Map<string, SignBatch>();
const transformSignQueue: (() => void)[] = [];
let activeTransformSigns = 0;

async function flushSignBatch(bucket: string): Promise<void> {
	const batch = signBatches.get(bucket);
	if (!batch) return;
	signBatches.delete(bucket);

	const settle = (path: string, signedUrl: SignedUrl | null, error?: unknown) => {
		for (const waiter of batch.paths.get(path) ?? []) {
			if (signedUrl) waiter.resolve(signedUrl);
			else waiter.reject(error ?? new Error("Signed URL was not returned"));
		}
	};
	const paths = [...batch.paths.keys()];

	if (paths.length === 1) {
		await signOne(paths[0], batch.options).then(
			(signedUrl) => settle(paths[0], signedUrl),
			(error) => settle(paths[0], null, error)
		);
		return;
	}

	try {
		const { data, error } = await supabase.storage
			.from(bucket)
			.createSignedUrls(paths, SIGNED_URL_TTL_SECONDS);
		if (error || !data) throw error || new Error("Signed URLs were not returned");
		const expiresAt = Date.now() + SIGNED_URL_TTL_SECONDS * 1000;
		const signed = new Map(data.map((entry) => [entry.path, entry]));
		for (const path of paths) {
			const entry = signed.get(path);
			if (entry?.signedUrl) settle(path, { url: entry.signedUrl, expiresAt });
			else settle(path, null, new Error(entry?.error || "Signed URL was not returned"));
		}
	} catch (error) {
		addUploadBreadcrumb(
			"signedUrl.batchFailed",
			{ bucket, count: paths.length, errMessage: (error as Error)?.message },
			"warning"
		);
		for (const path of paths) settle(path, null, error);
	}
}

function signInBatch(storagePath: string, options?: ResolveStorageUrlOptions): Promise<SignedUrl> {
	const bucket = options?.bucket ?? getBucketForPath(storagePath);
	return new Promise((resolve, reject) => {
		let batch = signBatches.get(bucket);
		if (!batch) {
			batch = { paths: new Map(), options };
			void Promise.resolve().then(() => flushSignBatch(bucket));
			signBatches.set(bucket, batch);
		}
		const waiters = batch.paths.get(storagePath) ?? [];
		waiters.push({ resolve, reject });
		batch.paths.set(storagePath, waiters);
		if (batch.paths.size >= SIGN_BATCH_MAX) void flushSignBatch(bucket);
	});
}

function signTransformed(
	storagePath: string,
	options: ResolveStorageUrlOptions
): Promise<SignedUrl> {
	return new Promise((resolve, reject) => {
		const run = () => {
			activeTransformSigns++;
			signOne(storagePath, options)
				.then(resolve, reject)
				.finally(() => {
					activeTransformSigns--;
					transformSignQueue.shift()?.();
				});
		};
		if (activeTransformSigns < TRANSFORM_SIGN_CONCURRENCY) run();
		else transformSignQueue.push(run);
	});
}

function createSignedUrl(
	storagePath: string,
	options?: ResolveStorageUrlOptions
): Promise<SignedUrl> {
	return options?.transform
		? signTransformed(storagePath, options)
		: signInBatch(storagePath, options);
}

async function signOne(
	storagePath: string,
	options?: ResolveStorageUrlOptions
): Promise<SignedUrl> {
	const bucket = options?.bucket ?? getBucketForPath(storagePath);
	const { data, error } = await supabase.storage
		.from(bucket)
		.createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS, options);

	if (error || !data?.signedUrl) {
		addUploadBreadcrumb(
			"signedUrl.failed",
			{
				bucket,
				storagePath,
				transformed: Boolean(options?.transform),
				errCode:
					error &&
					typeof error === "object" &&
					"code" in (error as unknown as Record<string, unknown>)
						? (error as unknown as { code?: string }).code
						: undefined,
				errName: error?.name,
				errMessage: error?.message,
			},
			"warning"
		);
		throw error || new Error("Signed URL was not returned");
	}

	return {
		url: data.signedUrl,
		expiresAt: Date.now() + SIGNED_URL_TTL_SECONDS * 1000,
	};
}

function resolveSignedUrl(
	storagePath: string,
	options?: ResolveStorageUrlOptions
): Promise<SignedUrl> {
	const cacheKey = getSignedUrlCacheKey(storagePath, options);
	const cached = signedUrlCache.get(cacheKey);
	if (cached && cached.expiresAt - Date.now() > SIGNED_URL_REFRESH_BUFFER_MS) {
		return Promise.resolve(cached);
	}

	const pending = signedUrlRequests.get(cacheKey);
	if (pending) {
		return pending;
	}

	const request = createSignedUrl(storagePath, options)
		.then((signedUrl) => {
			signedUrlCache.set(cacheKey, signedUrl);
			return signedUrl;
		})
		.finally(() => {
			signedUrlRequests.delete(cacheKey);
		});
	signedUrlRequests.set(cacheKey, request);
	return request;
}

export async function resolveStorageUrl(
	storagePath: string,
	options?: ResolveStorageUrlOptions
): Promise<string> {
	if (storagePath.startsWith("http")) {
		return storagePath;
	}

	return (await resolveSignedUrl(storagePath, options)).url;
}

export function reportStorageUrlFailure(url: string): void {
	for (const [cacheKey, cached] of signedUrlCache) {
		if (cached.url === url) {
			signedUrlCache.delete(cacheKey);
		}
	}
	for (const listener of [...signedUrlFailureListeners]) {
		listener(url);
	}
}

export function useStorageUrl(
	storagePath?: string | null,
	options?: ResolveStorageUrlOptions
): string | null {
	const signedPath = storagePath && !storagePath.startsWith("http") ? storagePath : null;
	const cacheKey = signedPath ? getSignedUrlCacheKey(signedPath, options) : null;
	const [resolved, setResolved] = useState<{ cacheKey: string; url: string } | null>(null);
	const optionsRef = useRef(options);
	optionsRef.current = options;

	useEffect(() => {
		if (!signedPath || !cacheKey) {
			return;
		}

		let isCancelled = false;
		let hasRecovered = false;
		let currentUrl: string | null = null;
		let refreshTimer: ReturnType<typeof setTimeout> | undefined;
		let failedAttempts = 0;

		const sign = () => {
			resolveSignedUrl(signedPath, optionsRef.current)
				.then(({ url, expiresAt }) => {
					if (isCancelled) {
						return;
					}
					currentUrl = url;
					failedAttempts = 0;
					setResolved({ cacheKey, url });
					refreshTimer = setTimeout(
						sign,
						Math.max(expiresAt - Date.now() - SIGNED_URL_REFRESH_BUFFER_MS, 0)
					);
				})
				.catch((error) => {
					if (isCancelled) {
						return;
					}
					const retryDelay = SIGN_RETRY_DELAYS_MS[failedAttempts++];
					if (retryDelay !== undefined) {
						refreshTimer = setTimeout(sign, retryDelay);
						return;
					}
					logger.error("Failed to resolve storage URL", error, {
						storagePath: signedPath,
						transform: optionsRef.current?.transform ?? null,
					});
				});
		};

		const handleFailure = (failedUrl: string) => {
			if (hasRecovered || failedUrl !== currentUrl) {
				return;
			}
			hasRecovered = true;
			clearTimeout(refreshTimer);
			sign();
		};

		signedUrlFailureListeners.add(handleFailure);
		sign();

		return () => {
			isCancelled = true;
			clearTimeout(refreshTimer);
			signedUrlFailureListeners.delete(handleFailure);
		};
	}, [signedPath, cacheKey]);

	if (!signedPath) {
		return storagePath ?? null;
	}

	return resolved?.cacheKey === cacheKey ? resolved.url : null;
}

const PHOTO_THUMBNAIL_OPTIONS: ResolveStorageUrlOptions = { transform: PHOTO_THUMBNAIL_TRANSFORM };

export function usePhotoThumbnailUrl(storagePath?: string | null): string | null {
	return useStorageUrl(
		storagePath,
		supportsPhotoThumbnailTransform(storagePath) ? PHOTO_THUMBNAIL_OPTIONS : undefined
	);
}

interface HlsSegment {
	offset: number;
	length: number;
	duration: number;
}

export interface VideoPlaybackSource {
	storage_path: string;
	isPending?: boolean;
	localUri?: string;
}

export function useVideoPlaybackUri(media: VideoPlaybackSource | null | undefined): string | null {
	const storagePath = media?.storage_path ?? null;
	const isPending = media?.isPending ?? false;
	const pendingLocalUri = isPending ? (media?.localUri ?? null) : null;

	const [uri, setUri] = useState<string | null>(pendingLocalUri);

	useEffect(() => {
		let cancelled = false;

		if (pendingLocalUri) {
			setUri(pendingLocalUri);
			return () => {
				cancelled = true;
			};
		}
		if (!storagePath) {
			setUri(null);
			return () => {
				cancelled = true;
			};
		}

		(async () => {
			try {
				const mp4SignedUrl = await resolveStorageUrl(storagePath);
				if (cancelled) return;
				setUri(mp4SignedUrl);
			} catch (error) {
				logger.warn("Video playback URI resolution failed", error, { storagePath });
				if (!cancelled) {
					setUri(null);
				}
			}
		})();

		return () => {
			cancelled = true;
		};
	}, [storagePath, pendingLocalUri]);

	return uri;
}

export function getDownloadFileName(
	mediaId: string,
	storagePath: string,
	mediaType: MediaType
): string {
	return `recapd_${mediaId}.${getPathExtension(storagePath, mediaType)}`;
}

export async function downloadPhoto(storagePath: string, fileName: string): Promise<string> {
	const localUri = `${cacheDirectory}${fileName}`;
	let downloadResult: Awaited<ReturnType<typeof downloadAsync>>;
	try {
		const url = await resolveStorageUrl(storagePath);
		downloadResult = await downloadAsync(url, localUri);
	} catch (error) {
		await deleteCachedDownload(localUri);
		const reason = classifyDownloadError(error);
		if (reason !== "out_of_space") {
			logger.error("Download error", error, { storagePath });
		}
		throw new DownloadError(reason, error);
	}

	if (downloadResult.status === 200) {
		return downloadResult.uri;
	}

	const responseBody =
		downloadResult.status >= 400
			? await readAsStringAsync(localUri)
					.then((body) => body.slice(0, 200))
					.catch(() => null)
			: null;
	await deleteCachedDownload(localUri);
	logger.error("Download error", new Error(`status ${downloadResult.status}`), {
		storagePath,
		responseBody,
	});
	throw new DownloadError("server");
}

export async function deleteCachedDownload(uri: string): Promise<void> {
	if (!uri) return;
	try {
		await deleteAsync(uri, { idempotent: true });
	} catch (error) {
		logger.warn("Cached download cleanup failed", error, { uri });
	}
}

async function readDownloadedIds(): Promise<string[]> {
	const data = await AsyncStorage.getItem(DOWNLOADED_PHOTOS_KEY);
	if (!data) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(data);
	} catch (error) {
		logger.warn("Save history is malformed, treating it as empty", error);
		return [];
	}
	if (!Array.isArray(parsed)) {
		logger.warn("Save history has an unexpected shape, treating it as empty");
		return [];
	}
	return parsed.filter((id): id is string => typeof id === "string");
}

export async function isPhotoDownloaded(mediaItemId: string): Promise<boolean> {
	const downloadedIds = await readDownloadedIds();
	return downloadedIds.includes(mediaItemId);
}

let downloadedIdsWrite: Promise<void> = Promise.resolve();

export function markPhotoDownloaded(mediaItemId: string): Promise<void> {
	downloadedIdsWrite = downloadedIdsWrite.then(async () => {
		try {
			const downloadedIds = await readDownloadedIds();
			if (!downloadedIds.includes(mediaItemId)) {
				downloadedIds.push(mediaItemId);
				await AsyncStorage.setItem(DOWNLOADED_PHOTOS_KEY, JSON.stringify(downloadedIds));
			}
		} catch (error) {
			logger.warn("Save history update failed", error, { mediaItemId });
		}
	});
	return downloadedIdsWrite;
}

export function clearDownloadedPhotos(): Promise<void> {
	downloadedIdsWrite = downloadedIdsWrite.then(async () => {
		try {
			await AsyncStorage.removeItem(DOWNLOADED_PHOTOS_KEY);
		} catch (error) {
			logger.warn("Save history reset failed", error);
		}
	});
	return downloadedIdsWrite;
}

export async function getDownloadedPhotoIds(): Promise<Set<string>> {
	return new Set(await readDownloadedIds());
}
