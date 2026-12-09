import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import gyaradosProcessBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosProcessAfter from "@/public/home/gyarados-process-after.jpg";
import mantlePair from "@/public/home/mantle-pair.jpg";

const PATH = "/guides/can-a-creased-card-be-fixed";
const DESCRIPTION =
  "Can a creased Pokémon or sports card be fixed? Which creases restoration can reduce, which it can't, and what it means for grading.";

export const metadata: Metadata = withOg(PATH, {
  title: "Creased Card Repair: Can It Be Fixed? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can a creased Pokémon card be fixed?",
    a: "Often it can be improved. On TCG cards, light to moderate creases can be reduced or eliminated, and deep creases can only be reduced. Creases that run fully through the card can't be fixed.",
  },
  {
    q: "Will the crease be completely gone?",
    a: "Sometimes, on a light or moderate crease. It isn't promised. Every card responds differently and results vary. Restoration reduces damage; it doesn't erase a card's history.",
  },
  {
    q: "Will a grader be able to tell?",
    a: "There is always a risk that a grader detects the work or returns the card as altered. The Card Doc adds no material and only works with what's already on the card, but each grader decides under its own rules what counts as altered.",
  },
  {
    q: "Should I try to get the crease out myself first?",
    a: "Home attempts carry the same risks our Terms list for our own work: new or increased creasing, surface and gloss changes, whitening and warping, and some changes are irreversible. If you're unsure, send a photo for an honest read first.",
  },
  {
    q: "What if my crease can't be improved?",
    a: "Every card is inspected on arrival before work begins. If we can't improve it, we refund the service cost and send it back. You cover shipping both ways.",
  },
];

export default function CreasedCardGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Can a Creased Card Be Fixed?"
      title="Can a Creased Card Be Fixed?"
      headline="Can a Creased Pokémon Card Be Fixed? What Crease Repair Can and Can't Do"
      description={DESCRIPTION}
      lead="Sometimes, and only up to a point. Many creases on Pokémon and sports cards can be reduced, and light ones can sometimes disappear. On TCG cards, deep creases can only be made less visible, and a crease that runs fully through the card can't be fixed. Here is the honest version."
      photos={[
        { src: gyaradosProcessBefore, alt: "A Gold Star Gyarados card before restoration, creased along the top and dull across the holo", caption: "Gold Star Gyarados, before" },
        { src: gyaradosProcessAfter, alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright", caption: "The same card, after restoration" },
        { src: mantlePair, alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove", caption: "Fine lines are still visible up close: restoration reduces damage, it doesn't erase a card's history." },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>The short answer</h2>
      <p>Crease reduction helps the card&apos;s fibers settle back into place. It can&apos;t put back paper, ink or foil that is gone. So whether your card can be fixed depends on how deep the crease goes.</p>

      <h2>Creases that can be reduced</h2>
      <p>On TCG cards (Pokémon, One Piece, Magic, Yu-Gi-Oh! and others), The Card Doc&apos;s list is specific:</p>
      <ul>
        <li><strong>Light to moderate creases:</strong> reduced or eliminated.</li>
        <li><strong>Deep creases:</strong> only reduced. Expect the crease to be less visible, not gone.</li>
      </ul>
      <p>Creases are also on the list of what we can work on for sports cards, along with minor bends, which are reduced with humidity work. The same lists include dents and dimples, edge and corner lifts, and water damage and warping.</p>
      <p>The Gold Star Gyarados shown here had a crease along the top. After restoration, the crease is gone and the holo is bright. That is a good result, and not every card gets one.</p>

      <h2>Creases that can&apos;t be fixed</h2>
      <ul>
        <li><strong>Creases that run fully through the card.</strong> These are on the can&apos;t-fix list for TCG cards.</li>
        <li><strong>Damage where material is gone or layers have split.</strong> Chipping where material is gone, tears and delamination can&apos;t be fixed, and neither can whitening.</li>
      </ul>
      <p>Restoration works with what is already there. The Card Doc never recolors or repaints, applies adhesives, or adds or replaces material. Where material is gone, there is nothing to put back. The full list is on <Link href="/what-we-can-fix">What We Can Fix</Link>.</p>

      <h2>How crease reduction works</h2>
      <p>There is no single trick. Methods are chosen card by card: controlled humidity treatment, measured moisture that helps the card&apos;s fibers settle back into place; precision heat pressing, heat and pressure applied with care to flatten and settle the card; and precision tool work. A card goes through gentle rounds of humidity, tool work, pressing and resting in clamps, and several rounds are normal. Every restoration at The Card Doc finishes with full prep.</p>

      <h2>Results vary</h2>
      <p>Every card responds differently. Results vary, and restoration is never risk-free. On the Mickey Mantle shown here, the cracking across the face, cap and jersey was reduced, but fine lines are still visible up close. Restoration reduces damage. It doesn&apos;t erase a card&apos;s history.</p>
      <p>Our <Link href="/terms">Terms of Service</Link> are plain about the risk: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value. Some cards can&apos;t be improved at all.</p>

      <h2>Creases and grading</h2>
      <p>If the goal is a graded slab, know this before you send anything:</p>
      <ul>
        <li><strong>Graders decide for themselves.</strong> There is always a risk that a grader such as PSA detects the work or returns the card as altered. Each grader makes its own call under its own rules.</li>
        <li><strong>No grade is guaranteed.</strong> Nobody can honestly promise a PSA 10 or any specific grade.</li>
      </ul>
      <p>If a card does come back altered, the fallback is to crack it out and sell it raw, telling the buyer it was restored. It&apos;s still in better condition than when it was sent in. If a card is only for your personal collection, say so in your order notes so we know which techniques are on the table.</p>

      <h2>Why not fix it at home?</h2>
      <p>Home attempts carry the same risks. The Terms list what working on a card can cause: new or increased creasing, surface and gloss changes, whitening, warping, and in rare cases a card that is substantially worse. If you&apos;re unsure, ask before you touch it.</p>

      <h2>Ask first, free</h2>
      <p>DM a photo of the front, back and close-ups of the crease to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read before you spend anything. Pricing is based on the card&apos;s declared value and the tier&apos;s turnaround, never on how damaged it is. Every card is inspected on arrival, and if we can&apos;t improve it, we refund the service cost and ship it back (you cover shipping both ways).</p>
      <p>For the bigger picture, read the <Link href="/guides/card-restoration">card restoration guide</Link>, then see current tiers on the <Link href="/tier-selection">card restoration page</Link>.</p>
    </GuidePage>
  );
}
