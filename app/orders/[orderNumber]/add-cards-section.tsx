import { getLiveTiers } from "@/lib/live-tiers";
import type { RestorationTierId } from "@/lib/restoration-tiers";
import { createAdminClient } from "@/lib/supabase/admin";
import { addCardsReturnShipping, type AddCardsOrder } from "@/lib/add-cards-shipping";
import { AddCardsForm } from "./add-cards-form";

interface Props {
  orderNumber: string;
  customerEmail: string;
  tier: RestorationTierId;
  /** Cards already on the order (with the added ones, it sets the bulk percent) */
  cardsOnOrder: number;
  /** The order, for the package back that cards on a new tier pay for */
  order: AddCardsOrder;
  /** The tier of each card already on the order */
  cardTiers: { tier: string | null }[];
}

/**
 * Add more cards to an order before it arrives, at the order's tier price as
 * the admin set it (restoration_settings), the price the add-cards route
 * charges. Orders without a restoration tier (prep) can't add cards here.
 * Cards on a tier the order has no cards on yet also pay for their own
 * package back, as the route charges it (lib/add-cards-shipping.ts).
 */
export async function AddCardsSection({ orderNumber, customerEmail, tier, cardsOnOrder, order, cardTiers }: Props) {
  const tierInfo = (await getLiveTiers()).find((t) => t.id === tier);
  if (!tierInfo) return null;
  const returnShipping = await addCardsReturnShipping(createAdminClient(), order, tier, cardTiers);
  if ("error" in returnShipping) {
    console.error(`Add cards (${orderNumber}): ${returnShipping.error}`);
    return null;
  }
  return (
    <AddCardsForm
      orderNumber={orderNumber}
      customerEmail={customerEmail}
      tierInfo={tierInfo}
      cardsOnOrder={cardsOnOrder}
      returnShippingCents={returnShipping.cents}
    />
  );
}
