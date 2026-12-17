import { imageSources } from "../supabase/functions/guest-view/imageSources";

describe("imageSources", () => {
	it("falls back from the stored derivative to a photo transform", () => {
		expect(imageSources("s", true, true)).toEqual(["stored", "thumb"]);
	});

	it("uses the transform when the stored derivative is gone", () => {
		expect(imageSources("s", false, true)).toEqual(["thumb"]);
	});

	it("serves only the stored derivative for media that cannot be transformed", () => {
		expect(imageSources("s", true, false)).toEqual(["stored"]);
		expect(imageSources("s", false, false)).toEqual([]);
	});

	it("keeps transforms first for transform tokens", () => {
		expect(imageSources("t", true, true)).toEqual(["thumb", "stored"]);
		expect(imageSources("d", false, true)).toEqual(["display"]);
	});

	it("refuses transform tokens for media that cannot be transformed", () => {
		expect(imageSources("t", true, false)).toEqual([]);
		expect(imageSources("d", true, false)).toEqual([]);
	});
});
