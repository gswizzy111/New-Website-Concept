// Netlify scheduled function: every 30 minutes, starts the ship queue's
// tracking check (app/api/cron/sync-shipped): return labels bought and not
// marked shipped are marked shipped (with the customer's shipped email, once)
// as soon as Shippo's tracking shows the carrier scanned them. Runs on the
// published production deploy only.
//
// Like cron-sync-delivered, it waits at most 8 seconds and always ends
// normally: the site finishes the check on its own either way (a closed
// connection doesn't stop it, and a second run never marks a label twice or
// sends a second email) and logs "[cron/sync-shipped] {result}" in the site's
// function log.
const WAIT_MS = 8000;

export default async function cronSyncShipped(req, context) {
  try {
    const res = await fetch(`${context.site.url}/api/cron/sync-shipped`, {
      headers: { authorization: `Bearer ${Netlify.env.get("CRON_SECRET")}` },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    const body = await res.text();
    if (res.ok) console.log(`[cron-sync-shipped] ${res.status} ${body}`);
    else console.error(`[cron-sync-shipped] ${res.status} ${body}`);
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError") {
      console.log(`[cron-sync-shipped] started; still running after ${WAIT_MS / 1000}s, the result is in the site's function log`);
    } else {
      console.error("[cron-sync-shipped] could not reach the site:", err);
    }
  }
}

export const config = { schedule: "*/30 * * * *" };
