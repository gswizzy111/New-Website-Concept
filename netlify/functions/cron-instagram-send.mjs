// Netlify scheduled function: every 5 minutes, sends the Instagram DMs that
// are due (app/api/cron/instagram-send, processInstagramOutbox() in
// lib/instagram/outbox.ts): order updates (cards received, each step, done,
// shipped back) for customers who DMed UPDATES to the shop's Instagram
// (docs/instagram-updates.md). Instagram takes them only within 24 hours of
// the customer's last message. Does nothing until MANYCHAT_API_KEY is set.
// Runs on the published production deploy only.
//
// It waits at most 20 seconds and always ends normally, like
// cron-refund-sync: the site finishes the run on its own either way (a DM
// is claimed before it's sent, so it never goes twice) and logs
// "[cron/instagram-send] {result}" in the site's function log.
const WAIT_MS = 20000;

export default async function cronInstagramSend(req, context) {
  try {
    const res = await fetch(`${context.site.url}/api/cron/instagram-send`, {
      headers: { authorization: `Bearer ${Netlify.env.get("CRON_SECRET")}` },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const body = await res.text();
    if (res.ok) console.log(`[cron-instagram-send] ${res.status} ${body}`);
    else console.error(`[cron-instagram-send] ${res.status} ${body}`);
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      console.log(`[cron-instagram-send] started; still running after ${WAIT_MS / 1000}s, the result is in the site's function log`);
    } else {
      console.error("[cron-instagram-send] could not reach the site:", err);
    }
  }
}

export const config = { schedule: "*/5 * * * *" };
