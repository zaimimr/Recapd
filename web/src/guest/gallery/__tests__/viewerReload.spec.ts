import { describe, expect, it, vi } from "vitest";
import { isBroken, reloadedUrl } from "../Viewer";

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

describe("isBroken", () => {
	it("marks the url that failed for good", () => {
		expect(isBroken("https://o/a?token=old", "https://o/a?token=old")).toBe(true);
	});

	it("clears once a later sign returns a different url", () => {
		expect(isBroken("https://o/a?token=old", "https://o/a?token=new")).toBe(false);
	});

	it("is not broken before any failure", () => {
		expect(isBroken(null, "https://o/a?token=old")).toBe(false);
		expect(isBroken(null, null)).toBe(false);
	});
});
