import { track } from "@/lib/analytics";
import { clearRecapdQueue } from "@/lib/recapdUploaderBridge";
import { cleanupOrphanedUploadSources, clearDownloadedPhotos } from "@/lib/storage";
import { useAuthStore } from "@/store/authStore";
import { useEventStore } from "@/store/eventStore";

export async function resetProfile(): Promise<void> {
	const { user, logout } = useAuthStore.getState();
	if (user) {
		track("profile_reset");
		await clearRecapdQueue();
		await Promise.allSettled([
			useEventStore.getState().resetLocalData(user.id),
			clearDownloadedPhotos(),
			cleanupOrphanedUploadSources(),
		]);
	}
	await logout();
}
