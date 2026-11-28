import { processSmsOutbox } from "@/lib/sms/outbox";
import { PREVIEW_MODE } from "@/lib/preview";

// Runs every 5 minutes via netlify/functions/cron-sms-send.mjs. Sends the
// texts that are due (lib/sms/outbox.ts): order update texts queued by the
// orders trigger, and waitlist texts held for texting hours. Each text is
// claimed before it's sent, so two runs at once never send one twice; one
// run sends at most 50 and stops taking new ones after about 8 seconds (the
// rest go at the next run). Until Telnyx is set up it does nothing and says
// { notSetUp: true }.
export async function GET(request: Request) {
  const authHeader = request.headers.get("authorization");
  // As the other cron routes, plus: no secret set means no access
  if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Preview deploys send and write nothing
  if (PREVIEW_MODE) {
    return Response.json({ preview: true, sent: 0, skipped: true });
  }

  try {
    const result = await processSmsOutbox({ limit: 50, budgetMs: 8_000 });
    console.log("[cron/sms-send]", JSON.stringify(result));
    return Response.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[cron/sms-send] failed:", message);
    return Response.json({ error: message }, { status: 500 });
  }
}
