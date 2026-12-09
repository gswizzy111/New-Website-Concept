import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import gyaradosBefore from "@/public/specimen-gyarados-before.jpg";
import gyaradosAfter from "@/public/specimen-gyarados-after.jpg";
import garchomp from "@/public/home/garchomp.jpg";
import charmanderPair from "@/public/home/charmander-pair.jpg";
import charizardPsa from "@/public/home/charizard-psa.jpg";

const PATH = "/guides/pokemon-card-restoration";
const DESCRIPTION =
  "How Pokémon card restoration and repair work: creases, dents, corner and edge lifts, holo surfaces and cleaning, what can't be fixed, and grading risk.";

export const metadata: Metadata = withOg(PATH, {
  title: "Pokémon Card Restoration & Repair Guide | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charmanderPair,
  alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can you fix a creased Pokémon card?",
    a: "Often, depending on the crease. Light to moderate creases can be reduced or eliminated, and deep creases can only be reduced. A crease that runs fully through the card can't be fixed.",
  },
  {
    q: "Can you fix whitening on a Pokémon card?",
    a: "No. Whitening means material is gone from the edge or corner, and restoration can't put it back. Edge lifts and corner lifts are different: those can be worked on.",
  },
  {
    q: "Can you restore vintage Base Set, Jungle or Fossil Pokémon cards?",
    a: "Yes. Vintage and modern are both welcome, including wax-residue cleanup on vintage cards. Lifts, dents, light to moderate creases and dirty surfaces can be worked on. Whitening and chipping on the edges can't be fixed, because that material is gone.",
  },
  {
    q: "Will PSA know my Pokémon card was restored?",
    a: "There is always a risk that a grader detects restoration or returns the card as altered. The Card Doc adds no material and only works with what's already on the card, but each grader decides what counts as altered under its own rules.",
  },
  {
    q: "My card only needs a clean. Do I need restoration?",
    a: "No. PSA Prep is a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative. If a restoration card only needs a clean when it arrives, we downgrade it to Prep so you don't overpay.",
  },
  {
    q: "Can you restore a Pokémon card that's already graded?",
    a: "Yes. Add slab cracking at checkout ($7 per card) and sign a separate Slab Removal Authorization for each slab. Opening a slab ends that holder's certification and carries its own risk to the card.",
  },
];

export default function PokemonCardRestorationGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Pokémon Card Restoration"
      title="Pokémon Card Restoration and Repair"
      headline="Pokémon Card Restoration and Repair: What It Fixes and What It Can't"
      description={DESCRIPTION}
      lead="Pokémon card restoration, which some collectors call Pokémon card repair, is careful hands-on work that improves a card's condition without adding anything to it. It can reduce a crease, push out a dent, settle a lifted corner or edge and clean a dirty surface. It can't undo every kind of damage, and it carries real risk if you plan to grade. This guide covers both."
      photos={[
        { src: gyaradosBefore, alt: "Close-up of a Gold Star Gyarados Pokémon card before restoration, with a crease running from the top edge into the artwork" },
        { src: gyaradosAfter, alt: "The same corner of the Gold Star Gyarados Pokémon card after restoration, with the crease gone" },
        { src: garchomp, alt: "A Garchomp holo Pokémon card corner, before and after restoration", caption: "Garchomp holo, corner before and after restoration" },
        { src: charmanderPair, alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration", caption: "Charmander, Base Set 46/102, before and after restoration" },
        { src: charizardPsa, alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>What restoration can do for a Pokémon card</h2>
      <p>The Card Doc works on Pokémon and other TCG cards, such as One Piece, Magic and Yu-Gi-Oh!. On these cards, we can work on:</p>
      <ul>
        <li>Edge lifts and corner lifts</li>
        <li>Dents, dimples and dings</li>
        <li>Surface cleaning: dirt, dust, grime, fingerprints and residue</li>
        <li>Creases: light to moderate creases reduced or eliminated; deep creases only reduced</li>
        <li>Holo lifting and blistering</li>
        <li>Holo polishing</li>
        <li>Water damage and warping</li>
      </ul>
      <p>Methods are chosen card by card: surface cleaning, controlled humidity treatment, precision heat pressing and fine hand-tool work. A card goes through gentle rounds of humidity, tool work, pressing and resting in clamps, and several rounds are normal. Every restoration finishes with full prep. We never recolor or repaint, apply adhesives, or add or replace material.</p>

      <h2>Creases and dents</h2>
      <p>How much a crease can improve depends on how deep it goes. Light to moderate creases can be reduced or eliminated. Deep creases can only be reduced, and a crease that runs fully through the card can&apos;t be fixed. The Gold Star Gyarados shown here came in with a crease running from the top edge into the artwork. After restoration, the crease is gone.</p>
      <p>Dents, dimples and dings are worked out with fine tools, measured humidity and pressing, so the card&apos;s fibers settle back into place.</p>

      <h2>Corner and edge lifts</h2>
      <p>Edge lifts and corner lifts are on the list of what we can work on, using fine hand tools and pressing. The Garchomp holo corner shown here is one example. That is different from wear. Whitening and chipping mean material is gone, and no restoration can put it back.</p>

      <h2>Holo surfaces</h2>
      <p>Holo cards show fingerprints, film and fine dust easily under bright, angled light. On holo Pokémon cards, we can clean the surface, polish the holo, and work on holo lifting and blistering. Deep scratching can&apos;t be fixed.</p>

      <h2>Vintage Pokémon cards: Base Set, Jungle, Fossil and 1st Edition</h2>
      <p>Vintage Pokémon usually means the Wizards of the Coast era: Base Set, Jungle, Fossil and the sets around them, including 1st Edition and shadowless printings. <a href="https://cgccards.com/news/article/11535" target="_blank" rel="noopener noreferrer">CGC describes shadowless cards</a> as ones that &quot;lacked a drop shadow border around the Pokémon&apos;s art box.&quot; On these cards, condition carries a lot of weight.</p>
      <p><a href="https://www.psacard.com/articles/articleview/8911/psa-set-registry-collecting-1999-poke-mon-1st-edition-gaming-card-base-series-started-all" target="_blank" rel="noopener noreferrer">PSA&apos;s article on collecting the 1999 1st Edition Base Set</a> explains why. Many 1st Edition cards had condition issues straight out of the packs, scratching on holo surfaces can be a problem, and because the backs are blue, &quot;you do see a lot of cards where there&apos;s terrible whitening or chipping&quot; on the edges. The article also notes that some cards are extremely hard to find in mint condition with perfect centering, which helps explain rising demand for PSA 9 and PSA 10 copies.</p>
      <p>On a vintage card, the TCG list covers the same damage it covers on any other card:</p>
      <ul>
        <li>Edge lifts and corner lifts</li>
        <li>Dents, dimples and dings</li>
        <li>Surface cleaning: dirt, dust, grime, fingerprints and residue, including wax-residue cleanup on vintage cards</li>
        <li>Creases: light to moderate creases reduced or eliminated; deep creases only reduced</li>
        <li>Holo lifting, blistering and polishing</li>
      </ul>
      <p>The damage vintage collectors see most, whitening and chipping on those blue edges, is the part restoration can&apos;t fix. That material is gone, and nothing puts it back. Centering and deep scratching can&apos;t be fixed either.</p>
      <p>The Base Set Charmander (46/102) shown on this page is a real vintage result: worn and bent before, then the same card after restoration, side by side.</p>
      <p>Before you grade or sell a restored vintage card, remember that graders decide what counts as altered, each under its own rules, and there is always a risk the card comes back altered. If you sell a restored card, tell the buyer it was restored.</p>

      <h2>What restoration can&apos;t fix on Pokémon cards</h2>
      <ul>
        <li><strong>Whitening</strong></li>
        <li>Deep scratching</li>
        <li>Centering</li>
        <li>Deep creases, and creases that run fully through the card</li>
        <li>Chipping where material is gone</li>
        <li>Print lines and factory defects, tears, delamination and fading</li>
      </ul>
      <p>Restoration works with what is already on the card. It can&apos;t put back paper, ink or foil that has worn away. The full list, sports cards included, is on <Link href="/what-we-can-fix">What We Can Fix</Link>.</p>

      <h2>Restoration and grading</h2>
      <p>If you plan to send the card to PSA or another grader, know this going in:</p>
      <ul>
        <li><strong>Graders decide what counts as altered.</strong> There is always a risk that a grader detects the work or returns the card as altered. Each grader makes that call under its own rules.</li>
        <li><strong>No grade is guaranteed.</strong> Nobody can honestly promise a PSA 10 or any specific grade.</li>
        <li><strong>Restoration can make things worse.</strong> Our <Link href="/terms">Terms of Service</Link> spell it out: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.</li>
      </ul>
      <p>If a card does come back altered, the fallback is to crack it out and sell it raw, telling the buyer it was restored. It&apos;s still in better condition than when it was sent in. If a card is only for your personal collection, say so in your order notes so we know which techniques are on the table.</p>

      <h2>Results vary</h2>
      <p>Every card responds differently, and restoration is never risk-free. Restoration reduces damage. It doesn&apos;t erase a card&apos;s history. That&apos;s why every card is inspected on arrival before work begins. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways).</p>

      <h2>How to send your Pokémon cards</h2>
      <p>The Card Doc is a mail-in restoration and grading-prep shop in Ridgewood, New Jersey, taking orders from the US and Puerto Rico.</p>
      <ol>
        <li><strong>Ask first, free.</strong> DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read before you spend anything.</li>
        <li><strong>Pick a tier.</strong> Pricing is based on the card&apos;s declared value (what it&apos;s worth today, in its current condition) and the tier&apos;s turnaround, never on how damaged it is. Every tier gets the same work.</li>
        <li><strong>Ship it in.</strong> Penny sleeve, then a Card Saver 1 or toploader, between rigid cardboard, packed so nothing shifts.</li>
        <li><strong>Evaluation.</strong> Every card is inspected on arrival. If a card only needs a clean, we downgrade it to Prep so you don&apos;t overpay.</li>
        <li><strong>Return.</strong> Cards come back in fresh penny sleeves and Card Savers, ready for you to submit to the grader of your choice.</li>
      </ol>
      <p>Ready to send a card? See current tiers and availability on the <Link href="/tier-selection">card restoration page</Link>. Just need a clean before grading? See <Link href="/prep">PSA prep</Link>. For sports cards and the full method, read the <Link href="/guides/card-restoration">card restoration guide</Link>.</p>
    </GuidePage>
  );
}
