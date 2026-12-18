import { createAdminClient } from "@/lib/supabase/admin";

const STATUS_WORDS: Record<string, string> = {
  queued: "waiting to send",
  sending: "sending",
  sent: "sent",
  skipped: "skipped",
  window_closed: "not delivered (no DM from them in 24 hours)",
  failed: "failed",
};

/**
 * The order's Instagram username (from checkout) and whether DM updates are
 * on for it: linked once the customer DMs UPDATES (docs/instagram-updates.md).
 */
export async function InstagramOrderLine({ orderId, handle }: { orderId: string; handle: string | null }) {
  if (!handle) return null;
  const admin = createAdminClient();
  const [{ count: links }, { data: last }] = await Promise.all([
    admin.from("instagram_order_links").select("order_id", { count: "exact", head: true }).eq("order_id", orderId),
    admin
      .from("instagram_messages")
      .select("kind, step, status, sent_at, created_at")
      .eq("order_id", orderId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  return (
    <p className="mt-3 text-sm text-muted-foreground">
      Instagram:{" "}
      <a
        href={`https://www.instagram.com/${handle}`}
        target="_blank"
        rel="noopener noreferrer"
        className="font-semibold text-foreground underline underline-offset-2"
      >
        @{handle}
      </a>
      {" · "}
      {links ? "DM updates on" : "DM updates off until they DM UPDATES"}
      {last && (
        <>
          {" · "}
          Last DM: {last.kind === "progress" && last.step ? last.step : last.kind}, {STATUS_WORDS[last.status] ?? last.status}{" "}
          {new Date(last.sent_at ?? last.created_at).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}
        </>
      )}
    </p>
  );
}
