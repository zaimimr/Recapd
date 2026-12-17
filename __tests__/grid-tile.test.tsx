import { fireEvent, render } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { GridTile } from "@/components/MasonryGrid";
import type { MergedMediaItem } from "@/types/media";

const mockUseStorageUrl = jest.fn();
const mockUsePhotoThumbnailUrl = jest.fn();
const mockReportStorageUrlFailure = jest.fn();

jest.mock("@shopify/flash-list", () => ({ FlashList: "FlashList" }));
jest.mock("expo-image", () => ({ Image: "ExpoImage" }));
jest.mock("@expo/vector-icons/Feather", () => "Feather");
jest.mock("@/components/useImageMemoryGuard", () => ({ useImageMemoryGuard: jest.fn() }));
jest.mock("@/lib/storage", () => ({
	createVideoThumbnailUri: jest.fn(),
	getOrCreatePhotoGridThumbnail: jest.fn(),
	reportStorageUrlFailure: (url: string) => mockReportStorageUrlFailure(url),
	useStorageUrl: (path: string | null) => mockUseStorageUrl(path),
	usePhotoThumbnailUrl: (path: string | null) => mockUsePhotoThumbnailUrl(path),
}));

function item(overrides: Partial<MergedMediaItem>): MergedMediaItem {
	return {
		id: "media-1",
		event_id: "event-1",
		storage_path: "event-1/user-1/a.heic",
		thumbnail_path: null,
		media_type: "photo",
		isPending: false,
		...overrides,
	} as MergedMediaItem;
}

function opacityChain(node: { props: { style?: unknown }; parent: unknown } | null): number[] {
	const values: number[] = [];
	let current = node as { props: { style?: unknown }; parent: unknown } | null;
	while (current) {
		const opacity = (StyleSheet.flatten(current.props.style as never) as { opacity?: unknown })
			?.opacity;
		if (typeof opacity === "number") values.push(opacity);
		current = current.parent as typeof current;
	}
	return values;
}

beforeEach(() => {
	mockUseStorageUrl.mockReset().mockReturnValue(null);
	mockUsePhotoThumbnailUrl.mockReset().mockReturnValue(null);
	mockReportStorageUrlFailure.mockReset();
});

describe("GridTile without a resolvable preview", () => {
	it.each([
		["HEIC photo", item({})],
		["video", item({ media_type: "video", storage_path: "event-1/user-1/a.mp4" })],
	])("keeps a published %s visible and pressable", (_label, photo) => {
		const onPress = jest.fn();
		const { getByRole } = render(<GridTile photo={photo} index={3} onPhotoPress={onPress} />);
		const button = getByRole("imagebutton");
		expect(opacityChain(button)).not.toContain(0);
		fireEvent.press(button);
		expect(onPress).toHaveBeenCalledWith(photo, 3);
	});

	it("never requests a photo transform for a video", () => {
		render(
			<GridTile
				photo={item({ media_type: "video", storage_path: "event-1/user-1/a.mp4" })}
				index={0}
				onPhotoPress={jest.fn()}
			/>
		);
		expect(mockUsePhotoThumbnailUrl).toHaveBeenCalledWith(null);
	});

	it("falls back to the placeholder when the signed preview fails to load", () => {
		mockUseStorageUrl.mockReturnValue("https://signed.example/thumb.jpg");
		const { UNSAFE_queryByType, getByRole } = render(
			<GridTile
				photo={item({ thumbnail_path: "event-1/user-1/a_thumb.jpg" })}
				index={0}
				onPhotoPress={jest.fn()}
			/>
		);
		const image = UNSAFE_queryByType("ExpoImage" as never);
		expect(image).not.toBeNull();
		fireEvent(image as never, "error");
		expect(UNSAFE_queryByType("ExpoImage" as never)).toBeNull();
		expect(opacityChain(getByRole("imagebutton"))).not.toContain(0);
	});

	it("asks for a fresh signed URL when the preview fails and shows it once it arrives", () => {
		mockUseStorageUrl.mockReturnValue("https://signed.example/thumb.jpg?v=1");
		const photo = item({ thumbnail_path: "event-1/user-1/a_thumb.jpg" });
		const { UNSAFE_queryByType, rerender } = render(
			<GridTile photo={photo} index={0} onPhotoPress={jest.fn()} />
		);
		fireEvent(UNSAFE_queryByType("ExpoImage" as never) as never, "error");
		expect(mockReportStorageUrlFailure).toHaveBeenCalledWith(
			"https://signed.example/thumb.jpg?v=1"
		);

		mockUseStorageUrl.mockReturnValue("https://signed.example/thumb.jpg?v=2");
		rerender(<GridTile photo={{ ...photo }} index={0} onPhotoPress={jest.fn()} />);
		expect(UNSAFE_queryByType("ExpoImage" as never)?.props.source).toEqual({
			uri: "https://signed.example/thumb.jpg?v=2",
			cacheKey: "event-1/user-1/a_thumb.jpg",
		});
	});
});

describe("GridTile upload queue controls", () => {
	it("names the retry, skip and remove buttons for a failed upload", () => {
		mockUseStorageUrl.mockReturnValue(null);
		mockUsePhotoThumbnailUrl.mockReturnValue(null);
		const onRetry = jest.fn();
		const onSkip = jest.fn();
		const onRemove = jest.fn();
		const photo = item({ id: "queued-1", isPending: true, syncStatus: "failed" });

		const { getByLabelText } = render(
			<GridTile
				photo={photo}
				index={0}
				onPhotoPress={jest.fn()}
				onRetry={onRetry}
				onSkip={onSkip}
				onRemove={onRemove}
			/>
		);

		fireEvent.press(getByLabelText("Retry upload"));
		fireEvent.press(getByLabelText("Skip upload"));
		fireEvent.press(getByLabelText("Remove upload"));

		expect(onRetry).toHaveBeenCalledWith("queued-1");
		expect(onSkip).toHaveBeenCalledWith("queued-1");
		expect(onRemove).toHaveBeenCalledWith("queued-1");
	});
});
