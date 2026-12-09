import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import charmanderPair from "@/public/home/charmander-pair.jpg";
import mantlePair from "@/public/home/mantle-pair.jpg";

const PATH = "/guides/water-damaged-cards";
const DESCRIPTION =
  "Can water-damaged or warped cards be fixed? Water damage and warping are on The Card Doc's can list. On TCG cards, delamination, fading and tears are not.";

export const metadata: Metadata = withOg(PATH, {
  title: "Can Water-Damaged or Warped Cards Be Fixed? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charmanderPair,
  alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can a warped card be flattened?",
    a: "Warping is on the list of things The Card Doc can work on, for sports cards and TCG cards. Methods such as controlled humidity treatment and precision heat pressing are chosen card by card. Results vary, and every card responds differently.",
  },
  {
    q: "Can water stains be removed?",
    a: "On sports cards, minor stains are on the can list only if the stain is on the surface. A stain below the surface isn't. Send photos first for an honest read.",
  },
  {
    q: "Can you fix a card whose layers have separated?",
    a: "No. Delamination is on the can't-fix list for TCG cards, along with tears and fading.",
  },
  {
    q: "What if my card can't be improved?",
    a: "Every card is inspected on arrival to make that call before work begins. If we can't improve it, we refund the service cost and send it back. You cover shipping both ways.",
  },
];

export default function WaterDamageGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Water Damage & Warping"
      title="Can Water-Damaged or Warped Cards Be Fixed?"
      headline="Can Water-Damaged or Warped Cards Be Fixed? What Restoration Can Do"
      description={DESCRIPTION}
      lead="Water damage and warping are on The Card Doc's list of things we can work on, for both sports cards and TCG cards. How far a card comes back depends on the card, and results vary. Some damage a card can have alongside it, such as delamination, fading, tears or stains below the surface, is on the can't-fix list."
      photos={[
        {
          src: charmanderPair,
          alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration",
          caption: "Base Set Charmander, worn and bent, before and after",
        },
        {
          src: mantlePair,
          alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
          caption: "Mickey Mantle, before and after. Fine lines are still visible up close.",
        },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>What the lists say</h2>
      <p>Here is what the <Link href="/what-we-can-fix">What We Can Fix</Link> page says about water damage and the problems that sit close to it:</p>
      <ul>
        <li><strong>Sports cards, can work on:</strong> water damage and warping; minor bends, reduced with humidity work; minor stains, only if the stain is on the surface.</li>
        <li><strong>TCG cards, can work on:</strong> water damage and warping, and surface cleaning of dirt, dust, grime, fingerprints and residue.</li>
        <li><strong>TCG cards, can&apos;t fix:</strong> tears, delamination and fading.</li>
      </ul>

      <h2>How the work is done</h2>
      <p>Restoration is not one technique. Methods are chosen card by card, and not every card needs every one. For water damage and warping, two of them matter most:</p>
      <ul>
        <li><strong>Controlled humidity treatment:</strong> measured moisture that helps the card&apos;s fibers settle back into place.</li>
        <li><strong>Precision heat pressing:</strong> heat and pressure, applied with care, to flatten and settle the card.</li>
      </ul>
      <p>In practice, a card goes through gentle rounds of humidity, tool work, pressing and resting in clamps, and several rounds are normal. Every restoration at The Card Doc finishes with full prep.</p>

      <h2>What restoration can&apos;t undo</h2>
      <p>Restoration works with what is already on the card. It can&apos;t put back paper, ink or foil that has worn away, and The Card Doc never recolors or repaints a card, applies adhesives, or adds or replaces material. That is why delamination, fading and tears stay on the can&apos;t-fix list, and why a stain only qualifies if it&apos;s on the surface.</p>
      <p>Restoration reduces damage. It doesn&apos;t erase a card&apos;s history. On the Mickey Mantle shown here, the cracking across the face, cap and jersey was reduced, but fine lines are still visible up close.</p>

      <h2>When prep is enough</h2>
      <p>If a card sits flat and what&apos;s left is surface dirt, film or residue, a surface clean may be all it needs. That&apos;s <Link href="/prep">PSA prep</Link>: a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative. If a card booked for restoration only needs a clean, we downgrade it to Prep so you don&apos;t overpay.</p>

      <h2>Restoration and grading</h2>
      <p>Every card responds differently. Results vary, and restoration is never risk-free. Our <Link href="/terms">Terms of Service</Link> spell it out: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.</p>
      <p>If you plan to grade the card, graders decide for themselves what counts as altered, each under its own rules. There is always a risk that a grader detects restoration or returns a card as altered, and no grade is ever guaranteed. If a card is only for your personal collection, say so in your order notes so we know which techniques are on the table.</p>

      <h2>Before you order</h2>
      <p>DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for a free, honest read. Pricing is based on the card&apos;s declared value and the tier&apos;s turnaround, never on how damaged it is. See current tiers on the <Link href="/tier-selection">card restoration page</Link>, or read the <Link href="/guides/card-restoration">card restoration guide</Link>.</p>
    </GuidePage>
  );
}
