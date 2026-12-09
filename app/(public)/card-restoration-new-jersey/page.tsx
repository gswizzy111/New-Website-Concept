import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import charmanderPair from "@/public/home/charmander-pair.jpg";
import gyaradosProcessBefore from "@/public/home/gyarados-process-before.jpg";
import gyaradosProcessAfter from "@/public/home/gyarados-process-after.jpg";
import mantlePair from "@/public/home/mantle-pair.jpg";

// Local landing page for "card restoration New Jersey / NJ" and "pokemon card
// restoration near me" (North Jersey, NYC). Location and drop-off facts come
// from lib/seo.ts ORGANIZATION, the FAQ (faq-data.ts) and /show-dropoffs only:
// no street address, hours or show dates, because the site lists none.

const PATH = "/card-restoration-new-jersey";
const DESCRIPTION =
  "Pokémon and sports card restoration in New Jersey. The Card Doc works by hand in Ridgewood, NJ, with local drop-off and mail-in from anywhere in the US.";

export const metadata: Metadata = withOg(PATH, {
  title: "Card Restoration in New Jersey (NJ) | The Card Doc, Ridgewood",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "Where are you located?",
    a: "Ridgewood, New Jersey. We're a mail-in service for the whole US, with local drop-off available. Contact @the_card_doc on Instagram for drop-off.",
  },
  {
    q: "Do you take drop-offs?",
    a: "Yes. Book on the site, select \"I'll ship them myself\" at checkout, then message @the_card_doc on Instagram to schedule your drop-off. We're in Ridgewood, NJ.",
  },
  {
    q: "Can I hand you my cards at a card show?",
    a: "Yes, when we're at a show. Fill in the short drop-off form at our table, on our tablet or your own phone. It takes about two minutes, and nothing is paid online.",
  },
  {
    q: "Can you guarantee a grade or a PSA 10?",
    a: "No, and nobody honestly can. We restore to the best of our ability and give your card its best shot, but grading outcomes are never guaranteed. Each grader decides under its own rules.",
  },
];

export default function CardRestorationNewJersey() {
  return (
    <GuidePage
      path={PATH}
      crumb="Card Restoration in New Jersey"
      title="Card Restoration in New Jersey"
      headline="Card Restoration in New Jersey: Hand Work in Ridgewood, Mail-In From Anywhere in the US"
      description={DESCRIPTION}
      lead="The Card Doc is a trading card restoration and grading-prep shop in Ridgewood, New Jersey. If you collect in North Jersey or New York City and want Pokémon or sports card restoration close to home, here's what we work on, how to get your cards to us, and what to expect when you grade them."
      photos={[
        { src: charmanderPair, alt: "A Base Set Charmander Pokémon card before restoration, worn and bent, beside the same card after restoration", caption: "Charmander, before and after restoration" },
        { src: gyaradosProcessBefore, alt: "A Gold Star Gyarados card before restoration, creased along the top and dull across the holo" },
        { src: gyaradosProcessAfter, alt: "The same Gold Star Gyarados Pokémon card after restoration, with the crease gone and the holo bright" },
        { src: mantlePair, alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove", caption: "Mickey Mantle, before and after restoration" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      <h2>A restoration shop in Ridgewood, NJ</h2>
      <p>The Card Doc was started by two collectors, Owen and Gavin, who still work on customer cards. Every card is worked on by hand in our shop in Ridgewood. Local collectors can drop cards off, and everyone else can mail them in from anywhere in the US or Puerto Rico. The work is the same either way.</p>

      <h2>What we restore</h2>
      <p>We work on trading cards of all kinds: Pokémon, baseball, basketball, football, hockey, Magic: The Gathering, Yu-Gi-Oh! and others. Vintage and modern are both welcome, including chrome and metal cards.</p>
      <p>Depending on the card, restoration can help with:</p>
      <ul>
        <li>Creases: light to moderate creases on TCG cards reduced or eliminated, deep creases only reduced</li>
        <li>Dents, dimples and dings</li>
        <li>Edge lifts and corner lifts</li>
        <li>Surface dirt, grime, fingerprints and residue</li>
        <li>Holo lifting and blistering on TCG cards</li>
        <li>Water damage and warping</li>
      </ul>
      <p>Some damage can&apos;t be fixed because material is gone or the problem was printed into the card: whitening, centering, deep scratches, chipping and factory defects among them. We never recolor, use adhesives, or add or replace material. The full list for sports and TCG cards is on <Link href="/what-we-can-fix">What We Can Fix</Link>.</p>
      <p>Not sure about a card? DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc<span className="sr-only"> (opens in a new tab)</span></a> on Instagram for an honest, free read before you spend anything.</p>

      <h2>Dropping off cards locally</h2>
      <p>If you&apos;re nearby, you don&apos;t have to mail your cards. Here&apos;s how drop-off works:</p>
      <ol>
        <li>Book your order on the site and pick your tier.</li>
        <li>Select &ldquo;I&apos;ll ship them myself&rdquo; at checkout.</li>
        <li>Message <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc<span className="sr-only"> (opens in a new tab)</span></a> on Instagram to schedule your drop-off.</li>
      </ol>
      <p>Drop-offs are scheduled through Instagram, so message us there first.</p>

      <h2>Handing us cards at a card show</h2>
      <p>We also take cards in person at card shows. At our table you fill in a short drop-off form, on our tablet or on your own phone by scanning a QR code. It takes about two minutes, and nothing is paid online. You can list up to 4 cards with a tier for each, or choose 5+ Cards and we&apos;ll log them for you. Show us the saved form and we write your drop-off number on your cards.</p>
      <p>Which shows we&apos;ll be at isn&apos;t listed on this site. Ask <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc<span className="sr-only"> (opens in a new tab)</span></a> on Instagram.</p>

      <h2>Mail-in from New York City or anywhere in the US</h2>
      <p>Most orders arrive by mail. Book on the site, then pack each card in a penny sleeve, inside a Card Saver 1 or toploader, between two pieces of rigid cardboard, wrapped and sealed in a padded mailer or small box so nothing shifts. Every card is inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways). Finished cards come back in fresh penny sleeves and Card Savers. The full process is on <Link href="/how-it-works">How It Works</Link>.</p>

      <h2>Restoration and grading</h2>
      <p>Graders decide, not us. There is always a risk that a grader such as PSA detects restoration or returns a card as altered, and nobody can honestly promise a PSA 10 or any specific grade. We don&apos;t submit for you either: you submit to PSA, BGS, CGC or any grader yourself. If a card does come back altered, the fallback is to crack it and sell it raw, telling the buyer it was restored. It&apos;s still in better condition than when it was sent in. Read more in our <Link href="/guides/card-restoration">card restoration guide</Link>.</p>

      <h2>Pricing</h2>
      <p>Pricing is based on the card&apos;s declared value (what it&apos;s worth today, in its current condition) and the tier&apos;s turnaround, never on how damaged it is. Every tier gets the same work. You only pay for speed and the card value each tier accepts. Restoration includes prep, and slab cracking is a $7 per-card add-on. See current tiers and availability on the <Link href="/tier-selection">restoration pricing page</Link>, or <Link href="/prep">PSA prep</Link> if a card only needs a clean before grading.</p>
    </GuidePage>
  );
}
