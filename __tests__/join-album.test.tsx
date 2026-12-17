import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { Alert } from "react-native";

jest.mock("@expo/vector-icons/Feather", () => "Feather");
jest.mock("react-native-safe-area-context", () => ({
	SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
	useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));

const mockReplace = jest.fn();
let mockCode = "ABC123";
jest.mock("expo-router", () => ({
	useRouter: () => ({ replace: mockReplace, back: jest.fn() }),
	useLocalSearchParams: () => ({ code: mockCode }),
}));
jest.mock("expo-camera", () => ({
	CameraView: "CameraView",
	useCameraPermissions: () => [{ granted: false }, jest.fn()],
}));
jest.mock("@/lib/billing/config", () => ({ SUBSCRIPTIONS_ENABLED: true }));
jest.mock("@/types/subscription", () => ({ getParticipantLimit: () => 10 }));
jest.mock("@/store/subscriptionStore", () => ({ useSubscriptionPlans: () => ({}) }));

let mockUser: { id: string } | null = { id: "user-1" };
const mockCreateUser = jest.fn();
jest.mock("@/store/authStore", () => ({
	useAuthStore: (selector: (state: unknown) => unknown) =>
		selector({ user: mockUser, createUser: mockCreateUser, isLoading: false }),
}));

const mockEvent = {
	id: "event-1",
	title: "Party",
	join_code: "ABC123",
	starts_at: "2026-10-10T18:00:00Z",
	ends_at: "2026-10-10T23:00:00Z",
	participant_count: 3,
	hostIsPro: false,
};
const mockEventState = {
	fetchEventByCode: jest.fn(),
	joinEvent: jest.fn(),
	clearError: jest.fn(),
	isLoading: false,
	error: null as string | null,
};
jest.mock("@/store/eventStore", () => {
	const useEventStore = () => mockEventState;
	useEventStore.getState = () => mockEventState;
	return {
		useEventStore,
		EVENT_NOT_FOUND_ERROR: "Event not found",
		EVENT_FULL_ERROR: "Event is full",
		REMOVED_BY_HOST_ERROR: "Removed by host",
	};
});

import JoinEventScreen from "@/app/event/join";
import JoinByCodeScreen from "@/app/join/[code]";

const FULL_MESSAGE = "This album is at its 10-guest limit. Ask the host to upgrade for more spots.";

async function openManualPreview() {
	const screen = render(<JoinEventScreen />);
	fireEvent.changeText(screen.getByLabelText("Album code"), "ABC123");
	fireEvent.press(screen.getByText("Find the album"));
	await screen.findByText("Party");
	return screen;
}

async function openLinkPreview() {
	const screen = render(<JoinByCodeScreen />);
	await screen.findByText("Party");
	return screen;
}

describe.each([
	["typed code", openManualPreview],
	["invite link", openLinkPreview],
])("joining an album by %s", (_route, openPreview) => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockUser = { id: "user-1" };
		mockCode = "ABC123";
		mockEventState.error = null;
		mockEventState.fetchEventByCode.mockResolvedValue(mockEvent);
		mockEventState.joinEvent.mockResolvedValue(true);
		jest.spyOn(Alert, "alert").mockImplementation(() => {});
	});

	test("opens the album with the notification prompt after joining", async () => {
		const screen = await openPreview();

		fireEvent.press(screen.getByText("Join the album"));

		await waitFor(() => expect(mockReplace).toHaveBeenCalledWith("/event/event-1?justJoined=true"));
		expect(mockEventState.joinEvent).toHaveBeenCalledWith("event-1", "user-1", "ABC123");
	});

	test("says the album is full before asking for a name", async () => {
		mockUser = null;
		mockEventState.fetchEventByCode.mockResolvedValue({ ...mockEvent, participant_count: 10 });

		const screen = await openPreview();

		expect(screen.getByText(FULL_MESSAGE)).toBeTruthy();
		expect(screen.getByText("Album is full")).toBeTruthy();
		expect(screen.queryByText("What should we call you?")).toBeNull();
	});

	test("shows the same full message when the server refuses the join", async () => {
		mockEventState.joinEvent.mockImplementation(async () => {
			mockEventState.error = "Event is full";
			return false;
		});
		const screen = await openPreview();

		fireEvent.press(screen.getByText("Join the album"));

		await waitFor(() => expect(mockEventState.joinEvent).toHaveBeenCalled());
		expect(await screen.findByText(FULL_MESSAGE)).toBeTruthy();
		expect(Alert.alert).not.toHaveBeenCalled();
		expect(mockReplace).not.toHaveBeenCalled();
	});
});
