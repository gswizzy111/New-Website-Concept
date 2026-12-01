import type { Metadata } from "next";
import { getAdminSession, requireAdmin } from "@/lib/admin-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { loadScanners } from "@/lib/intake/scanners-server";
import { isLocationCode, normalizeCode } from "@/lib/intake/codes";
import { ScanApp } from "@/components/intake/scan/scan-app";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Scan", robots: { index: false } };

type Params = { loc?: string | string[]; mode?: string | string[] };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/**
 * The Scan page: a handheld scanner (the Eyoyo paired with the phone as a
 * Bluetooth keyboard) reads slot, bag, order and desk QR labels, one after
 * another (components/intake/scan); there is no camera on the page, and a
 * code can be typed ("Type a code instead"). Full admins only. ?loc=<slot
 * code> opens on that slot (a slot's QR opened from any phone's own camera
 * app lands here through /q/<CODE>); ?mode=ship starts in ship check. The
 * URL never carries anything about a customer. The registered scanners and
 * the signed-in username come with the page (lib/intake/scanners.ts): a
 * scanner's prefix comes off each scan, and one given to another login is
 * refused (none before the scanners update: scanning as before).
 */
export default async function ScanPage({ searchParams }: { searchParams: Promise<Params> }) {
  await requireAdmin();
  const [sp, scanners, session] = await Promise.all([searchParams, loadScanners(createAdminClient()), getAdminSession()]);
  const loc = normalizeCode(first(sp.loc));
  return (
    <ScanApp
      initialLoc={loc && isLocationCode(loc) ? loc : null}
      initialShip={first(sp.mode) === "ship"}
      scanners={scanners}
      me={session?.username ?? null}
    />
  );
}
