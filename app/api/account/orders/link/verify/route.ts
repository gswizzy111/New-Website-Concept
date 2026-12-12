import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { likeExact } from "@/lib/like-exact";
import { fetchAll } from "@/lib/fetch-all";
import { takeAttempt, waitMessage } from "@/lib/attempt-limit";
import { LINK_CODE_MAX_TRIES, confirmedEmail, linkCodeHash, sameHash } from "@/lib/order-account-links";

// "Add a past order", step 2 (lib/order-account-links.ts): the 6-digit code.
// Each request allows 5 tries (counted atomically by order_link_try), then
// it is dead. With `all`, every order placed with that email is added:
// proving control of the email proves all of them.

const Body = z.object({
  requestId: z.string().uuid(),
  code: z.string().trim().regex(/^\d{6}$/),
  all: z.boolean().optional().default(false),
});

const WRONG = "That code is wrong or has expired. Check the email or request a new code.";

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const accountEmail = confirmedEmail(user);
  if (!user || !accountEmail) return Response.json({ error: "Please log in again." }, { status: 401 });

  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: "Enter the 6-digit code from the email." }, { status: 400 });
  const { requestId, code, all } = parsed.data;

  // Across all requests: 20 code checks per account per hour
  const limit = await takeAttempt("order-link-verify", user.id, { max: 20, windowMinutes: 60 });
  if (limit.wait) return Response.json({ error: waitMessage(limit.wait) }, { status: 429 });

  const admin = createAdminClient();
  const { data: tries, error: tryError } = await admin.rpc("order_link_try", { p_request: requestId, p_user: user.id });
  if (tryError) {
    console.error("Order link try failed:", tryError.message);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
  const req = (Array.isArray(tries) ? tries[0] : tries) as
    | { order_id: string; code_hash: string; sent_to_email: string; attempts: number }
    | undefined;
  if (!req) return Response.json({ error: WRONG }, { status: 400 });

  if (!sameHash(await linkCodeHash(requestId, code), req.code_hash)) {
    const left = LINK_CODE_MAX_TRIES - req.attempts;
    return Response.json(
      { error: left > 0 ? `That code is wrong. ${left} ${left === 1 ? "try" : "tries"} left.` : "That code is wrong. Request a new code to try again.", dead: left <= 0 },
      { status: 400 },
    );
  }

  // Use the request once
  const { data: used } = await admin
    .from("order_link_requests")
    .update({ used_at: new Date().toISOString() })
    .eq("id", requestId)
    .eq("user_id", user.id)
    .is("used_at", null)
    .select("id")
    .maybeSingle();
  if (!used) return Response.json({ error: WRONG }, { status: 400 });

  let orderIds = [req.order_id];
  if (all) {
    try {
      const rows = await fetchAll<{ id: string }>((from, to) =>
        admin
          .from("orders")
          .select("id")
          .ilike("customer_email", likeExact(req.sent_to_email))
          .order("id")
          .range(from, to),
      );
      orderIds = [...new Set([req.order_id, ...rows.map((r) => r.id)])];
    } catch (err) {
      console.error("Reading orders for that email failed:", err instanceof Error ? err.message : err);
    }
  }

  const { error: linkError } = await admin
    .from("order_account_links")
    .upsert(
      orderIds.map((order_id) => ({ user_id: user.id, order_id, linked_via: "email_code" })),
      { onConflict: "user_id,order_id", ignoreDuplicates: true },
    );
  if (linkError) {
    console.error("Adding orders to an account failed:", linkError.message);
    // Let them try again with the same code
    await admin.from("order_link_requests").update({ used_at: null }).eq("id", requestId);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }

  return Response.json({
    ok: true,
    message: orderIds.length > 1 ? "Orders from that email added to your account." : "Order added to your account.",
  });
}
