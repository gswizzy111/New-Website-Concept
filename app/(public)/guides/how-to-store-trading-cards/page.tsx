import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import prepBulbasaur from "@/public/home/prep-bulbasaur-delta.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";

const PATH = "/guides/how-to-store-trading-cards";
const DESCRIPTION =
  "How to store trading cards and protect Pokémon cards: penny sleeves, toploaders, semi-rigids, binders, humidity, heat, sunlight and handling, with sources.";

export const metadata: Metadata = withOg(PATH, {
  title: "How to Store Trading Cards | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: prepBulbasaur,
  alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it",
});

const FAQ: GuideFaq[] = [
  {
    q: "What's the best way to store Pokémon cards?",
    a: "Put every card you care about in a penny sleeve first. Valuable cards then go in a toploader or a semi-rigid holder, stored upright in a card box in a cool, dry, dark room where the humidity stays steady. Binders work for bulk and set building if the cards are sleeved, the pages are side-loading and the binder isn't overfilled.",
  },
  {
    q: "Toploader or Card Saver?",
    a: "A toploader is the stiffer choice for storage and display. A semi-rigid holder like Card Saver is what graders ask for: PSA's shipping guide asks for each card in a penny or Mylar sleeve inside a Card Saver or similar holder, and says not to send cards in rigid holders like toploaders because cards can be damaged during removal.",
  },
  {
    q: "Can binder dents be fixed?",
    a: "Often, yes. Dents, dimples and edge and corner lifts are among the damage The Card Doc's restoration works on, and light to moderate creases can be reduced or eliminated (deep creases only reduced). Results depend on the card, so DM photos to @the_card_doc on Instagram for an honest read first.",
  },
  {
    q: "What humidity should I store cards at?",
    a: "There is no single magic number. The Library of Congress recommends a cool, relatively dry (about 35% relative humidity), stable space for paper, and Beckett suggests 45 to 55% for cards. Both agree on the main point: keep it moderate and steady, and keep cards out of attics and basements.",
  },
];

const ext = { target: "_blank", rel: "noopener noreferrer" } as const;

export default function HowToStoreCardsGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="How to Store Trading Cards"
      title="How to Store Trading Cards"
      headline="How to Store Trading Cards and Protect Pokémon Cards"
      description={DESCRIPTION}
      lead="Most card damage isn't bad luck. It comes from how a card is stored and handled: a binder ring, a damp basement, a sunny shelf, a thumb on the surface. Here's how to store trading cards so they stay the way they came out of the pack, using guidance from grading companies, the hobby and paper conservators."
      photos={[
        { src: prepBulbasaur, alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it" },
        { src: charmanderPair, alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration" },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>Start with a penny sleeve</h2>
      <p>Every card worth keeping goes in a soft sleeve first. Topps notes that soft sleeves <a href="https://ripped.topps.com/protecting-trading-card-collection-guide" {...ext}>protect raw cards from scratches, fingerprints and dust</a>, but they aren&apos;t rigid and aren&apos;t built for stacking. A sleeve is the base layer, not the whole plan. Choose sleeves and pages made without PVC: Topps warns that PVC can degrade over time and release chemicals that damage card surfaces.</p>

      <h2>Toploaders vs. semi-rigids like Card Saver</h2>
      <p>Toploaders are hard plastic holders made to prevent bending, creasing and edge damage. Always sleeve the card before it goes in. A bare card sliding against hard plastic creates friction, and friction wears the surface, which is why both Topps and <a href="https://www.beckett.com/news/best-practices-for-storing-valuable-magic-the-gathering-cards/" {...ext}>Beckett</a> say to use an inner sleeve first.</p>
      <p>Semi-rigid holders such as Card Saver are stiffer than a sleeve but flex a little. Beckett calls them the industry standard for grading submissions, and <a href="https://www.psacard.com/info/shipguide" {...ext}>PSA&apos;s shipping guide</a> asks for each card in a penny or Mylar sleeve, then in a Card Saver or similar holder that is &quot;sturdy, but flexible.&quot; PSA also asks you not to send cards in rigid holders like toploaders, since cards can occasionally be damaged during removal.</p>
      <p>A simple rule: toploaders for storing and showing cards, semi-rigids for cards headed to a grader.</p>

      <h2>Binders and binder dents</h2>
      <p>Binders are great for building sets and flipping through a collection, but Topps doesn&apos;t recommend them for high-value singles. Binder dents usually come from a few habits:</p>
      <ul>
        <li><strong>Ring pressure.</strong> In a ring binder, the pages nearest the rings can get pressed into them when the binder closes.</li>
        <li><strong>Tight pockets.</strong> Forcing a card into or out of a snug pocket bends corners and edges.</li>
        <li><strong>Overfilling and weight.</strong> A stuffed binder, or one with something heavy stacked on it, presses cards hard against each other.</li>
      </ul>
      <p>Use side-loading pages, sleeve cards before they go in (Beckett suggests sleeved, ideally double-sleeved cards), leave room in the binder and store it upright with nothing on top. Anything valuable is safer in a toploader or semi-rigid in a box.</p>

      <h2>Humidity and heat</h2>
      <p>Cards are paper, and paper moves with the air around it. The <a href="https://nedcc.org/02-01-enviro-guidelines" {...ext}>Northeast Document Conservation Center</a> explains that paper absorbs moisture and expands when humidity is high, releases it and shrinks when humidity is low, and that fast swings can distort it. That&apos;s the curl and warp collectors see. Warm, damp spaces also invite mold, and heat speeds up the chemical reactions that age paper.</p>
      <p>Targets vary by source. The <a href="https://www.loc.gov/preservation/care/paper.html" {...ext}>Library of Congress</a> recommends a cool (room temperature or below), relatively dry (about 35% relative humidity), stable space for paper; NEDCC lists 30% to 60% for paper in storage; Beckett suggests 45 to 55% humidity and 68 to 72°F for cards. They agree on what matters most: cool, moderate and steady. Keep cards in your living space, not the attic, basement, garage or car, and Beckett notes humidity control packs can help prevent curling.</p>

      <h2>Keep cards out of the sun</h2>
      <p>NEDCC is blunt about light: visible light fades colors, ultraviolet light weakens, bleaches and yellows paper, and light damage is cumulative and irreversible. Don&apos;t display cards in a window or on a wall that gets direct sun, and look for holders with UV protection if a card stays out. Fading is also on the list of things restoration can&apos;t fix (see <Link href="/what-we-can-fix">what we can fix</Link>), so prevention is the only cure.</p>

      <h2>Handle cards with clean, dry hands</h2>
      <p>Beckett&apos;s rule is simple: always handle cards with clean, dry hands. The Library of Congress gives the same advice for paper, along with a clean work area. Hold cards by the edges, keep your fingers off the surface (holo and chrome cards show every print), and don&apos;t sort cards while eating or right after putting on lotion.</p>
      <p>Fingerprints and skin oils sit on the surface, hold on to dust and show up under a grader&apos;s light. If a card is headed for grading, that&apos;s exactly <Link href="/guides/why-prep-cards-before-psa-grading">why prep exists</Link>.</p>

      <h2>Storage boxes</h2>
      <p>For sleeved and bulk cards, use boxes made for cards and stand the cards upright, snug but not crammed. Beckett recommends sleeving all cards and using acid-free dividers and foam spacers so nothing shifts, and the Library of Congress points to acid- and lignin-free boxes for paper. Keep boxes away from places with a high risk of leaks.</p>

      <h2>When storage goes wrong</h2>
      <p>Even careful collectors end up with a binder dent, a corner lift or a crease. That kind of damage is what restoration addresses. The Card Doc works on dents, dimples, edge and corner lifts and creases, where light to moderate creases can be reduced or eliminated and deep ones only reduced. Restoration can&apos;t fix whitening, fading or missing material. Read more in <Link href="/guides/card-dents-and-corner-lifts">card dents and corner lifts</Link> and <Link href="/guides/can-a-creased-card-be-fixed">can a creased card be fixed</Link>.</p>
      <p>If your cards are in good shape and headed to PSA, BGS or CGC, prep is the step for fingerprints, oils, dust and grime. The Card Doc surface-cleans each card and returns it in a penny sleeve and semi-rigid holder. Prep doesn&apos;t include crease work, dent removal or any restorative work, and graders make their own call, so no grade is ever guaranteed. See pricing on the <Link href="/prep">PSA prep page</Link>.</p>
    </GuidePage>
  );
}
