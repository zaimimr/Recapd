import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("../styles/Home.css", import.meta.url), "utf8");

type Rgb = [number, number, number];

const token = (name: string) => css.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))![1];

const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;

const luminance = (color: Rgb) => {
	const [r, g, b] = color.map((value) => {
		const channel = value / 255;
		return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (a: Rgb, b: Rgb) => {
	const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (light + 0.05) / (dark + 0.05);
};

const over = (top: Rgb, alpha: number, base: Rgb) =>
	top.map((value, i) => value * alpha + base[i] * (1 - alpha)) as Rgb;

const ruleColor = (selector: string) =>
	css.match(new RegExp(`\\n\\.${selector} \\{[^}]*?\\n\\tcolor: ([^;]+);`))![1];

const surfaces = ["#ffffff", token("bg"), token("bg-soft")].map(rgb);

const softStops = [
	...css
		.match(/--brand-gradient-soft: ([^;]+);/)![1]
		.matchAll(/rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/g),
].map((stop) => ({
	color: [Number(stop[1]), Number(stop[2]), Number(stop[3])] as Rgb,
	alpha: Number(stop[4]),
}));

describe("home accent text contrast", () => {
	it.each(["stat-label", "secondary-cta"])("%s uses the accent text token", (selector) => {
		expect(ruleColor(selector)).toBe("var(--pink-text)");
	});

	it("reaches 4.5:1 on every surface it sits on", () => {
		const text = rgb(token("pink-text"));
		for (const surface of surfaces) {
			expect(contrast(text, surface)).toBeGreaterThanOrEqual(4.5);
		}
	});

	it("reaches 4.5:1 on the secondary CTA hover fill", () => {
		const text = rgb(token("pink-text"));
		expect(softStops).toHaveLength(3);
		for (const surface of surfaces) {
			for (const stop of softStops) {
				expect(contrast(text, over(stop.color, stop.alpha, surface))).toBeGreaterThanOrEqual(4.5);
			}
		}
	});
});
