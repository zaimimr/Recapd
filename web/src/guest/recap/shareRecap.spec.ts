import { afterEach, describe, expect, it, vi } from "vitest";
import { RecapPhotosError, renderRecap } from "./shareRecap";

const input = {
	title: "Summer party",
	subtitle: "3 items",
	thumbUrls: ["https://x/a", "https://x/b"],
};

function stubBrowser(failing: (url: string) => boolean) {
	const drawn: unknown[] = [];
	const context = new Proxy(
		{},
		{
			get: (_, key) =>
				key === "drawImage"
					? (image: unknown) => drawn.push(image)
					: () => ({ width: 10, addColorStop: () => undefined }),
			set: () => true,
		}
	);
	const canvas = {
		getContext: () => context,
		toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob(["png"], { type })),
	};
	const createElement = vi.fn(() => canvas);
	vi.stubGlobal("document", { createElement });
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string) => new Response("x", { status: failing(url) ? 503 : 200 }))
	);
	vi.stubGlobal(
		"createImageBitmap",
		vi.fn(async () => ({ width: 4, height: 4, close: () => undefined }))
	);
	return { createElement, drawn };
}

afterEach(() => vi.unstubAllGlobals());

describe("renderRecap", () => {
	it("refuses to export when every photo fails to load", async () => {
		const { createElement } = stubBrowser((url) => url !== "/icon.png");
		const confirmPartial = vi.fn(() => true);
		await expect(renderRecap(input, confirmPartial)).rejects.toBeInstanceOf(RecapPhotosError);
		expect(createElement).not.toHaveBeenCalled();
		expect(confirmPartial).not.toHaveBeenCalled();
	});

	it("exports a PNG with every photo when all load", async () => {
		const { drawn } = stubBrowser(() => false);
		const confirmPartial = vi.fn(() => true);
		const blob = await renderRecap(input, confirmPartial);
		expect(blob?.type).toBe("image/png");
		expect(drawn).toHaveLength(3);
		expect(confirmPartial).not.toHaveBeenCalled();
	});

	it("asks before exporting a recap that is missing photos", async () => {
		const { drawn } = stubBrowser((url) => url === "https://x/b");
		const confirmPartial = vi.fn(() => true);
		const blob = await renderRecap(input, confirmPartial);
		expect(confirmPartial).toHaveBeenCalledWith(1, 2);
		expect(blob?.type).toBe("image/png");
		expect(drawn).toHaveLength(2);
	});

	it("exports nothing when the guest declines a partial recap", async () => {
		const { createElement } = stubBrowser((url) => url === "https://x/b");
		expect(await renderRecap(input, () => false)).toBeNull();
		expect(createElement).not.toHaveBeenCalled();
	});
});
