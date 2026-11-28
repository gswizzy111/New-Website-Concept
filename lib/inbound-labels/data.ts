import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { labelExpiresAt } from "@/lib/label-link";
import { restShippo, type ShippoApi } from "@/lib/inbound-labels/shippo-rest";
import { INBOUND_LABEL_COLUMNS, isMissingInboundLabels, type InboundLabelRow } from "@/lib/inbound-labels/rules";

/** Reading extra inbound labels (server only; no Shippo SDK, so pages and the label link stay light). */

type Admin = SupabaseClient;

/** The order's extra labels, oldest first; `notSetUp` before the migration is applied. */
export async function loadInboundLabels(admin: Admin, orderId: string): Promise<{ ok: true; rows: InboundLabelRow[] } | { ok: false; notSetUp: boolean; error: string }> {
  const { data, error } = await admin.from("inbound_labels").select(INBOUND_LABEL_COLUMNS).eq("order_id", orderId)
    .order("created_at", { ascending: true }).order("id", { ascending: true }).limit(200);
  if (error) return { ok: false, notSetUp: isMissingInboundLabels(error), error: error.message };
  return { ok: true, rows: (data ?? []) as InboundLabelRow[] };
}

/**
 * A working link to an extra label (the permanent link's target): the stored
 * one while it works, else a freshly signed one from Shippo (saved). Null when
 * there's no bought label with that id.
 */
export async function workingExtraLabelUrl(admin: Admin, labelId: string, shippo: ShippoApi = restShippo): Promise<string | null> {
  const { data, error } = await admin.from("inbound_labels").select("id, status, label_url, shippo_transaction_id").eq("id", labelId).maybeSingle();
  if (error || !data) return null;
  const row = data as Pick<InboundLabelRow, "id" | "status" | "label_url" | "shippo_transaction_id">;
  if (row.status !== "purchased" || !row.label_url) return null;
  const expires = labelExpiresAt(row.label_url);
  if (!expires || expires.getTime() > Date.now() + 60 * 60 * 1000 || !row.shippo_transaction_id) return row.label_url;
  const tx = await shippo.getTransaction(row.shippo_transaction_id).catch(() => null);
  const fresh = typeof tx?.label_url === "string" && tx.label_url ? tx.label_url : null;
  if (!fresh) return row.label_url;
  await admin.from("inbound_labels").update({ label_url: fresh }).eq("id", row.id);
  return fresh;
}
