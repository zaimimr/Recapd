import { saveToLibrary } from "./mediaLibrary";
import {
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

const inFlightSaves = new Map<string, Promise<boolean>>();

async function runSave(media: SavableMedia): Promise<boolean> {
	const localUri = await downloadPhoto(
		media.storage_path,
		getDownloadFileName(media.id, media.storage_path, media.media_type)
	);
	try {
		const asset = await saveToLibrary(localUri);
		if (!asset) return false;
	} finally {
		await deleteCachedDownload(localUri);
	}
	await markPhotoDownloaded(media.id);
	return true;
}

export function saveMediaToCameraRoll(media: SavableMedia): Promise<boolean> {
	const inFlight = inFlightSaves.get(media.id);
	if (inFlight) return inFlight;

	const save = runSave(media).finally(() => {
		inFlightSaves.delete(media.id);
	});
	inFlightSaves.set(media.id, save);
	return save;
}
