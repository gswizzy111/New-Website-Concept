// Netlify scheduled function: every 5 minutes, sends the text messages that
// are due (app/api/cron/sms-send, processSmsOutbox() in lib/sms/outbox.ts):
// order update texts (confirmed, received, each step, finished, shipped
// back; automatic for orders with a US phone, until the customer replies
// STOP), waitlist confirmations and waitlist texts held for texting hours.
// Texts go out only
// 9:00-20:00 in the customer's time zone; the rest wait in the queue. Does
// nothing until Telnyx is set up (TELNYX_API_KEY, TELNYX_FROM_NUMBER). Runs
// on the published production deploy only.
//
// It waits at most 20 seconds and always ends normally, like
// cron-refund-sync: the site finishes the run on its own either way (a text
// is claimed before it's sent, so it never goes twice) and logs
// "[cron/sms-send] {result}" in the site's function log.
const WAIT_MS = 20000;

export default async function cronSmsSend(req, context) {
  try {
    const res = await fetch(`${context.site.url}/api/cron/sms-send`, {
      headers: { authorization: `Bearer ${Netlify.env.get("CRON_SECRET")}` },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const body = await res.text();
    if (res.ok) console.log(`[cron-sms-send] ${res.status} ${body}`);
    else console.error(`[cron-sms-send] ${res.status} ${body}`);
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      console.log(`[cron-sms-send] started; still running after ${WAIT_MS / 1000}s, the result is in the site's function log`);
    } else {
      console.error("[cron-sms-send] could not reach the site:", err);
    }
  }
}

export const config = { schedule: "*/5 * * * *" };
