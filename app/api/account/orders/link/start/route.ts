import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { likeExact } from "@/lib/like-exact";
import { takeAttempt, waitMessage } from "@/lib/attempt-limit";
import {
  LINK_CODE_MINUTES,
  confirmedEmail,
  linkCodeHash,
  newLinkCode,
  orderNumberCandidates,
  sendLinkCodeEmail,
} from "@/lib/order-account-links";

// "Add a past order", step 1 (lib/order-account-links.ts): order number +
// the email used on it. The answer is the same whether or not they match, so
// nobody can find out which orders or emails exist. Only when the email is
// the account's own (nothing to leak) do we say the order is already there.

const Body = z.object({
  orderNumber: z.string().trim().min(1).max(60),
  email: z.string().trim().toLowerCase().email().max(320),
});

const SENT = "If that order matches, we sent a 6-digit code to that email.";

export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const accountEmail = confirmedEmail(user);
  if (!user || !accountEmail) return Response.json({ error: "Please log in again." }, { status: 401 });

  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: "Enter the order number and the email used on that order." }, { status: 400 });
  const { orderNumber, email } = parsed.data;

  // 5 code requests per account per hour, 3 codes per order email per hour
  const perUser = await takeAttempt("order-link-start", user.id, { max: 5, windowMinutes: 60 });
  if (perUser.wait) return Response.json({ error: waitMessage(perUser.wait) }, { status: 429 });
  const perEmail = await takeAttempt("order-link-email", email, { max: 3, windowMinutes: 60 });
  if (perEmail.wait) return Response.json({ error: waitMessage(perEmail.wait) }, { status: 429 });

  // Every answer carries a request id; when nothing matched it is a random one
  // that no code will ever fit, so a match can't be told from a miss.
  const requestId = crypto.randomUUID();
  const generic = () => Response.json({ ok: true, requestId, message: SENT });

  const admin = createAdminClient();
  let order: { id: string; order_number: string | number; customer_email: string | null } | null = null;
  for (const candidate of orderNumberCandidates(orderNumber)) {
    const { data } = await admin
      .from("orders")
      .select("id, order_number, customer_email")
      .eq("order_number", candidate)
      .ilike("customer_email", likeExact(email))
      .maybeSingle();
    if (data) { order = data; break; }
  }
  if (!order?.customer_email) return generic();

  // Their own email: the order is already in the account
  if (email === accountEmail) {
    return Response.json({ ok: true, already: true, message: "That order is already in your account." });
  }
  // Already added by this account (only they could have proved this email)
  const { data: existing } = await admin
    .from("order_account_links")
    .select("id")
    .eq("user_id", user.id)
    .eq("order_id", order.id)
    .maybeSingle();
  if (existing) {
    return Response.json({ ok: true, already: true, message: "You already added that order to your account." });
  }

  // A new code retires this account's earlier open codes for the order
  await admin
    .from("order_link_requests")
    .update({ expires_at: new Date().toISOString() })
    .eq("user_id", user.id)
    .eq("order_id", order.id)
    .is("used_at", null);

  const code = newLinkCode();
  const sentTo = order.customer_email.trim().toLowerCase();
  const { error: insertError } = await admin.from("order_link_requests").insert({
    id: requestId,
    user_id: user.id,
    order_id: order.id,
    code_hash: await linkCodeHash(requestId, code),
    sent_to_email: sentTo,
    expires_at: new Date(Date.now() + LINK_CODE_MINUTES * 60_000).toISOString(),
  });
  if (insertError) {
    console.error("Saving an order link request failed:", insertError.message);
    return generic();
  }

  const sent = await sendLinkCodeEmail(sentTo, order.order_number, code);
  if (!sent) {
    // Nothing went out: give the email's attempt back and retire the request
    await perEmail.release();
    await admin.from("order_link_requests").update({ expires_at: new Date().toISOString() }).eq("id", requestId);
  }
  return generic();
}
