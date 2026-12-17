import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const eventIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function respond(status: number, result: Record<string, unknown>) {
	return new Response(JSON.stringify({ success: status === 200, ...result }), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

Deno.serve(async (req) => {
	const secret = Deno.env.get("CRON_SECRET");
	const cronHeader = req.headers.get("x-cron-secret");
	const scheduled = Boolean(secret && cronHeader === secret);
	const authorization = req.headers.get("authorization");
	if (!scheduled && (cronHeader !== null || !authorization?.startsWith("Bearer "))) {
		return respond(401, { error: "Unauthorized" });
	}
	try {
		const client = createClient(
			Deno.env.get("SUPABASE_URL")!,
			Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
			{
				auth: { autoRefreshToken: false, persistSession: false },
			}
		);
		const removeEvent = async (eventId: string, authId: string | null) => {
			for (;;) {
				const { data, error } = await client.rpc("event_deletion_batch", {
					p_event_id: eventId,
					p_host_auth_id: authId,
				});
				if (error) throw error;
				if (data?.state === "deleted" || data?.state === "skipped" || data?.state === "denied")
					return data.state;
				const paths = data?.paths;
				if (
					data?.state !== "pending" ||
					!["event-photos", "thumbnails"].includes(data.bucket) ||
					!Array.isArray(paths) ||
					!paths.length ||
					paths.length > 100 ||
					!paths.every((path) => typeof path === "string" && path.startsWith(`${eventId}/`))
				) {
					throw new Error("Invalid cleanup batch");
				}
				const result = await client.storage.from(data.bucket).remove(paths);
				if (result.error || result.data?.length !== paths.length)
					throw new Error("Incomplete storage removal");
			}
		};
		if (!scheduled) {
			const { data, error } = await client.auth.getUser(authorization!.slice(7));
			if (error || !data.user?.id) return respond(401, { error: "Unauthorized" });
			const body = await req.json().catch(() => null);
			const eventId = body?.event_id;
			if (typeof eventId !== "string" || !eventIdPattern.test(eventId))
				return respond(400, { error: "Invalid event" });
			const state = await removeEvent(eventId, data.user.id);
			if (state !== "deleted") return respond(403, { error: "Event deletion denied" });
			return respond(200, { deletedEventId: eventId });
		}
		const { error: extendError } = await client.rpc("extend_pro_host_events");
		if (extendError) throw extendError;
		const { data: events, error } = await client
			.from("events")
			.select("id")
			.lt("expires_at", new Date().toISOString());
		if (error || !events) throw new Error("Cannot list expired events");
		const results = { deleted: 0, skipped: 0, failed: 0 };
		for (const event of events) {
			try {
				const state = await removeEvent(event.id, null);
				if (state === "deleted") results.deleted++;
				else if (state === "skipped") results.skipped++;
				else results.failed++;
			} catch (error) {
				console.error("Event cleanup failed", event.id, error);
				results.failed++;
			}
		}
		return respond(results.failed ? 500 : 200, { results });
	} catch (error) {
		console.error("Cleanup error", error);
		return respond(500, { error: "Cleanup failed" });
	}
});
