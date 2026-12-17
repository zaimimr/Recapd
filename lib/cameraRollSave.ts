import { saveToLibrary } from "./mediaLibrary";
import {
	classifyDownloadError,
	DownloadError,
	deleteCachedDownload,
	downloadPhoto,
	getDownloadFileName,
	type MediaType,
	markPhotoDownloaded,
} from "./storage";

interface SavableMedia {
	id: string;
	storage_path: string;
	media_type: MediaType;
}

export type CameraRollSaveOutcome = "saved" | "permission_denied" | "import_failed";

const inFlightSaves = new Map<string, Promise<CameraRollSaveOutcome>>();

async function runSave(media: SavableMedia): Promise<CameraRollSaveOutcome> {
	const localUri = await downloadPhoto(
		media.storage_path,
		getDownloadFileName(media.id, media.storage_path, media.media_type)
	);
	try {
		const outcome = await saveToLibrary(localUri);
		if (outcome !== "saved") return outcome;
	} catch (error) {
		if (classifyDownloadError(error) === "out_of_space") {
			throw new DownloadError("out_of_space", error);
		}
		return "import_failed";
	} finally {
		await deleteCachedDownload(localUri);
	}
	await markPhotoDownloaded(media.id);
	return "saved";
}

export function saveMediaToCameraRoll(media: SavableMedia): Promise<CameraRollSaveOutcome> {
	const inFlight = inFlightSaves.get(media.id);
	if (inFlight) return inFlight;

	const save = runSave(media).finally(() => {
		inFlightSaves.delete(media.id);
	});
	inFlightSaves.set(media.id, save);
	return save;
}
