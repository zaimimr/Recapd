jest.mock("@/lib/supabase", () => ({
	supabase: {
		storage: { from: jest.fn() },
		from: jest.fn(),
		auth: { getSession: jest.fn() },
	},
}));
jest.mock("expo-file-system/legacy", () => ({
	downloadAsync: jest.fn(),
	uploadAsync: jest.fn(),
	cacheDirectory: "file:///cache/",
	documentDirectory: "file:///documents/",
	FileSystemUploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
	getInfoAsync: jest.fn(),
	getFreeDiskStorageAsync: jest.fn(),
	copyAsync: jest.fn(),
	deleteAsync: jest.fn(),
	makeDirectoryAsync: jest.fn(),
	readAsStringAsync: jest.fn().mockResolvedValue(""),
	readDirectoryAsync: jest.fn(),
}));
jest.mock("expo-media-library", () => ({
	getAssetInfoAsync: jest.fn(),
}));
jest.mock("expo-video-thumbnails", () => ({
	getThumbnailAsync: jest.fn(),
}));
jest.mock("@/lib/dateUtils", () => ({
	safeDate: jest.fn((v: any) => (v instanceof Date ? v : new Date(v || Date.now()))),
}));
jest.mock("@react-native-async-storage/async-storage", () => ({
	__esModule: true,
	default: {
		getItem: jest.fn(),
		setItem: jest.fn(),
		removeItem: jest.fn(),
	},
}));
jest.mock("@/lib/uploadSource", () => ({
	__esModule: true,
	UploadSourceUnavailableError: class UploadSourceUnavailableError extends Error {
		readonly reason: "missing" | "icloud" | "permission" | "disk";
		constructor(reason: any, message: string) {
			super(message);
			this.name = "UploadSourceUnavailableError";
			this.reason = reason;
		}
	},
	materializeUploadSource: jest.fn(),
	cleanupOrphanedUploadSources: jest.fn(),
}));
jest.mock("@/lib/tusUpload", () => ({
	__esModule: true,
	uploadMediaResumable: jest.fn(),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { deleteAsync, downloadAsync, getInfoAsync } from "expo-file-system/legacy";
import * as VideoThumbnails from "expo-video-thumbnails";
import {
	clearDownloadedPhotos,
	createVideoThumbnailUri,
	deleteCachedDownload,
	downloadPhoto,
	getDownloadedPhotoIds,
	getDownloadFileName,
	isPhotoDownloaded,
	markPhotoDownloaded,
	reportStorageUrlFailure,
	resolveStorageUrl,
	uploadMedia,
	usePhotoThumbnailUrl,
	useStorageUrl,
	useVideoPlaybackUri,
} from "@/lib/storage";
import { supabase } from "@/lib/supabase";
import { uploadMediaResumable } from "@/lib/tusUpload";
import { materializeUploadSource, UploadSourceUnavailableError } from "@/lib/uploadSource";

const mockedSupabase = supabase as any;
const mockedDownloadAsync = downloadAsync as jest.MockedFunction<typeof downloadAsync>;
const mockedGetInfoAsync = getInfoAsync as jest.MockedFunction<typeof getInfoAsync>;
const mockedDeleteAsync = deleteAsync as jest.MockedFunction<typeof deleteAsync>;
const mockedGetThumbnailAsync = VideoThumbnails.getThumbnailAsync as jest.MockedFunction<
	typeof VideoThumbnails.getThumbnailAsync
>;
const mockedMaterialize = materializeUploadSource as jest.MockedFunction<
	typeof materializeUploadSource
>;
const mockedUploadMediaResumable = uploadMediaResumable as jest.MockedFunction<
	typeof uploadMediaResumable
>;
const mockedAsyncStorage = AsyncStorage as jest.Mocked<typeof AsyncStorage>;

function mockBlobResponse(size: number = 8) {
	return {
		ok: true,
		blob: jest.fn().mockResolvedValue({ size } as Blob),
	};
}

function mockNativeUploadResponse(body: Record<string, unknown> = { Key: "uploaded/path" }) {
	return {
		status: 200,
		headers: {},
		mimeType: "application/json",
		body: JSON.stringify(body),
	};
}

function setupStorageMock(
	overrides: { uploadError?: any; uploadPath?: string; removeError?: any } = {}
) {
	const mockRemove = jest.fn().mockResolvedValue({ error: overrides.removeError || null });
	const mockUpload = jest
		.fn()
		.mockResolvedValue(
			overrides.uploadError
				? { data: null, error: overrides.uploadError }
				: { data: { path: overrides.uploadPath || "uploaded/path" }, error: null }
		);
	const mockGetPublicUrl = jest.fn().mockReturnValue({
		data: { publicUrl: "https://cdn.example.com/photo.jpg" },
	});
	const mockCreateSignedUrl = jest.fn().mockResolvedValue({
		data: { signedUrl: "https://cdn.example.com/signed/photo.jpg" },
		error: null,
	});

	mockedSupabase.storage.from.mockReturnValue({
		upload: mockUpload,
		getPublicUrl: mockGetPublicUrl,
		createSignedUrl: mockCreateSignedUrl,
		remove: mockRemove,
	});

	return { mockUpload, mockGetPublicUrl, mockCreateSignedUrl, mockRemove };
}

function setupDbMock(overrides: { insertError?: any } = {}) {
	const mockSingle = jest
		.fn()
		.mockResolvedValue(
			overrides.insertError
				? { data: null, error: overrides.insertError }
				: { data: { id: "media-item-1" }, error: null }
		);
	const mockSelect = jest.fn().mockReturnValue({ single: mockSingle });
	const mockInsert = jest.fn().mockReturnValue({ select: mockSelect });
	const mockMaybeSingle = jest.fn().mockResolvedValue({ data: { id: "user1" }, error: null });
	const mockEq = jest.fn().mockReturnValue({ maybeSingle: mockMaybeSingle });
	const mockUserSelect = jest.fn().mockReturnValue({ eq: mockEq });

	mockedSupabase.from.mockImplementation((table: string) => {
		if (table === "users") {
			return { select: mockUserSelect };
		}

		return { insert: mockInsert };
	});

	return { mockInsert, mockSelect, mockSingle, mockUserSelect, mockEq, mockMaybeSingle };
}

const baseUploadOptions = {
	uri: "file:///photos/photo.jpg",
	eventId: "event1",
	userId: "user1",
	capturedAt: new Date("2025-01-01"),
	width: 1920,
	height: 1080,
};

describe("storage", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		jest.useRealTimers();
		mockedGetInfoAsync.mockResolvedValue({
			exists: true,
			isDirectory: false,
			uri: "file:///photos/photo.jpg",
			size: 8,
			modificationTime: Date.now(),
		} as any);
		mockedMaterialize.mockResolvedValue({
			path: "file:///documents/upload-sources/upl_default.jpg",
			size: 8,
			cleanup: jest.fn().mockResolvedValue(undefined),
		});
		mockedUploadMediaResumable.mockResolvedValue({ path: "stored/path" });
		mockedDeleteAsync.mockResolvedValue(undefined as any);
		mockedSupabase.auth.getSession.mockResolvedValue({
			data: { session: { access_token: "user-token", user: { id: "auth-user-1" } } },
		});
	});

	describe("uploadMedia", () => {
		beforeEach(() => {
			setupDbMock();
		});

		it("materializes source then uploads photo via TUS", async () => {
			const cleanup = jest.fn().mockResolvedValue(undefined);
			mockedMaterialize.mockResolvedValue({
				path: "file:///documents/upload-sources/upl_42.jpg",
				size: 12345,
				cleanup,
			});

			const result = await uploadMedia({
				...baseUploadOptions,
				mediaType: "photo",
				uploadId: "upl_42",
			});

			expect(result.success).toBe(true);
			expect(mockedMaterialize).toHaveBeenCalledWith(
				expect.objectContaining({
					uri: "file:///photos/photo.jpg",
					uploadId: "upl_42",
					mediaType: "photo",
				})
			);
			expect(mockedUploadMediaResumable).toHaveBeenCalledWith(
				expect.objectContaining({
					fileUri: "file:///documents/upload-sources/upl_42.jpg",
					fileSize: 12345,
					bucket: "event-photos",
					contentType: "image/jpeg",
				})
			);
			expect(cleanup).toHaveBeenCalled();
		});

		it("uploads video and generates TUS thumbnail upload", async () => {
			mockedMaterialize.mockResolvedValue({
				path: "file:///documents/upload-sources/upl_v.mp4",
				size: 100_000,
				cleanup: jest.fn().mockResolvedValue(undefined),
			});
			mockedGetThumbnailAsync.mockResolvedValue({
				uri: "file:///thumb.jpg",
				width: 320,
				height: 240,
			});
			mockedGetInfoAsync.mockImplementation(
				async (uri: any) =>
					({
						exists: true,
						isDirectory: false,
						uri,
						size: 4096,
						modificationTime: Date.now(),
					}) as any
			);

			const result = await uploadMedia({
				...baseUploadOptions,
				uri: "file:///photos/clip.mp4",
				mediaType: "video",
				duration: 5000,
				uploadId: "upl_v",
			});

			expect(result.success).toBe(true);
			expect(mockedUploadMediaResumable).toHaveBeenCalledTimes(2);
			const mediaCall = mockedUploadMediaResumable.mock.calls[0][0];
			const thumbCall = mockedUploadMediaResumable.mock.calls[1][0];
			expect(mediaCall.bucket).toBe("event-photos");
			expect(mediaCall.contentType).toBe("video/mp4");
			expect(thumbCall.bucket).toBe("thumbnails");
			expect(thumbCall.contentType).toBe("image/jpeg");
			expect(thumbCall.fileFingerprint).toContain(":thumb:");
		});

		it("classifies UploadSourceUnavailableError(icloud) as permission failure", async () => {
			mockedMaterialize.mockRejectedValue(
				new UploadSourceUnavailableError("icloud", "asset not downloaded")
			);

			const result = await uploadMedia({ ...baseUploadOptions, mediaType: "photo" });

			expect(result.success).toBe(false);
			expect(result.failureReason).toBe("permission");
			expect(mockedUploadMediaResumable).not.toHaveBeenCalled();
		});

		it("classifies UploadSourceUnavailableError(disk) as storage failure", async () => {
			mockedMaterialize.mockRejectedValue(
				new UploadSourceUnavailableError("disk", "not enough space")
			);

			const result = await uploadMedia({ ...baseUploadOptions, mediaType: "photo" });

			expect(result.success).toBe(false);
			expect(result.failureReason).toBe("storage");
		});

		it("classifies HTTP 503 from TUS as network failure", async () => {
			const err = new Error("TUS patch failed (503)") as Error & { httpStatus?: number };
			err.httpStatus = 503;
			mockedUploadMediaResumable.mockRejectedValueOnce(err);

			const result = await uploadMedia({ ...baseUploadOptions, mediaType: "photo" });

			expect(result.success).toBe(false);
			expect(result.failureReason).toBe("network");
		});

		it("classifies timeout from TUS as timeout failure", async () => {
			mockedUploadMediaResumable.mockRejectedValueOnce(new Error("timeout"));

			const result = await uploadMedia({ ...baseUploadOptions, mediaType: "photo" });

			expect(result.success).toBe(false);
			expect(result.failureReason).toBe("timeout");
		});

		it("returns permission failure when session is missing", async () => {
			mockedSupabase.auth.getSession.mockResolvedValueOnce({ data: { session: null } });

			const result = await uploadMedia({ ...baseUploadOptions, mediaType: "photo" });

			expect(result.success).toBe(false);
			expect(result.failureReason).toBe("permission");
			expect(mockedMaterialize).not.toHaveBeenCalled();
		});

		it("cleans up storage when DB insert fails", async () => {
			const { mockRemove } = setupStorageMock();
			setupDbMock({ insertError: { code: "23505", message: "duplicate" } });

			const result = await uploadMedia({ ...baseUploadOptions, mediaType: "photo" });

			expect(result.success).toBe(false);
			expect(result.failureReason).toBe("database");
			expect(mockRemove).toHaveBeenCalled();
		});

		it("runs materialized cleanup even when upload throws", async () => {
			const cleanup = jest.fn().mockResolvedValue(undefined);
			mockedMaterialize.mockResolvedValue({
				path: "file:///documents/upload-sources/upl_x.jpg",
				size: 8,
				cleanup,
			});
			mockedUploadMediaResumable.mockRejectedValueOnce(new Error("boom"));

			await uploadMedia({ ...baseUploadOptions, mediaType: "photo" });

			expect(cleanup).toHaveBeenCalled();
		});
	});

	describe("resolveStorageUrl", () => {
		it("returns a signed URL for event photos", async () => {
			const { mockCreateSignedUrl, mockGetPublicUrl } = setupStorageMock();

			const url = await resolveStorageUrl("photos/test.jpg");

			expect(url).toBe("https://cdn.example.com/signed/photo.jpg");
			expect(mockedSupabase.storage.from).toHaveBeenCalledWith("event-photos");
			expect(mockCreateSignedUrl).toHaveBeenCalledWith("photos/test.jpg", 60 * 60, undefined);
			expect(mockGetPublicUrl).not.toHaveBeenCalled();
		});

		it("returns a signed URL for thumbnails", async () => {
			const { mockCreateSignedUrl } = setupStorageMock();

			const url = await resolveStorageUrl("photos/test_thumb.jpg");

			expect(url).toBe("https://cdn.example.com/signed/photo.jpg");
			expect(mockedSupabase.storage.from).toHaveBeenCalledWith("thumbnails");
			expect(mockCreateSignedUrl).toHaveBeenCalledWith("photos/test_thumb.jpg", 60 * 60, undefined);
		});

		it("passes transform options through to signed URLs", async () => {
			const { mockCreateSignedUrl } = setupStorageMock();

			const url = await resolveStorageUrl("photos/test.jpg", {
				transform: {
					width: 720,
					height: 720,
					quality: 60,
					resize: "cover",
				},
			});

			expect(url).toBe("https://cdn.example.com/signed/photo.jpg");
			expect(mockCreateSignedUrl).toHaveBeenCalledWith("photos/test.jpg", 60 * 60, {
				transform: {
					width: 720,
					height: 720,
					quality: 60,
					resize: "cover",
				},
			});
		});

		it("skips transform options for HEIC thumbnails", async () => {
			setupStorageMock();
			const { result } = renderHook(() => usePhotoThumbnailUrl("photos/test.HEIC"));

			await waitFor(() => {
				expect(result.current).toBe("https://cdn.example.com/signed/photo.jpg");
			});

			const mockCreateSignedUrl = mockedSupabase.storage.from.mock.results[0].value.createSignedUrl;
			expect(mockCreateSignedUrl).toHaveBeenCalledWith("photos/test.HEIC", 60 * 60, undefined);
		});

		it("returns http URLs unchanged", async () => {
			setupStorageMock();

			const url = await resolveStorageUrl("https://cdn.example.com/existing.jpg");

			expect(url).toBe("https://cdn.example.com/existing.jpg");
			expect(mockedSupabase.storage.from).not.toHaveBeenCalled();
		});

		it("throws when signed URL creation fails instead of falling back to a public URL", async () => {
			const failingPath = "photos/failing-test.jpg";
			const mockGetPublicUrl = jest.fn().mockReturnValue({
				data: { publicUrl: "https://cdn.example.com/public-photo.jpg" },
			});
			const mockCreateSignedUrl = jest.fn().mockResolvedValue({
				data: null,
				error: { message: "Object not found" },
			});
			mockedSupabase.storage.from.mockReturnValue({
				createSignedUrl: mockCreateSignedUrl,
				getPublicUrl: mockGetPublicUrl,
			});

			await expect(resolveStorageUrl(failingPath)).rejects.toEqual({
				message: "Object not found",
			});
			expect(mockCreateSignedUrl).toHaveBeenCalledWith(failingPath, 60 * 60, undefined);
			expect(mockGetPublicUrl).not.toHaveBeenCalled();
		});
	});

	describe("useStorageUrl", () => {
		function mockSigning() {
			let count = 0;
			const mockCreateSignedUrl = jest.fn().mockImplementation(async (path: string) => {
				count += 1;
				return { data: { signedUrl: `https://cdn.example.com/${path}?v=${count}` }, error: null };
			});
			mockedSupabase.storage.from.mockReturnValue({ createSignedUrl: mockCreateSignedUrl });
			return mockCreateSignedUrl;
		}

		afterEach(() => {
			jest.useRealTimers();
		});

		it("shares one in-flight signing request for the same path", async () => {
			const mockCreateSignedUrl = mockSigning();

			const urls = await Promise.all([
				resolveStorageUrl("hook/shared.jpg"),
				resolveStorageUrl("hook/shared.jpg"),
			]);

			expect(urls[0]).toBe(urls[1]);
			expect(mockCreateSignedUrl).toHaveBeenCalledTimes(1);
		});

		it("never returns the previous path's URL after the path changes", async () => {
			const mockCreateSignedUrl = mockSigning();
			const { result, rerender } = renderHook(({ path }: { path: string }) => useStorageUrl(path), {
				initialProps: { path: "hook/first.jpg" },
			});
			await waitFor(() => {
				expect(result.current).toBe("https://cdn.example.com/hook/first.jpg?v=1");
			});

			let finishSigning: (value: unknown) => void = () => {};
			mockCreateSignedUrl.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						finishSigning = resolve;
					})
			);
			rerender({ path: "hook/second.jpg" });

			expect(result.current).toBeNull();
			await act(async () => {});

			await act(async () => {
				finishSigning({
					data: { signedUrl: "https://cdn.example.com/hook/second.jpg" },
					error: null,
				});
			});
			expect(result.current).toBe("https://cdn.example.com/hook/second.jpg");
		});

		it("signs every photo mounted together in one request", async () => {
			const mockCreateSignedUrl = jest.fn();
			const mockCreateSignedUrls = jest.fn().mockImplementation(async (paths: string[]) => ({
				data: paths.map((path) => ({
					path,
					signedUrl: path === "batch/broken.jpg" ? null : `https://cdn.example.com/${path}`,
					error: path === "batch/broken.jpg" ? "Object not found" : null,
				})),
				error: null,
			}));
			mockedSupabase.storage.from.mockReturnValue({
				createSignedUrl: mockCreateSignedUrl,
				createSignedUrls: mockCreateSignedUrls,
			});

			const results = await Promise.allSettled(
				["batch/a.jpg", "batch/b.jpg", "batch/a.jpg", "batch/broken.jpg"].map((path) =>
					resolveStorageUrl(path)
				)
			);

			expect(mockCreateSignedUrls).toHaveBeenCalledTimes(1);
			expect(mockCreateSignedUrls.mock.calls[0][0]).toEqual([
				"batch/a.jpg",
				"batch/b.jpg",
				"batch/broken.jpg",
			]);
			expect(mockCreateSignedUrl).not.toHaveBeenCalled();
			expect(results.map((result) => result.status)).toEqual([
				"fulfilled",
				"fulfilled",
				"fulfilled",
				"rejected",
			]);
			expect((results[1] as PromiseFulfilledResult<string>).value).toBe(
				"https://cdn.example.com/batch/b.jpg"
			);
		});

		it("fails every waiting photo when the batch request fails", async () => {
			const mockCreateSignedUrls = jest
				.fn()
				.mockResolvedValue({ data: null, error: new Error("Too many connections") });
			mockedSupabase.storage.from.mockReturnValue({
				createSignedUrl: jest.fn(),
				createSignedUrls: mockCreateSignedUrls,
			});

			const results = await Promise.allSettled(
				["batchfail/a.jpg", "batchfail/b.jpg"].map((path) => resolveStorageUrl(path))
			);

			expect(mockCreateSignedUrls).toHaveBeenCalledTimes(1);
			expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
		});

		it("does not sign again when a transformed photo re-renders", async () => {
			const mockCreateSignedUrl = mockSigning();
			const { result, rerender } = renderHook(() => usePhotoThumbnailUrl("hook/stable.jpg"));
			rerender({});
			rerender({});

			await waitFor(() => {
				expect(result.current).toBe("https://cdn.example.com/hook/stable.jpg?v=1");
			});
			expect(mockCreateSignedUrl).toHaveBeenCalledTimes(1);
		});

		it("re-signs a mounted URL before it expires", async () => {
			jest.useFakeTimers();
			const mockCreateSignedUrl = mockSigning();
			const { result } = renderHook(() => useStorageUrl("hook/expiring.jpg"));
			await act(async () => {
				await jest.advanceTimersByTimeAsync(0);
			});
			expect(result.current).toBe("https://cdn.example.com/hook/expiring.jpg?v=1");

			await act(async () => {
				await jest.advanceTimersByTimeAsync(58 * 60 * 1000);
			});
			expect(mockCreateSignedUrl).toHaveBeenCalledTimes(1);

			await act(async () => {
				await jest.advanceTimersByTimeAsync(60 * 1000);
			});
			expect(mockCreateSignedUrl).toHaveBeenCalledTimes(2);
			expect(result.current).toBe("https://cdn.example.com/hook/expiring.jpg?v=2");
		});

		it("tries again after a failed signing request instead of leaving the photo blank", async () => {
			jest.useFakeTimers();
			const mockCreateSignedUrl = mockSigning();
			mockCreateSignedUrl.mockRejectedValueOnce(new Error("Network request failed"));
			const { result } = renderHook(() => useStorageUrl("hook/flaky.jpg"));
			await act(async () => {
				await jest.advanceTimersByTimeAsync(0);
			});
			expect(result.current).toBeNull();

			await act(async () => {
				await jest.advanceTimersByTimeAsync(2000);
			});
			expect(mockCreateSignedUrl).toHaveBeenCalledTimes(2);
			expect(result.current).toBe("https://cdn.example.com/hook/flaky.jpg?v=1");
		});

		it("re-signs once when the image fails to load and never loops", async () => {
			const mockCreateSignedUrl = mockSigning();
			const { result } = renderHook(() => useStorageUrl("hook/broken.jpg"));
			await waitFor(() => {
				expect(result.current).toBe("https://cdn.example.com/hook/broken.jpg?v=1");
			});

			act(() => {
				reportStorageUrlFailure("https://cdn.example.com/hook/broken.jpg?v=1");
			});
			await waitFor(() => {
				expect(result.current).toBe("https://cdn.example.com/hook/broken.jpg?v=2");
			});

			act(() => {
				reportStorageUrlFailure("https://cdn.example.com/hook/broken.jpg?v=2");
			});
			await act(async () => {
				await Promise.resolve();
			});
			expect(mockCreateSignedUrl).toHaveBeenCalledTimes(2);
			expect(result.current).toBe("https://cdn.example.com/hook/broken.jpg?v=2");
		});
	});

	describe("downloadPhoto", () => {
		beforeEach(() => {
			const mockCreateSignedUrl = jest.fn().mockResolvedValue({
				data: { signedUrl: "https://cdn.example.com/photo.jpg" },
				error: null,
			});
			mockedSupabase.storage.from.mockReturnValue({ createSignedUrl: mockCreateSignedUrl });
		});

		it("returns downloaded URI on success", async () => {
			mockedDownloadAsync.mockResolvedValue({
				status: 200,
				uri: "/cache/photo.jpg",
				headers: {},
				mimeType: "image/jpeg",
				md5: undefined,
			});

			const result = await downloadPhoto("some/path.jpg", "photo.jpg");

			expect(result).toBe("/cache/photo.jpg");
			expect(mockedDownloadAsync).toHaveBeenCalledWith(
				"https://cdn.example.com/photo.jpg",
				"file:///cache/photo.jpg"
			);
		});

		it("throws DownloadError(server) on non-200 status", async () => {
			mockedDownloadAsync.mockResolvedValue({
				status: 404,
				uri: "/cache/photo.jpg",
				headers: {},
				mimeType: null,
				md5: undefined,
			});

			await expect(downloadPhoto("some/path.jpg", "photo.jpg")).rejects.toMatchObject({
				name: "DownloadError",
				reason: "server",
			});
		});

		it("throws DownloadError(network) when downloadAsync throws a network error", async () => {
			mockedDownloadAsync.mockRejectedValue(new Error("Network request failed"));

			await expect(downloadPhoto("some/path.jpg", "photo.jpg")).rejects.toMatchObject({
				name: "DownloadError",
				reason: "network",
			});
		});

		it("throws DownloadError(out_of_space) when the disk is full", async () => {
			mockedDownloadAsync.mockRejectedValue(
				new Error('NSCocoaErrorDomain Code=640 "there isn\'t enough space"')
			);

			await expect(downloadPhoto("some/path.jpg", "photo.jpg")).rejects.toMatchObject({
				name: "DownloadError",
				reason: "out_of_space",
			});
		});

		describe("staging cleanup", () => {
			beforeEach(() => {
				mockedDeleteAsync.mockResolvedValue(undefined as any);
			});

			it("removes the staged file after a non-200 response", async () => {
				mockedDownloadAsync.mockResolvedValue({
					status: 404,
					uri: "file:///cache/photo.jpg",
					headers: {},
					mimeType: null,
					md5: undefined,
				});

				await expect(downloadPhoto("some/path.jpg", "photo.jpg")).rejects.toMatchObject({
					reason: "server",
				});
				expect(mockedDeleteAsync).toHaveBeenCalledWith("file:///cache/photo.jpg", {
					idempotent: true,
				});
			});

			it("removes the partial file and keeps the reason when the transfer fails", async () => {
				mockedDownloadAsync.mockRejectedValue(new Error("ENOSPC: no space left on device"));
				mockedDeleteAsync.mockRejectedValue(new Error("cleanup failed"));

				await expect(downloadPhoto("some/path.jpg", "photo.jpg")).rejects.toMatchObject({
					reason: "out_of_space",
				});
				expect(mockedDeleteAsync).toHaveBeenCalledWith("file:///cache/photo.jpg", {
					idempotent: true,
				});
			});

			it("keeps the staged file after a successful download", async () => {
				mockedDownloadAsync.mockResolvedValue({
					status: 200,
					uri: "file:///cache/photo.jpg",
					headers: {},
					mimeType: null,
					md5: undefined,
				});

				await downloadPhoto("some/path.jpg", "photo.jpg");

				expect(mockedDeleteAsync).not.toHaveBeenCalled();
			});
		});
	});

	describe("getDownloadFileName", () => {
		it.each([
			["e/u/1_a.png", "photo", "recapd_m1.png"],
			["e/u/1_a.HEIC", "photo", "recapd_m1.heic"],
			["e/u/1_a.jpg", "photo", "recapd_m1.jpg"],
			["e/u/1_a.mov", "video", "recapd_m1.mov"],
			["e/u/1_a.mp4", "video", "recapd_m1.mp4"],
		] as const)("stages %s with its original extension", (storagePath, mediaType, expected) => {
			expect(getDownloadFileName("m1", storagePath, mediaType)).toBe(expected);
		});

		it("falls back to the media type default when the path has no extension", () => {
			expect(getDownloadFileName("m1", "e/u/noext", "photo")).toBe("recapd_m1.jpg");
			expect(getDownloadFileName("m1", "e/u/noext", "video")).toBe("recapd_m1.mp4");
		});
	});

	describe("deleteCachedDownload", () => {
		it("deletes the cached file idempotently", async () => {
			mockedDeleteAsync.mockResolvedValue(undefined as any);

			await deleteCachedDownload("file:///cache/recapd_1.jpg");

			expect(mockedDeleteAsync).toHaveBeenCalledWith("file:///cache/recapd_1.jpg", {
				idempotent: true,
			});
		});

		it("ignores empty uris and swallows delete errors", async () => {
			mockedDeleteAsync.mockReset();
			await deleteCachedDownload("");
			expect(mockedDeleteAsync).not.toHaveBeenCalled();

			mockedDeleteAsync.mockRejectedValue(new Error("gone"));
			await expect(deleteCachedDownload("file:///cache/x.jpg")).resolves.toBeUndefined();
		});
	});

	describe("isPhotoDownloaded", () => {
		it("returns true when ID is in stored list", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue(JSON.stringify(["id1", "id2"]));

			const result = await isPhotoDownloaded("id1");
			expect(result).toBe(true);
		});

		it("returns false when ID is not in stored list", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue(JSON.stringify(["id1"]));

			const result = await isPhotoDownloaded("id99");
			expect(result).toBe(false);
		});

		it("returns false when no data stored", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue(null);

			const result = await isPhotoDownloaded("id1");
			expect(result).toBe(false);
		});
	});

	describe("markPhotoDownloaded", () => {
		it("adds ID to stored list", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue(JSON.stringify(["id1"]));

			await markPhotoDownloaded("id2");

			expect(mockedAsyncStorage.setItem).toHaveBeenCalledWith(
				"recapd_downloaded_photos",
				JSON.stringify(["id1", "id2"])
			);
		});

		it("does not add duplicate IDs", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue(JSON.stringify(["id1"]));

			await markPhotoDownloaded("id1");

			expect(mockedAsyncStorage.setItem).not.toHaveBeenCalled();
		});
	});

	describe("markPhotoDownloaded under concurrency and write failure", () => {
		it("keeps every ID when marks overlap", async () => {
			let stored: string | null = null;
			mockedAsyncStorage.getItem.mockImplementation(async () => stored);
			mockedAsyncStorage.setItem.mockImplementation(async (_key, value) => {
				await new Promise((resolve) => setTimeout(resolve, 5));
				stored = value;
			});

			await Promise.all([
				markPhotoDownloaded("a"),
				markPhotoDownloaded("b"),
				markPhotoDownloaded("c"),
			]);

			expect(JSON.parse(stored ?? "[]")).toEqual(["a", "b", "c"]);
		});

		it("resolves when the history write fails so a finished save is not reported as failed", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue(null);
			mockedAsyncStorage.setItem.mockRejectedValueOnce(new Error("disk write failed"));

			await expect(markPhotoDownloaded("a")).resolves.toBeUndefined();

			mockedAsyncStorage.setItem.mockResolvedValue(undefined);
			await markPhotoDownloaded("b");
			expect(mockedAsyncStorage.setItem).toHaveBeenLastCalledWith(
				"recapd_downloaded_photos",
				JSON.stringify(["b"])
			);
		});
	});

	describe("clearDownloadedPhotos", () => {
		it("forgets every saved photo", async () => {
			await clearDownloadedPhotos();

			expect(mockedAsyncStorage.removeItem).toHaveBeenCalledWith("recapd_downloaded_photos");
		});
	});

	describe("getDownloadedPhotoIds", () => {
		it("returns a Set of downloaded IDs", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue(JSON.stringify(["a", "b", "c"]));

			const result = await getDownloadedPhotoIds();

			expect(result).toBeInstanceOf(Set);
			expect(result.size).toBe(3);
			expect(result.has("a")).toBe(true);
			expect(result.has("b")).toBe(true);
			expect(result.has("c")).toBe(true);
		});

		it("returns empty Set when no data stored", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue(null);

			const result = await getDownloadedPhotoIds();

			expect(result).toBeInstanceOf(Set);
			expect(result.size).toBe(0);
		});

		it("returns empty Set when the stored history is malformed JSON", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue("{not json");

			const result = await getDownloadedPhotoIds();

			expect(result.size).toBe(0);
		});

		it("keeps only string IDs when the stored history has the wrong shape", async () => {
			mockedAsyncStorage.getItem.mockResolvedValue(JSON.stringify(["a", 7, null]));
			expect([...(await getDownloadedPhotoIds())]).toEqual(["a"]);

			mockedAsyncStorage.getItem.mockResolvedValue(JSON.stringify({ a: true }));
			expect((await getDownloadedPhotoIds()).size).toBe(0);
		});

		it("rejects on a storage read failure and reads again once storage recovers", async () => {
			mockedAsyncStorage.getItem.mockRejectedValueOnce(new Error("storage unavailable"));
			await expect(getDownloadedPhotoIds()).rejects.toThrow("storage unavailable");

			mockedAsyncStorage.getItem.mockResolvedValue(JSON.stringify(["a"]));
			expect((await getDownloadedPhotoIds()).has("a")).toBe(true);
		});
	});

	describe("useVideoPlaybackUri", () => {
		beforeEach(() => {
			(global as any).fetch = jest.fn();
		});

		it("returns the local URI for pending uploads", async () => {
			const { result } = renderHook(() =>
				useVideoPlaybackUri({
					storage_path: "event1/user1/video.mp4",
					isPending: true,
					localUri: "file:///tmp/video.mp4",
				})
			);

			await waitFor(() => {
				expect(result.current).toBe("file:///tmp/video.mp4");
			});
		});

		it("resolves to the signed mp4 URL", async () => {
			const mockCreateSignedUrl = jest.fn().mockResolvedValue({
				data: { signedUrl: "https://cdn.example.com/signed/video.mp4" },
				error: null,
			});
			mockedSupabase.storage.from.mockReturnValue({
				createSignedUrl: mockCreateSignedUrl,
			});

			const { result } = renderHook(() =>
				useVideoPlaybackUri({
					storage_path: "event1/user1/video.mp4",
				})
			);

			await waitFor(() => {
				expect(result.current).toBe("https://cdn.example.com/signed/video.mp4");
			});
		});
	});
});
