import assert from "node:assert/strict";
import { createHmac, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const id = "de526c2e-4af3-418c-a135-4d1c4b821c7f";
const canonical = {
	id,
	event_id: id,
	storage_path: `${id}/owner/photo.jpg`,
	thumbnail_path: null,
	media_type: "photo",
	blurhash: null,
};
const source = readFileSync(
	new URL("../functions/generate-photo-blurhash/index.ts", import.meta.url),
	"utf8"
);
const helper = readFileSync(
	new URL("../functions/_shared/mediaPath.ts", import.meta.url),
	"utf8"
).replace("export ", "");
const js = stripTypeScriptTypes(`${helper}\n${source.replace(/^import .*$/gm, "")}`);

async function run({
	signed = true,
	age = 0,
	row = canonical,
	changed = false,
	oversize = false,
} = {}) {
	const calls = [];
	let serve;
	const query = {
		select() {
			return this;
		},
		eq(key, value) {
			calls.push([key, value]);
			return this;
		},
		is(key, value) {
			calls.push([key, value]);
			return this;
		},
		update() {
			calls.push("update");
			return this;
		},
		maybeSingle: async () => ({ data: changed && calls.includes("update") ? null : row }),
	};
	const client = {
		from: () => query,
		storage: {
			from: () => ({
				createSignedUrl: async (path) => {
					calls.push(path);
					return { data: { signedUrl: "https://example.org/image" } };
				},
			}),
		},
	};
	runInNewContext(js, {
		Response,
		TextEncoder,
		crypto: webcrypto,
		createClient: () => {
			calls.push("client");
			return client;
		},
		fetch: async () => new Response(new Uint8Array(oversize ? 3 * 1024 * 1024 : 32)),
		decodeJpeg: (_bytes, options) => {
			calls.push(["decode", options.maxResolutionInMP]);
			return { data: [1, 2, 3, 4], width: 1, height: 1 };
		},
		encode: () => "hash",
		Deno: {
			serve: (fn) => {
				serve = fn;
			},
			env: { get: () => "test" },
		},
	});
	const timestamp = String(Math.floor(Date.now() / 1000) - age);
	const signature = createHmac("sha256", "test")
		.update(`blurhash:${timestamp}:${id}`)
		.digest("hex");
	const headers = signed ? { "x-blurhash-time": timestamp, "x-blurhash-signature": signature } : {};
	const response = await serve(
		new Request("https://example.org", {
			method: "POST",
			headers,
			body: JSON.stringify({ record: { ...canonical, storage_path: "other/file.jpg" } }),
		})
	);
	return { calls, status: response.status, body: await response.json() };
}

test("unsigned and expired webhook requests never reach privileged clients", async () => {
	for (const input of [{ signed: false }, { age: 601 }]) {
		const result = await run(input);
		assert.equal(result.status, 401);
		assert.deepEqual(result.calls, []);
	}
});
test("signed job uses only the canonical source and checks the version", async () => {
	const result = await run();
	assert.equal(result.body.handled, true);
	assert.ok(result.calls.includes(canonical.storage_path));
	assert.ok(!result.calls.includes("other/file.jpg"));
	assert.ok(
		result.calls.some(([key, value]) => key === "storage_path" && value === canonical.storage_path)
	);
	assert.ok(result.calls.some(([key, value]) => key === "decode" && value > 0 && value <= 2));
	assert.equal((await run({ changed: true })).body.handled, false);
});
test("missing, oversized and cross-album media never update the hash", async () => {
	for (const input of [
		{ row: null },
		{ oversize: true },
		{ row: { ...canonical, storage_path: "other/file.jpg" } },
	]) {
		const result = await run(input);
		assert.ok(!result.calls.includes("update"));
		assert.ok(!result.calls.some(([key]) => key === "decode"));
	}
});
