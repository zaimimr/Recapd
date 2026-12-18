const mockCapture = jest.fn();

jest.mock("posthog-react-native", () => ({
	__esModule: true,
	default: jest.fn().mockImplementation(() => ({
		capture: mockCapture,
		screen: jest.fn(),
		identify: jest.fn(),
		reset: jest.fn(),
	})),
}));

describe("analytics", () => {
	const originalEnv = process.env.NODE_ENV;

	beforeEach(() => {
		jest.resetModules();
		mockCapture.mockClear();
		(process.env as Record<string, string>).NODE_ENV = "production";
	});

	afterEach(() => {
		(process.env as Record<string, string>).NODE_ENV = originalEnv ?? "test";
	});

	it("sends an upload failure reason without file paths or ids", () => {
		const { trackUploadFailure } = require("@/lib/analytics");

		trackUploadFailure(
			"No content provider: content://media/external/images/media/42 for 3f2c1a9e-1b2c-4d5e-8f90-123456789abc"
		);

		expect(mockCapture).toHaveBeenCalledWith("upload_failed", {
			reason: "No content provider: for",
		});
	});

	it("keeps a plain failure reason and caps its length", () => {
		const { trackUploadFailure, trackError } = require("@/lib/analytics");

		trackUploadFailure("Tus: create status 400");
		trackError("x".repeat(200));

		expect(mockCapture).toHaveBeenCalledWith("upload_failed", { reason: "Tus: create status 400" });
		expect(mockCapture.mock.calls[1][1].message).toHaveLength(80);
	});

	it("falls back to unknown when nothing is left", () => {
		const { trackUploadFailure } = require("@/lib/analytics");

		trackUploadFailure("/var/mobile/Containers/Data/file.jpg");

		expect(mockCapture).toHaveBeenCalledWith("upload_failed", { reason: "unknown" });
	});
});
