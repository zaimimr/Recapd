import { describe, expect, it, vi } from "vitest";
import { reloadedUrl } from "../Viewer";

const item = { id: "a" };

describe("reloadedUrl", () => {
	it("asks for a fresh url after a media failure and returns it", async () => {
		const loadFull = vi.fn(async () => "https://o/a?token=new");
		expect(await reloadedUrl(item, "https://o/a?token=old", loadFull)).toBe(
			"https://o/a?token=new"
		);
		expect(loadFull).toHaveBeenCalledWith(item, true);
	});

	it("gives up when the source can only offer the url that just failed", async () => {
		const loadFull = vi.fn(async () => "https://x/display");
		expect(await reloadedUrl(item, "https://x/display", loadFull)).toBeNull();
	});

	it("gives up when a fresh url cannot be signed", async () => {
		const loadFull = vi.fn(async () => {
			throw new Error("offline");
		});
		expect(await reloadedUrl(item, "https://o/a?token=old", loadFull)).toBeNull();
	});
});
