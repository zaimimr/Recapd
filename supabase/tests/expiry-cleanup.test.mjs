import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";

const eventId = "ac20f870-0c5e-459f-9693-41bf66bc92ad";
const pending = { state: "pending", bucket: "event-photos", paths: [`${eventId}/person/file`] };
const deleted = { state: "deleted" };
const source = readFileSync(
	new URL("../functions/cleanup-expired-events/index.ts", import.meta.url),
	"utf8"
);
const js = stripTypeScriptTypes(source.replace(/^import .*$/m, ""));

async function run({ host = false, authId = "user", batches = [], failure = false } = {}) {
	const calls = [];
	const removed = [];
	let handler;
	const client = {
		auth: { getUser: async () => ({ data: { user: authId ? { id: authId } : null } }) },
		from: () => ({ select: () => ({ lt: async () => ({ data: [{ id: eventId }] }) }) }),
		rpc: async (name, args) => {
			calls.push([name, args?.p_event_id, args?.p_host_auth_id]);
			return { data: name === "extend_pro_host_events" ? 0 : batches.shift() };
		},
		storage: {
			from: (bucket) => ({
				remove: async (paths) => {
					removed.push([bucket, ...paths]);
					return failure ? { data: [] } : { data: paths.map((name) => ({ name })) };
				},
			}),
		},
	};
	runInNewContext(js, {
		Response,
		createClient: () => client,
		Deno: {
			env: { get: () => "mock" },
			serve: (fn) => {
				handler = fn;
			},
		},
	});
	const response = await handler(
		new Request("https://example.org", {
			method: "POST",
			headers: host ? { authorization: "Bearer token" } : { "x-cron-secret": "mock" },
			body: JSON.stringify({ event_id: eventId, auth_id: "spoof" }),
		})
	);
	return { calls, removed, status: response.status, body: await response.json() };
}

test("an extension after selection skips storage", async () => {
	const result = await run({ batches: [{ state: "skipped" }] });
	assert.equal(result.status, 200);
	assert.equal(result.calls[1][0], "event_deletion_batch");
	assert.deepEqual(result.removed, []);
});
test("partial removal fails without finalizing and a retry can complete", async () => {
	const result = await run({ batches: [pending, deleted], failure: true });
	assert.equal(result.status, 500);
	assert.equal(result.calls.length, 2);
	const retry = await run({ batches: [pending, deleted] });
	assert.equal(retry.status, 200);
	assert.deepEqual(retry.removed, [[pending.bucket, ...pending.paths]]);
});
test("host deletion binds verified identity and confirms the deleted event", async () => {
	const result = await run({ host: true, batches: [pending, deleted] });
	assert.deepEqual(result.calls, Array(2).fill(["event_deletion_batch", eventId, "user"]));
	assert.equal(result.body.deletedEventId, eventId);
});
test("invalid sessions and guests cannot reach storage", async () => {
	const invalid = await run({ host: true, authId: null });
	assert.equal(invalid.status, 401);
	assert.deepEqual(invalid.calls, []);
	const guest = await run({ host: true, batches: [{ state: "denied" }] });
	assert.equal(guest.status, 403);
	assert.deepEqual(guest.removed, []);
});
test("missing results and unrelated paths never authorize removal", async () => {
	for (const batch of [
		null,
		{ ...pending, paths: ["other/child"] },
		{ ...pending, bucket: "unknown" },
	]) {
		const result = await run({ batches: [batch] });
		assert.equal(result.status, 500);
		assert.deepEqual(result.removed, []);
	}
});
