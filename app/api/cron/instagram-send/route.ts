import { processInstagramOutbox } from "@/lib/instagram/outbox";
import { PREVIEW_MODE } from "@/lib/preview";

// Runs every 5 minutes via netlify/functions/cron-instagram-send.mjs. Sends
// the Instagram DMs that are due (lib/instagram/outbox.ts): order updates for
// customers who linked their Instagram by DMing UPDATES
// (docs/instagram-updates.md). Until MANYCHAT_API_KEY is set it does nothing
// and says { notSetUp: true }.
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (PREVIEW_MODE) {
    return Response.json({ preview: true, sent: 0, skipped: true });
  }
  try {
    const result = await processInstagramOutbox({ limit: 40, budgetMs: 8_000 });
    console.log("[cron/instagram-send]", JSON.stringify(result));
    return Response.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/instagram-send] failed:", message);
    return Response.json({ error: message }, { status: 500 });
  }
}
