import { DNG_TIER, DNG_TIER_NAME, isDngTier } from "@/lib/intake/codes";
import { DNG_BADGE_CLASSES } from "@/lib/intake/no-work";

/**
 * The card tiers staff pick from (pure: safe in client components and tests):
 * PSA Prep, the restoration tiers, then DO NOT WORK / DNG, always last (owner,
 * Nov 29 2026: "When I am picking or switching tiers can we have one that says
 * "DO NOT WORK/DNG" and costs $0"). Staff only: the customer checkouts, the
 * public price lists and restoration_settings never have 'dng' (their own
 * allow-lists leave it out; tests/intake/dng-pick-public.test.ts).
 *
 * Used by the receiving workspace's tier select and Add card form
 * (app/admin/receiving/[orderId]), POST /api/admin/intake/orders/[orderId]/add-card
 * and the Create Manual Order form and route (app/admin/orders/new,
 * /api/admin/orders). The order page's switch is
 * app/admin/orders/[id]/tier-switcher.tsx; PATCH /api/admin/cards/[id]/tier
 * accepts what TIER_CHANGE_TIERS (lib/intake/retier.ts) lists, DNG included.
 */
export const STAFF_CARD_TIERS = ["prep", "regular", "expedited", "premium", "ultra_premium", "elite", "fast_pass", DNG_TIER] as const;
export type StaffCardTier = (typeof STAFF_CARD_TIERS)[number];

/** The receiving pages' tier options, in STAFF_CARD_TIERS order (DNG last). */
export const STAFF_TIER_OPTIONS: readonly { value: StaffCardTier; label: string }[] = [
  { value: "prep", label: "Prep" },
  { value: "regular", label: "Bronze restoration" },
  { value: "expedited", label: "Silver restoration" },
  { value: "premium", label: "Gold restoration" },
  { value: "ultra_premium", label: "Platinum restoration" },
  { value: "elite", label: "Diamond restoration" },
  { value: "fast_pass", label: "Fast Pass restoration" },
  { value: DNG_TIER, label: DNG_TIER_NAME },
];

/** A DO NOT WORK / DNG card costs nothing, wherever staff price it. */
export const DNG_CARD_CENTS = 0;

/**
 * The DNG <option>'s colours, white on red (browsers that colour options show
 * them in the open list; every browser shows the select itself in the badge
 * colours once DNG is picked: dngSelectClasses).
 */
export const DNG_OPTION_CLASSES = "bg-red-700 text-white font-black";

/**
 * A tier select's colours when it shows DO NOT WORK / DNG (the badge's: white
 * on red, black ring, DNG_BADGE_CLASSES), else "" (the select keeps its own).
 */
export function dngSelectClasses(tier: string | null | undefined): string {
  return isDngTier(tier) ? `${DNG_BADGE_CLASSES} font-black` : "";
}
