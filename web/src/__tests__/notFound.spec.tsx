import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import vercel from "../../vercel.json";
import App from "../App";
import { hub } from "../occasions";
import { renderNotFound } from "../seo";

const render = (path: string) =>
	renderToStaticMarkup(
		<StaticRouter location={path}>
			<App />
		</StaticRouter>
	);

const rewritten = (path: string) =>
	vercel.rewrites.some((rule) =>
		new RegExp(`^${rule.source.replace(/:[a-z]+/g, "[^/]+")}$`).test(path)
	);

describe("unknown paths", () => {
	it("render a not-found page with navigation", () => {
		const html = render("/no-such-page");
		expect(html).toContain("Page not found");
		expect(html).toContain('href="/"');
		expect(html).toContain(`href="/${hub.slug}"`);
		expect(html).toContain('href="/support"');
	});

	it("leave known routes alone", () => {
		expect(render("/privacy")).not.toContain("Page not found");
	});

	it("are not rewritten to the app shell, so the host answers 404", () => {
		expect(rewritten("/no-such-page")).toBe(false);
		expect(rewritten("/a/b/c")).toBe(false);
		for (const path of ["/privacy", "/support", "/terms", "/guest/ABC123", "/join/ABC123"]) {
			expect(rewritten(path)).toBe(true);
		}
	});

	it("get a static 404 document that search engines skip", () => {
		const html = renderNotFound(
			'<html><head><title>Home</title>\n<meta name="robots" content="index, follow" />\n</head><body><div id="root"></div></body></html>'
		);
		expect(html).toContain("<title>Page not found | Recapd</title>");
		expect(html).toContain('<meta name="robots" content="noindex" />');
		expect(html).toContain('<div id="root"><main><h1>Page not found</h1>');
		expect(html).toContain('<a href="/">');
	});
});
