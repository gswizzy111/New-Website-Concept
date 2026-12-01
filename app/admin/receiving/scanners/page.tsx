import type { Metadata } from "next";
import { AdminLink } from "@/components/admin-ui/admin-link";
import { getAdminSession, requireAdmin } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { nyDateTime } from "@/lib/intake/tracking-format";
import { SCANNERS_NOTICE, loadAdminUsernames, loadScannerRows } from "@/lib/intake/scanners-server";
import { AddScannerForm, ScannerItem, type ScannerItemData } from "./scanners-client";

/**
 * Scanners (owner, Dec 1 2026: "I want to basicly assign each scanner to a
 * user ... and then not be able to switch around"; "each scanner now has a
 * prefix to it. can I assign them to users on the website"). Each handheld
 * scanner types its own prefix before every scan; here the admin adds a
 * scanner by scanning any label with it (the prefix is read from the scan),
 * gives it to a login (or to no one: anyone may use it), renames it, switches
 * it off or removes it, and sees its last scan. The Scan page refuses a
 * scanner that belongs to another login or is switched off, and the server
 * checks again (lib/intake/scanners.ts, lib/intake/scanners-server.ts).
 * Full admins only (middleware keeps accountants and support out; writes go
 * through /api/admin/scanners, full admins only).
 */

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Scanners | Receiving", robots: { index: false } };

export default async function ScannersPage() {
  await requireAdmin();
  const admin = createAdminClient();
  const [read, logins, session] = await Promise.all([loadScannerRows(admin), loadAdminUsernames(admin), getAdminSession()]);
  const items: ScannerItemData[] = read.rows.map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    assignedUsername: r.assigned_username,
    active: r.active !== false,
    lastScan: r.last_scan_at ? `${nyDateTime(r.last_scan_at)}${r.last_scan_by ? ` by ${r.last_scan_by}` : ""}` : null,
    added: r.created_at ? `Added ${nyDateTime(r.created_at)}${r.created_by ? ` by ${r.created_by}` : ""}` : null,
  }));
  const panel = "bg-white rounded-xl border border-border p-4 sm:p-6";

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <AdminLink href="/admin/receiving" className="text-sm font-bold text-primary hover:underline min-h-11 inline-flex items-center">
        Back to Receiving
      </AdminLink>
      <h1 className="font-heading font-black text-3xl text-foreground mt-1">Scanners</h1>
      <p className="text-sm text-muted-foreground mt-1">
        Each scanner types its own prefix before every scan. Give a scanner to a login and only that login can scan with it. A scanner given to no one works for everyone.
      </p>

      {!read.available && (
        <p role="status" className="mt-5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">{SCANNERS_NOTICE}</p>
      )}
      {read.error && (
        <p role="alert" className="mt-5 rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">The scanners couldn&apos;t load: {read.error}</p>
      )}

      <div className="mt-6 flex flex-col gap-6">
        {read.available && (
          <section aria-labelledby="add-scanner-h" className={panel} data-add-scanner>
            <h2 id="add-scanner-h" className="font-heading font-black text-lg text-foreground">Add a scanner</h2>
            <p className="text-sm text-muted-foreground mt-1 mb-5">Name it, then scan any of our labels with it. The page reads the scanner&apos;s prefix from the scan.</p>
            <AddScannerForm logins={logins} me={session?.username ?? null} count={items.length} />
          </section>
        )}

        <section aria-labelledby="scanners-h">
          <h2 id="scanners-h" className="font-heading font-black text-lg text-foreground">
            {items.length ? `${items.length} scanner${items.length === 1 ? "" : "s"}` : "Scanners"}
          </h2>
          {items.length ? (
            <ul className="mt-3 flex flex-col gap-3" data-scanner-list>
              {items.map((s) => <ScannerItem key={s.id} scanner={s} logins={logins} />)}
            </ul>
          ) : (
            <p className="mt-3 bg-white rounded-xl border border-border p-5 text-sm text-muted-foreground">
              No scanners yet. Until one is added, every scanner works for every login, as before.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
