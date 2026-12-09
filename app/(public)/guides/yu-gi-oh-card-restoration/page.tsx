import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import gyaradosBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosAfter from "@/public/home/gyarados-process-after.jpg";

const PATH = "/guides/yu-gi-oh-card-restoration";
const DESCRIPTION =
  "Yu-Gi-Oh! card restoration: Secret, Ultimate and Starlight Rare surfaces, dents, lifts and creases on a smaller card, what can't be fixed, and grading risk.";

export const metadata: Metadata = withOg(PATH, {
  title: "Yu-Gi-Oh! Card Restoration: Foils, Dents & Creases | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: gyaradosAfter,
  alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can you restore a Secret Rare or Starlight Rare?",
    a: "Foil cards can be worked on: surface cleaning, holo polishing and holo lifting/blistering are all on the list. Deep scratching can't be fixed, and an all-over foil shows scratches easily.",
  },
  {
    q: "Can you fix a creased Yu-Gi-Oh! card?",
    a: "Often, depending on the crease. Light to moderate creases can be reduced or eliminated, and deep creases can only be reduced. A crease that runs fully through the card can't be fixed.",
  },
  {
    q: "Can you restore a Yu-Gi-Oh! card that's already graded?",
    a: "Yes. Add slab cracking at checkout ($7 per card) and sign a separate Slab Removal Authorization for each slab. Opening a slab ends that holder's certification and carries its own risk to the card.",
  },
  {
    q: "Will a grader know my Yu-Gi-Oh! card was restored?",
    a: "There is always a risk that a grader detects restoration or returns the card as altered. The Card Doc adds no material and only works with what's already on the card, but each grader decides what counts as altered under its own rules.",
  },
];

export default function YuGiOhCardRestorationGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Yu-Gi-Oh! Card Restoration"
      title="Yu-Gi-Oh! Card Restoration"
      headline="Yu-Gi-Oh! Card Restoration: Foil Rarities, Smaller Cards and What Can Be Fixed"
      description={DESCRIPTION}
      lead="Yu-Gi-Oh! card restoration has to account for a card built differently from Pokémon or Magic: it is smaller, it comes in a long list of foil treatments, and much of its value sits in early 1st Edition prints that are now more than twenty years old. This guide covers what restoration can and can't do for Yu-Gi-Oh! cards, and what to know before you grade."
      photos={[
        {
          src: gyaradosBefore,
          alt: "A Gold Star Gyarados card before restoration, creased along the top and dull across the holo",
          caption: "Not a Yu-Gi-Oh! card: a Pokémon holo before restoration, creased along the top, shown as an example of TCG crease work.",
        },
        {
          src: gyaradosAfter,
          alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright",
          caption: "The same Pokémon card after restoration.",
        },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>A smaller card</h2>
      <p>Yu-Gi-Oh! cards measure 59 by 86 mm, smaller than the 63 by 88 mm that Pokémon and Magic use. That matters for condition. In a standard-size penny sleeve or toploader, a Yu-Gi-Oh! card has room to slide, and a card that slides around in transit is how corners get dinged and edges get bumped. Use sleeves made for the size, and pack so nothing shifts.</p>

      <h2>Foil rarities and why they matter</h2>
      <p>Yu-Gi-Oh! has more foil treatments than most games, and each one wears differently:</p>
      <ul>
        <li><strong>Ultra Rare:</strong> gold foil lettering on the name and foil art.</li>
        <li><strong>Secret Rare:</strong> a rainbow foil across the art, name, Attribute and Level.</li>
        <li><strong>Ultimate Rare:</strong> foil art with an embossed effect, and on recent printings an embossed border too.</li>
        <li><strong>Ghost Rare:</strong> a silvery name and a 3D holographic effect on the art.</li>
        <li><strong>Starlight Rare:</strong> a grid-like holographic pattern across most of the face, border included.</li>
        <li><strong>Collector&apos;s Rare:</strong> a muted rainbow foil with a slightly raised, engraved texture.</li>
      </ul>
      <p>The more of the card that is foil, the more fingerprints, film and scratches show under light. A dark border with an all-over foil shows every whitened corner and every surface scratch. If your card has an embossed or textured surface, point it out in the photos you send.</p>

      <h2>What restoration can work on</h2>
      <p>The Card Doc works on Yu-Gi-Oh! and other TCG cards, such as Pokémon, One Piece and Magic. On these cards, we can work on:</p>
      <ul>
        <li>Edge lifts and corner lifts</li>
        <li>Dents, dimples, dings</li>
        <li>Surface cleaning: dirt, dust, grime, fingerprints, residue</li>
        <li>Creases: light/moderate reduced or eliminated; deep only reduced</li>
        <li>Holo lifting/blistering</li>
        <li>Holo polishing</li>
        <li>Water damage/warping</li>
      </ul>
      <p>For foil-heavy rarities, surface cleaning, holo polishing and holo lifting or blistering are the items that apply most. Methods are chosen card by card: surface cleaning, controlled humidity treatment, precision heat pressing and fine hand-tool work. We never recolor or repaint, apply adhesives, or add or replace material.</p>

      <h2>What restoration can&apos;t fix on Yu-Gi-Oh! cards</h2>
      <ul>
        <li><strong>Whitening</strong></li>
        <li>Deep scratching</li>
        <li>Centering</li>
        <li>Deep creases; creases that fully extend through the card</li>
        <li>Chipping where material is gone</li>
        <li>Print lines / factory defects, tears, delamination, fading</li>
      </ul>
      <p>Restoration works with what is already on the card. It can&apos;t put back paper, ink or foil that has worn away, and it doesn&apos;t change how a card was printed or cut. The full list, sports cards included, is on <Link href="/what-we-can-fix">What We Can Fix</Link>.</p>

      <h2>Grading Yu-Gi-Oh! cards</h2>
      <p>PSA, BGS and CGC all grade Yu-Gi-Oh! cards. PSA has the largest Yu-Gi-Oh! buyer pool, BGS gives four subgrades and its Black Label for a perfect card, and CGC is often picked as the lower-cost option. For older cards, the 1st Edition stamp is where much of the value sits, and a twenty-year-old card in true Near Mint shape is scarce. Whichever grader you choose:</p>
      <ul>
        <li><strong>Graders decide what counts as altered.</strong> There is always a risk that a grader detects the work or returns the card as altered. Each grader makes that call under its own rules.</li>
        <li><strong>No grade is guaranteed.</strong> Nobody can honestly promise a specific grade.</li>
        <li><strong>Restoration can make things worse.</strong> Our <Link href="/terms">Terms of Service</Link> spell it out: restoration can permanently change a card, reveal or worsen existing damage, and reduce its value.</li>
      </ul>
      <p>If a card does come back altered, the fallback is to crack it out and sell it raw, telling the buyer it was restored. It&apos;s still in better condition than when it was sent in. If a card is only for your personal collection, say so in your order notes. If it only needs a clean before grading, <Link href="/prep">PSA prep</Link> is the service for it.</p>

      <h2>How to send your Yu-Gi-Oh! cards</h2>
      <ol>
        <li><strong>Ask first, free.</strong> DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read before you spend anything.</li>
        <li><strong>Pick a tier.</strong> Pricing is based on the card&apos;s declared value (what it&apos;s worth today, in its current condition) and the tier&apos;s turnaround, never on how damaged it is.</li>
        <li><strong>Ship it in.</strong> A sleeve that fits, then a Card Saver 1 or toploader, between rigid cardboard, packed so nothing shifts.</li>
        <li><strong>Evaluation.</strong> Every card is inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways).</li>
      </ol>
      <p>The Card Doc is a mail-in shop in Ridgewood, New Jersey, taking orders from the US and Puerto Rico. See current tiers on the <Link href="/tier-selection">card restoration page</Link>, and for creases, dents and holo work in more depth, read the <Link href="/guides/pokemon-card-restoration">Pokémon card restoration guide</Link>.</p>
      <p className="text-sm text-ink-soft">
        Sources:{" "}
        <a href="https://www.tcgstacked.com/yugioh/guides/sleeves-and-sizes" target="_blank" rel="noopener noreferrer">TCG Stacked, Yu-Gi-Oh! card sizes</a>;{" "}
        <a href="https://seller.tcgplayer.com/blog/articles/understanding-yu-gi-oh-rarities/" target="_blank" rel="noopener noreferrer">TCGplayer, Yu-Gi-Oh! rarities</a>;{" "}
        <a href="https://www.beckett.com/news/the-top-five-yu-gi-oh-cards-worth-grading-right-now/" target="_blank" rel="noopener noreferrer">Beckett</a>;{" "}
        <a href="https://www.misprint.com/posts/psa-vs-bgs-vs-cgc-for-yugioh-cards" target="_blank" rel="noopener noreferrer">Misprint, PSA vs BGS vs CGC for Yu-Gi-Oh!</a>.
      </p>
    </GuidePage>
  );
}
