import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const id = "ac20f870-0c5e-459f-9693-41bf66bc92ad";
const weekly = "cleanup-orphaned-storage";
const absent = { count: 0, error: null };
const live = { count: 1, error: null };

async function run({
	job = weekly,
	enabled = true,
	check = () => absent,
	size = 1,
	failListing = false,
	partialRemoval = false,
	authorized = true,
} = {}) {
	const removed = [];
	let checks = 0;
	let lists = 0;
	const client = {
		rpc: async () => ({ error: null }),
		from: () => ({
			select: (fields, options) => {
				if (job !== weekly || fields !== "id") return { lt: async () => ({ data: [] }) };
				if (!options) return { data: [] };
				assert.equal(options.count, "exact");
				return {
					eq: async (field, value) => {
						assert.equal(field, "id");
						assert.equal(value, id);
						return check(++checks);
					},
				};
			},
		}),
		storage: {
			from: (bucket) => ({
				list: async (prefix, { offset = 0, limit }) => {
					lists++;
					if (failListing && offset > 0) return { data: null, error: { message: "failed" } };
					if (!prefix)
						return {
							data: [
								{ name: id, id: null },
								{ name: "other", id: null },
							].slice(offset, offset + limit),
						};
					if (prefix === id)
						return { data: [{ name: "member", id: null }].slice(offset, offset + limit) };
					return {
						data: Array.from({ length: size }, (_, i) => ({
							name: String(i),
							id: String(i),
							metadata: {},
						})).slice(offset, offset + limit),
					};
				},
				remove: async (paths) => {
					removed.push({ bucket, paths: [...paths] });
					return {
						data: (partialRemoval ? paths.slice(1) : paths).map((name) => ({ name })),
						error: null,
					};
				},
			}),
		},
	};
	let handler;
	const source = readFileSync(new URL(`../functions/${job}/index.ts`, import.meta.url), "utf8");
	runInNewContext(stripTypeScriptTypes(source.replace(/^import .*$/m, "")), {
		Response,
		createClient: () => client,
		Deno: {
			serve: (fn) => {
				handler = fn;
			},
			env: {
				get: (key) => (key === "ORPHAN_CLEANUP_ENABLED" ? (enabled ? "true" : undefined) : "mock"),
			},
		},
	});
	const response = await handler({ headers: { get: () => (authorized ? "mock" : null) } });
	return { removed, lists, checks, status: response.status, body: await response.json() };
}

test("daily expiry never sweeps storage for orphans", async () => {
	const result = await run({ job: "cleanup-expired-events" });
	assert.equal(result.status, 200);
	assert.equal(result.lists, 0);
});
test("requires the cron secret", async () => {
	const result = await run({ authorized: false });
	assert.equal(result.status, 401);
	assert.equal(result.lists, 0);
});
test("defaults to dry-run in both buckets", async () => {
	const result = await run({ enabled: false });
	assert.deepEqual(result.removed, []);
	assert.equal(result.body.results.candidateFiles, 2);
});
test("live events survive a truncated inventory", async () => {
	const result = await run({ check: () => live });
	assert.equal(result.checks, 2);
	assert.deepEqual(result.removed, []);
});
test("failed or missing exact counts fail closed", async () => {
	for (const failure of [
		{ count: 0, error: { message: "failed" } },
		{ count: null, error: null },
	]) {
		const result = await run({ check: () => failure });
		assert.deepEqual(result.removed, []);
		assert.equal(result.body.success, false);
	}
});
test("rechecks after listing and before each batch", async () => {
	const result = await run({ check: (n) => (n === 1 ? absent : live) });
	assert.deepEqual(result.removed, []);
	const changed = await run({ size: 201, check: (n) => (n <= 2 ? absent : live) });
	assert.equal(changed.removed.length, 1);
	assert.equal(changed.removed[0].paths.length, 100);
});
test("collects verified nested orphans in bounded batches", async () => {
	const result = await run({ size: 201 });
	assert.equal(result.status, 200);
	for (const bucket of ["event-photos", "thumbnails"]) {
		const batches = result.removed.filter((item) => item.bucket === bucket);
		assert.deepEqual(
			batches.map((item) => item.paths.length),
			[100, 100, 1]
		);
		assert.deepEqual(
			batches.flatMap((item) => item.paths),
			Array.from({ length: 201 }, (_, i) => `${id}/member/${i}`)
		);
	}
});

test("a failed second storage page leaves the folder intact", async () => {
	const result = await run({ size: 101, failListing: true });
	assert.equal(result.status, 500);
	assert.deepEqual(result.removed, []);
});

test("partial removal stops further batches and reports confirmed counts", async () => {
	const result = await run({ size: 101, partialRemoval: true });
	assert.equal(result.status, 500);
	assert.equal(result.removed.length, 2);
	assert.equal(result.body.results.deletedFiles, 198);
});

test("lookup failure after listing prevents deletion", async () => {
	const result = await run({
		check: (n) => (n % 2 === 1 ? absent : { error: { message: "failed" }, count: 0 }),
	});
	assert.equal(result.status, 500);
	assert.deepEqual(result.removed, []);
});
