import type { SupabaseClient } from "@supabase/supabase-js";
import { thumbnail } from "@/lib/thumbnail";
import { INSTAGRAM_FEATURE_CENTS } from "@/lib/order-totals";
import { isDngTier } from "@/lib/intake/codes";
import { loadCardAmounts, loadRefundFacts, moneyEvents, repaidCents, shippingLineLabel, signedSnapshots, type RefundPanelOrder } from "@/lib/refund-facts";
import type { RefundCardRow } from "@/lib/refund-options";
import { buildCardSheet, type CardSheet, type SheetAudience, type SheetCard } from "@/lib/card-price-sheet";

/** The thumbnail's size in CSS pixels (its longer side) */
const THUMB_PX = 64;

type Event = { id: string; order_id: string; created_at: string; event_type: string; description: string | null; metadata?: unknown };
type ServiceLine = { service_id?: string | null; price_cents?: number | null; quantity?: number | null };

/**
 * The order's per-card breakdown (lib/card-price-sheet.ts), read the way the
 * refund panel reads each card's price (lib/refund-facts.ts), with Supabase
 * only (never Stripe). `given`: rows the page has already read (cards.*,
 * order_services.*, and the order's history when it has all of it). Null when
 * the order has no cards, or its figures can't be read (the page goes on
 * without it).
 */
export async function loadCardSheet(
  admin: SupabaseClient,
  order: RefundPanelOrder & { instagram_feature?: boolean | null; gift_card_discount_cents?: number | null },
  audience: SheetAudience,
  given: { cards?: readonly (SheetCard & RefundCardRow)[]; services?: readonly ServiceLine[]; events?: readonly Event[] } = {},
): Promise<CardSheet | null> {
  try {
    const [cards, services, events, snapshots] = await Promise.all([
      given.cards
        ? Promise.resolve(given.cards)
        : admin.from("cards").select("*").eq("order_id", order.id).then(({ data, error }) => {
          if (error) throw new Error(`cards: ${error.message}`);
          return (data ?? []) as (SheetCard & RefundCardRow)[];
        }),
      given.services
        ? Promise.resolve(given.services)
        : admin.from("order_services").select("service_id, price_cents, quantity").eq("order_id", order.id).then(({ data, error }) => {
          if (error) throw new Error(`service lines: ${error.message}`);
          return (data ?? []) as ServiceLine[];
        }),
      given.events ? Promise.resolve(given.events) : moneyEvents(admin, order.id),
      signedSnapshots(admin, order.id),
    ]);
    if (!cards.length) return null;

    const facts = await loadRefundFacts(admin, order, { events, snapshots });
    // An unpaid order still shows what each card costs (its prices, marked as not paid)
    const unpaid = !["paid", "refunded", "partially_refunded"].includes(order.payment_status ?? "paid");
    // Shared out in a fixed order (by id, as the refund engine reads cards), so the figures never move between visits
    const byId = [...cards].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    // A DO NOT WORK / DNG card with no price of its own is $0, never a share of what the others paid for
    const patch = Object.fromEntries(
      cards.filter((c) => isDngTier(c.tier ?? order.restoration_tier) && c.service_price_cents == null)
        .map((c) => [c.id, { service_price_cents: 0, discount_cents: 0, tax_cents: 0, slab_removal_selected: false, pregrade_selected: false }]),
    );
    const amounts = await loadCardAmounts(admin, { ...order, payment_status: "paid" }, { cards: byId, services, snapshots, events, facts, patch });

    const instagramCents = order.instagram_feature
      ? services.find((l) => l.service_id === "instagram_feature")?.price_cents ?? INSTAGRAM_FEATURE_CENTS
      : 0;
    // Listed as they were added; cards added together (one checkout, one manual order) keep the page's order
    const listed = [...cards].sort((a, b) => (a.created_at ?? "").localeCompare(b.created_at ?? ""));
    const sheet = buildCardSheet({
      audience,
      cards: listed,
      amounts,
      orderTier: order.restoration_tier,
      facts,
      repaidCents: repaidCents(events),
      shippingLabel: shippingLineLabel(order),
      instagramCents,
      giftCardCents: order.gift_card_discount_cents ?? 0,
      unpaid,
    });
    // Small pictures in the cells (Netlify's image CDN), the full photo a tap away
    for (const row of sheet.rows) if (row.image) row.image = { ...row.image, src: thumbnail(row.image.src, THUMB_PX) };
    return sheet;
  } catch (e) {
    console.error(`[card sheet] order ${order.id} not read:`, e instanceof Error ? e.message : e);
    return null;
  }
}
