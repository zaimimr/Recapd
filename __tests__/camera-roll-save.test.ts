jest.mock("@/lib/mediaLibrary", () => ({
	saveToLibrary: jest.fn(),
}));
jest.mock("@/lib/storage", () => ({
	downloadPhoto: jest.fn(),
	deleteCachedDownload: jest.fn(),
	markPhotoDownloaded: jest.fn(),
	getDownloadFileName: (id: string) => `recapd_${id}.jpg`,
}));

import { saveMediaToCameraRoll } from "@/lib/cameraRollSave";
import { saveToLibrary } from "@/lib/mediaLibrary";
import { deleteCachedDownload, downloadPhoto, markPhotoDownloaded } from "@/lib/storage";

const mockSaveToLibrary = saveToLibrary as jest.Mock;
const mockDownloadPhoto = downloadPhoto as jest.Mock;
const mockDeleteCachedDownload = deleteCachedDownload as jest.Mock;
const mockMarkPhotoDownloaded = markPhotoDownloaded as jest.Mock;

function media(id: string) {
	return { id, storage_path: `e/u/${id}.jpg`, media_type: "photo" as const };
}

describe("saveMediaToCameraRoll", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockDownloadPhoto.mockImplementation(async (_path: string, fileName: string) => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			return `file:///cache/${fileName}`;
		});
		mockSaveToLibrary.mockResolvedValue({ id: "asset" });
		mockDeleteCachedDownload.mockResolvedValue(undefined);
		mockMarkPhotoDownloaded.mockResolvedValue(undefined);
	});

	it("imports once when the same item is saved from two places at the same time", async () => {
		const results = await Promise.all([
			saveMediaToCameraRoll(media("m1")),
			saveMediaToCameraRoll(media("m1")),
		]);

		expect(results).toEqual([true, true]);
		expect(mockDownloadPhoto).toHaveBeenCalledTimes(1);
		expect(mockSaveToLibrary).toHaveBeenCalledTimes(1);
		expect(mockMarkPhotoDownloaded).toHaveBeenCalledTimes(1);
	});

	it("imports each item once when distinct items are saved at the same time", async () => {
		await Promise.all([saveMediaToCameraRoll(media("m1")), saveMediaToCameraRoll(media("m2"))]);

		expect(mockSaveToLibrary).toHaveBeenCalledTimes(2);
		expect(mockSaveToLibrary).toHaveBeenCalledWith("file:///cache/recapd_m1.jpg");
		expect(mockSaveToLibrary).toHaveBeenCalledWith("file:///cache/recapd_m2.jpg");
	});

	it("saves again on a later request for the same item", async () => {
		await saveMediaToCameraRoll(media("m1"));
		await saveMediaToCameraRoll(media("m1"));

		expect(mockSaveToLibrary).toHaveBeenCalledTimes(2);
	});

	it("reports a failed import without recording it and still cleans up", async () => {
		mockSaveToLibrary.mockResolvedValue(null);

		await expect(saveMediaToCameraRoll(media("m1"))).resolves.toBe(false);
		expect(mockMarkPhotoDownloaded).not.toHaveBeenCalled();
		expect(mockDeleteCachedDownload).toHaveBeenCalledWith("file:///cache/recapd_m1.jpg");
	});

	it("lets a retry run after a download failure", async () => {
		mockDownloadPhoto.mockRejectedValueOnce(new Error("Network request failed"));

		await expect(saveMediaToCameraRoll(media("m1"))).rejects.toThrow("Network request failed");
		await expect(saveMediaToCameraRoll(media("m1"))).resolves.toBe(true);
	});
});
