import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const jsonHeaders = {
	"Content-Type": "application/json",
};
const CRON_SECRET_HEADER = "x-cron-secret";

Deno.serve(async (req) => {
	const cronSecret = Deno.env.get("CRON_SECRET");
	if (!cronSecret || req.headers.get(CRON_SECRET_HEADER) !== cronSecret) {
		return new Response(JSON.stringify({ success: false, error: "Unauthorized" }), {
			headers: jsonHeaders,
			status: 401,
		});
	}

	try {
		// Create Supabase client with service role key for admin access
		const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
		const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

		const supabase = createClient(supabaseUrl, supabaseServiceKey, {
			auth: {
				autoRefreshToken: false,
				persistSession: false,
			},
		});

		const results = {
			dryRun: Deno.env.get("ORPHAN_CLEANUP_ENABLED") !== "true",
			checkedFolders: 0,
			candidateFiles: 0,
			deletedFiles: 0,
			errors: [] as string[],
		};
		const batchSize = 100;
		const eventIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
		const isOrphan = async (eventId: string) => {
			const { count, error } = await supabase
				.from("events")
				.select("id", { count: "exact", head: true })
				.eq("id", eventId);
			if (error || count == null) {
				results.errors.push(`Cannot verify event ${eventId}`);
				return false;
			}
			return count === 0;
		};

		for (const bucket of ["event-photos", "thumbnails"]) {
			const storage = supabase.storage.from(bucket);
			const list = async (prefix: string) => {
				const entries = [];
				for (let offset = 0; ; offset += batchSize) {
					const { data, error } = await storage.list(prefix, {
						limit: batchSize,
						offset,
						sortBy: { column: "name", order: "asc" },
					});
					if (error || !data) throw new Error(`Cannot list ${bucket}/${prefix}`);
					entries.push(...data);
					if (data.length < batchSize) return entries;
				}
			};
			const collect = async (prefix: string, paths: string[]): Promise<void> => {
				for (const item of await list(prefix)) {
					if (!item.name || item.name === "." || item.name === ".." || item.name.includes("/"))
						continue;
					const path = `${prefix}/${item.name}`;
					if (item.id === null) await collect(path, paths);
					else if (item.id) paths.push(path);
				}
			};
			for (const folder of await list("")) {
				const eventId = folder.name;
				if (folder.id !== null || !eventIdPattern.test(eventId)) continue;
				results.checkedFolders++;
				if (!(await isOrphan(eventId))) continue;
				const paths: string[] = [];
				await collect(eventId, paths);
				for (let start = 0; start < paths.length; start += batchSize) {
					const batch = paths.slice(start, start + batchSize);
					if (!(await isOrphan(eventId))) break;
					results.candidateFiles += batch.length;
					if (results.dryRun) continue;
					const { data, error } = await storage.remove(batch);
					results.deletedFiles += data?.length ?? 0;
					if (error || data?.length !== batch.length) {
						results.errors.push(`Incomplete removal in ${bucket}/${eventId}`);
						break;
					}
				}
			}
		}
		const success = results.errors.length === 0;
		console.log("Orphan cleanup", results);
		return new Response(JSON.stringify({ success, results }), {
			headers: jsonHeaders,
			status: success ? 200 : 500,
		});
	} catch (error) {
		console.error("Cleanup error", error);

		return new Response(
			JSON.stringify({
				success: false,
				error: "Internal server error",
			}),
			{
				headers: jsonHeaders,
				status: 500,
			}
		);
	}
});
