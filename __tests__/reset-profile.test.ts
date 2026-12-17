const calls: string[] = [];
const step = (name: string) =>
	jest.fn(async (..._args: unknown[]) => {
		calls.push(name);
	});

const mockClearRecapdQueue = step("queue");
const mockResetLocalData = step("store");
const mockClearDownloadedPhotos = step("downloads");
const mockCleanupOrphanedUploadSources = step("sources");
const mockLogout = step("logout");
let mockUser: { id: string } | null = { id: "user1" };

jest.mock("@/lib/recapdUploaderBridge", () => ({
	clearRecapdQueue: () => mockClearRecapdQueue(),
}));
jest.mock("@/lib/storage", () => ({
	clearDownloadedPhotos: () => mockClearDownloadedPhotos(),
	cleanupOrphanedUploadSources: () => mockCleanupOrphanedUploadSources(),
}));
jest.mock("@/store/eventStore", () => ({
	useEventStore: {
		getState: () => ({ resetLocalData: (userId: string) => mockResetLocalData(userId) }),
	},
}));
jest.mock("@/store/authStore", () => ({
	useAuthStore: { getState: () => ({ user: mockUser, logout: () => mockLogout() }) },
}));

import { resetProfile } from "@/lib/resetProfile";

describe("resetting the profile on this device", () => {
	beforeEach(() => {
		calls.length = 0;
		jest.clearAllMocks();
		mockUser = { id: "user1" };
	});

	test("cancels uploads and clears local data before signing out", async () => {
		await resetProfile();

		expect(calls[0]).toBe("queue");
		expect(calls.slice(1, 4).sort()).toEqual(["downloads", "sources", "store"]);
		expect(calls[4]).toBe("logout");
		expect(mockResetLocalData).toHaveBeenCalledWith("user1");
	});

	test("still signs out when a cleanup step fails", async () => {
		mockClearDownloadedPhotos.mockRejectedValueOnce(new Error("disk"));

		await resetProfile();

		expect(mockLogout).toHaveBeenCalled();
	});
});
