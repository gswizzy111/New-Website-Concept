import { getLiveTiers } from "@/lib/live-tiers";
import { createAdminClient } from "@/lib/supabase/admin";
import { shipTogetherReady } from "@/lib/return-ship-mode";
import { instagramUpdatesEnabled } from "@/lib/instagram/config";
import { OrderBuilderClient } from "./order-builder-client";
import type { Service } from "@/lib/types";
import type { RestorationTierId } from "@/lib/restoration-tiers";

/**
 * The restoration order builder (/order and /restoration). Loads the tiers
 * with the admin's names and prices (restoration_settings), so every price
 * shown is the one the checkout charges, and whether cards on 2+ tiers can be
 * sent back together (only once orders.return_ship_mode exists to record it).
 */
export async function OrderBuilder({ services, selectedTier }: { services: Service[]; selectedTier?: RestorationTierId }) {
  const [tiers, shipTogether] = await Promise.all([getLiveTiers(), shipTogetherReady(createAdminClient())]);
  return <OrderBuilderClient services={services} selectedTier={selectedTier} tiers={tiers} shipTogether={shipTogether} instagramUpdates={instagramUpdatesEnabled()} />;
}
