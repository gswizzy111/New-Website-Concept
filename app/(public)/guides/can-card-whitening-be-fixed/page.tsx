import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import garchomp from "@/public/home/garchomp.jpg";
import prepBulbasaur from "@/public/home/prep-bulbasaur-delta.jpg";

const PATH = "/guides/can-card-whitening-be-fixed";
const DESCRIPTION =
  "Can card whitening be fixed? No. Whitening is on The Card Doc's can't-fix list for sports and TCG cards. Here's why, and what to do instead.";

export const metadata: Metadata = withOg(PATH, {
  title: "Can Card Whitening Be Fixed? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: garchomp,
  alt: "A Garchomp holo Pokémon card corner, before and after restoration",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can whitening on the back of a card be fixed?",
    a: "No. The Card Doc's lists don't split whitening by side: it is on the can't-fix list for both sports cards and TCG cards.",
  },
  {
    q: "Will prep or cleaning remove whitening?",
    a: "No. Prep is a surface clean and full inspection that gets a card submission-ready for grading. It doesn't change the card's physical condition, so the whitening stays.",
  },
  {
    q: "Can you fix a lifted corner on a card that also has whitening?",
    a: "Edge lifts and corner lifts are on the list of things The Card Doc can work on. Whitening is not. Restoration can work on the lift, and the whitening stays. Send photos first for an honest read.",
  },
  {
    q: "Is there any way to cover up whitening?",
    a: "Not here. The Card Doc never recolors or repaints a card, and never adds or replaces material.",
  },
];

export default function WhiteningGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Card Whitening"
      title="Can Card Whitening Be Fixed?"
      headline="Can Card Whitening Be Fixed? What Restoration Can and Can't Do"
      description={DESCRIPTION}
      lead="No. Restoration can't fix whitening, and it's on The Card Doc's can't-fix list for both sports cards and TCG cards. What you can do is get the rest of the card ready before it's graded, fix any other damage that is on the list, and know what the whitening means going in."
      photos={[
        {
          src: garchomp,
          alt: "A Garchomp holo Pokémon card corner, before and after restoration",
          caption: "A corner lift, before and after. Lifts can be worked on; whitening can't.",
        },
        {
          src: prepBulbasaur,
          alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it",
          caption: "A card in prep: a surface clean and full inspection before grading.",
        },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>Why whitening can&apos;t be fixed</h2>
      <p>On the <Link href="/what-we-can-fix">What We Can Fix</Link> page, whitening sits on the can&apos;t-fix side for every card type:</p>
      <ul>
        <li><strong>Sports cards:</strong> whitening and silvering, including edge and corner whitening. Corner dings and corner wear, and edge wear and edge chipping, are on the same list.</li>
        <li><strong>TCG cards</strong> (Pokémon, One Piece, Magic, Yu-Gi-Oh! and others): whitening, and chipping where material is gone.</li>
      </ul>
      <p>Restoration works with what is already on the card. It can&apos;t put back paper, ink or foil that has worn away. The Card Doc never recolors or repaints a card, never applies adhesives, and never adds or replaces material. Whitening shows up where a card&apos;s edges and corners have worn, and wear is one of the things restoration can&apos;t reverse.</p>

      <h2>A lift is not the same as wear</h2>
      <p>A lifted edge or corner can look like damage of the same kind, but it isn&apos;t. Edge lifts and corner lifts are on the list of things The Card Doc can work on, using fine hand tools. The sports card list puts it plainly: edge lifts and corner lifts, not wear.</p>
      <p>If a corner has lifted, it may be a candidate. If it has worn white, it isn&apos;t. Not sure which you have? DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read before you spend anything. It&apos;s free.</p>

      <h2>What to do with a card that has whitening</h2>
      <p>Whitening doesn&apos;t have to end your plans for a card. A few honest options:</p>
      <ul>
        <li><strong>Prep it and grade it as it is.</strong> Prep is a surface clean and full inspection that gets a card submission-ready for grading. It won&apos;t change the whitening, but it keeps fingerprints, oils, dirt and grime from being another reason the card falls short. See <Link href="/prep">PSA prep</Link>.</li>
        <li><strong>Get an estimate first.</strong> The optional Pre-Grade Assessment add-on on a prep order gives you an estimated grade for each card before you submit, so you can decide whether grading it is worth it.</li>
        <li><strong>Fix what can be fixed.</strong> If the same card also has a dent, a crease or a lifted corner, restoration can work on those. The whitening stays. Every restoration includes prep.</li>
      </ul>

      <h2>Results, grading and the honest part</h2>
      <p>Every card responds differently. Results vary, and restoration is never risk-free. When a card is graded, it&apos;s judged on its centering, corners, edges and surface, so whitening on an edge or corner is still part of what the grader sees after any other work is done.</p>
      <p>Graders also decide for themselves what counts as altered, each under its own rules. There is always a risk that a grader detects restoration or returns a card as altered, and no grade is ever guaranteed. If a card&apos;s original graded status matters more to you than how it looks, restoration may not be the right call.</p>

      <h2>Before you order</h2>
      <p>Every card is inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways). If a card only needs a clean, we downgrade it to Prep so you don&apos;t overpay.</p>
      <p>For the full list of what can and can&apos;t be fixed, see <Link href="/what-we-can-fix">What We Can Fix</Link> or the <Link href="/guides/card-restoration">card restoration guide</Link>. Ready to send a card in for grading? See <Link href="/prep">PSA prep pricing</Link>.</p>
    </GuidePage>
  );
}
