// Netlify scheduled function: every 5 minutes, runs app/api/cron/dropoff-reminders:
// expires online-pay drop-off requests whose order stayed unpaid past the
// checkout window (frees the slot), and sends the 30-minute reminder (email,
// and a text with consent, with the exact address) to approved drop-off
// appointments. Each reminder is claimed before it's sent, so it goes once.
// Runs on the published production deploy only.
//
// It waits at most 20 seconds and always ends normally, like cron-sms-send:
// the site finishes the run on its own either way and logs
// "[cron/dropoff-reminders] {result}" in the site's function log.
const WAIT_MS = 20000;

export default async function cronDropoffReminders(req, context) {
  try {
    const res = await fetch(`${context.site.url}/api/cron/dropoff-reminders`, {
      headers: { authorization: `Bearer ${Netlify.env.get("CRON_SECRET")}` },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const body = await res.text();
    if (res.ok) console.log(`[cron-dropoff-reminders] ${res.status} ${body}`);
    else console.error(`[cron-dropoff-reminders] ${res.status} ${body}`);
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      console.log(`[cron-dropoff-reminders] started; still running after ${WAIT_MS / 1000}s, the result is in the site's function log`);
    } else {
      console.error("[cron-dropoff-reminders] could not reach the site:", err);
    }
  }
}

export const config = { schedule: "*/5 * * * *" };
