import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const jsonHeaders = {
	"Content-Type": "application/json",
};

const EVENT_PASS_PRODUCT_IDS = ["recapd_event_pass", "event_pass"];

interface RequestBody {
	event_id?: string;
}

interface NonSubscriptionPurchase {
	id?: string;
	store_transaction_id?: string | number;
	purchase_date?: string;
}

function getServiceSupabase() {
	return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
		auth: { autoRefreshToken: false, persistSession: false },
	});
}

function getCallerSupabase(authHeader: string) {
	return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
		global: { headers: { Authorization: authHeader } },
		auth: { autoRefreshToken: false, persistSession: false },
	});
}

function jsonResponse(status: number, body: Record<string, unknown>) {
	return new Response(JSON.stringify(body), { status, headers: jsonHeaders });
}

async function fetchEventPassPurchases(
	userId: string,
	apiKey: string
): Promise<NonSubscriptionPurchase[]> {
	const response = await fetch(
		`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(userId)}`,
		{ headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" } }
	);
	if (!response.ok) {
		throw new Error(`RevenueCat subscriber fetch failed with ${response.status}`);
	}
	const body = await response.json();
	const nonSubscriptions: Record<string, NonSubscriptionPurchase[]> =
		body?.subscriber?.non_subscriptions ?? {};

	return EVENT_PASS_PRODUCT_IDS.flatMap((productId) => nonSubscriptions[productId] ?? [])
		.filter((purchase) => typeof purchase.id === "string" && purchase.id.length > 0)
		.sort((a, b) => (a.purchase_date ?? "").localeCompare(b.purchase_date ?? ""));
}

Deno.serve(async (req) => {
	if (req.method !== "POST") {
		return jsonResponse(405, { success: false, error: "Method not allowed" });
	}

	const authHeader = req.headers.get("Authorization");
	if (!authHeader) {
		return jsonResponse(401, { success: false, error: "Missing Authorization header" });
	}

	let body: RequestBody;
	try {
		body = await req.json();
	} catch {
		return jsonResponse(400, { success: false, error: "Invalid JSON body" });
	}

	const eventId = body.event_id;
	if (!eventId || typeof eventId !== "string") {
		return jsonResponse(400, { success: false, error: "event_id is required" });
	}

	const apiKey = Deno.env.get("REVENUECAT_SECRET_API_KEY");
	if (!apiKey) {
		return jsonResponse(500, { success: false, error: "Billing is not configured" });
	}

	try {
		const {
			data: { user },
			error: userError,
		} = await getCallerSupabase(authHeader).auth.getUser();

		if (userError || !user) {
			return jsonResponse(401, { success: false, error: "Invalid token" });
		}

		const service = getServiceSupabase();

		const { data: callerProfile, error: profileError } = await service
			.from("users")
			.select("id")
			.eq("auth_user_id", user.id)
			.maybeSingle();

		if (profileError || !callerProfile) {
			return jsonResponse(403, { success: false, error: "Profile not found" });
		}

		const { data: event, error: eventError } = await service
			.from("events")
			.select("id, status, ends_at, expires_at, event_pass_at")
			.eq("id", eventId)
			.maybeSingle();

		if (eventError || !event) {
			return jsonResponse(404, { success: false, error: "Event not found" });
		}

		if (event.event_pass_at) {
			return jsonResponse(200, { success: true, already_active: true });
		}

		if (event.status === "expired" || new Date(event.expires_at).getTime() < Date.now()) {
			return jsonResponse(409, {
				success: false,
				code: "event_inactive",
				error: "Event is no longer active",
			});
		}

		const { data: hostParticipant, error: hostError } = await service
			.from("event_participants")
			.select("id")
			.eq("event_id", eventId)
			.eq("user_id", callerProfile.id)
			.eq("role", "host")
			.maybeSingle();

		if (hostError || !hostParticipant) {
			return jsonResponse(403, {
				success: false,
				code: "not_host",
				error: "Only the event host can activate an Event Pass",
			});
		}

		const purchases = await fetchEventPassPurchases(callerProfile.id, apiKey);
		if (purchases.length === 0) {
			return jsonResponse(402, {
				success: false,
				code: "no_purchase",
				error: "No Event Pass purchase found",
			});
		}

		const { data: redemption, error: redeemError } = await service.rpc("redeem_event_pass", {
			p_event_id: eventId,
			p_user_id: callerProfile.id,
			p_transaction_ids: purchases.map((purchase) => purchase.id),
			p_store_transaction_ids: purchases.map((purchase) =>
				purchase.store_transaction_id == null ? null : String(purchase.store_transaction_id)
			),
		});

		if (redeemError) {
			throw new Error(`Failed to activate Event Pass: ${redeemError.message}`);
		}

		if (redemption?.status === "no_unused_purchase") {
			return jsonResponse(402, {
				success: false,
				code: "no_unused_purchase",
				error: "Every Event Pass purchase is already used",
			});
		}

		if (redemption?.status !== "activated" && redemption?.status !== "already_active") {
			return jsonResponse(404, { success: false, error: "Event not found" });
		}

		return jsonResponse(200, {
			success: true,
			already_active: redemption.status === "already_active",
			expires_at: redemption.expires_at,
		});
	} catch (error) {
		console.error("redeem-event-pass error", error);
		return jsonResponse(500, { success: false, error: "Internal server error" });
	}
});
