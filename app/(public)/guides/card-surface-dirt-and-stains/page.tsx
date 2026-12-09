import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import prepBulbasaur from "@/public/home/prep-bulbasaur-delta.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";

const PATH = "/guides/card-surface-dirt-and-stains";
const DESCRIPTION =
  "Can dirt and stains be cleaned off a card? Surface dirt, grime, fingerprints and residue, yes. Stains only if they're on the surface. When prep is enough.";

export const metadata: Metadata = withOg(PATH, {
  title: "Can Dirt and Stains Be Cleaned Off a Card? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: prepBulbasaur,
  alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it",
});

const FAQ: GuideFaq[] = [
  {
    q: "Can you remove wax residue from vintage cards?",
    a: "Yes. Vintage and modern cards are both welcome, including wax-residue cleanup on vintage cards.",
  },
  {
    q: "Can stains be removed?",
    a: "On sports cards, minor stains are on the can list only if the stain is on the surface. A stain below the surface isn't. Send photos first for an honest read.",
  },
  {
    q: "Can brown spots or \"Pokémold\" be removed from vintage cards?",
    a: "Only if the spot is on the surface. On sports cards, minor stains are on the can list only if the stain is on the surface; a spot inside the card stock can't be removed. Send photos first for an honest read.",
  },
  {
    q: "Do I need restoration just to get a card cleaned?",
    a: "No. If a card only needs a clean, prep is the service for it. If a card booked for restoration only needs a clean, we downgrade it to Prep so you don't overpay.",
  },
  {
    q: "What if you find damage while prepping my card?",
    a: "We'll let you know, and you decide whether you'd like to add restoration. We never do extra work without asking you first.",
  },
];

export default function SurfaceDirtGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Surface Dirt & Stains"
      title="Can Dirt and Stains Be Cleaned Off a Card?"
      headline="Can Dirt and Stains Be Cleaned Off a Card? Surface Cleaning Explained"
      description={DESCRIPTION}
      lead="Surface dirt, yes. Dirt, dust, grime, fingerprints, film and residue are on The Card Doc's list of things we can clean off or improve, for sports cards and TCG cards. Stains are narrower: minor stains are on the list only if the stain is on the surface. And if a card only needs a clean, prep is the service for it, not restoration."
      photos={[
        {
          src: prepBulbasaur,
          alt: "A Ditto card (Bulbasaur, EX Delta Species) held in a black glove during PSA prep, with a cotton swab and cloth beside it",
          caption: "Surface cleaning during PSA prep",
        },
        {
          src: prepMicroscope,
          alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep",
          caption: "Cleaning and inspecting under magnification",
        },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>What the lists say</h2>
      <p>Here is what the <Link href="/what-we-can-fix">What We Can Fix</Link> page says about surface dirt and stains:</p>
      <ul>
        <li><strong>Sports cards:</strong> surface dirt, fingerprints, film and residue, cleaned off or improved. Minor stains, only if the stain is on the surface.</li>
        <li><strong>TCG cards</strong> (Pokémon, One Piece, Magic, Yu-Gi-Oh! and others): surface cleaning of dirt, dust, grime, fingerprints and residue.</li>
        <li><strong>Vintage cards:</strong> wax-residue cleanup is part of the work.</li>
      </ul>
      <p>The limits matter too. A stain below the surface isn&apos;t on the can list, and fading is on the TCG can&apos;t-fix list. Restoration works with what is already on the card: The Card Doc never recolors or repaints a card, and never adds or replaces material.</p>

      <h2>Prep or restoration?</h2>
      <p>Prep is a surface clean and full inspection that gets a card submission-ready for grading, with nothing restorative. Restoration is hands-on work on the card&apos;s condition: dents, creases, lifts, dirt and more. Prep is about grading; restoration is about improving the card itself.</p>
      <ul>
        <li><strong>Only dirt, fingerprints, film or residue, and you plan to grade:</strong> <Link href="/prep">PSA prep</Link> is enough.</li>
        <li><strong>A surface stain, or dirt along with a dent, crease or lift:</strong> restoration. Every restoration order is prepped as part of the service, so you never need to add prep separately.</li>
        <li><strong>Not sure:</strong> book prep and add a note on the order (or a Post-it in the package) saying review all for restoration. We&apos;ll evaluate every card when it arrives and contact you about any good restoration candidates.</li>
      </ul>
      <p>Every card is inspected on arrival. If a card booked for restoration only needs a clean, we downgrade it to Prep so you don&apos;t overpay.</p>

      <h2>Why a clean surface matters for grading</h2>
      <p>When a card is graded, it&apos;s judged on its centering, corners, edges and surface. Fingerprints, skin oils, dust, dirt and grime on a card&apos;s surface can all count against its final grade, and holo and chrome cards show every one of them under a grader&apos;s light.</p>
      <p>Once a card is graded, that grade is on the label. Fixing the surface before you submit is the cheap, easy moment. The <Link href="/guides/why-prep-cards-before-psa-grading">why prep before PSA guide</Link> goes into more detail.</p>

      <h2>Brown spots and &quot;Pokémold&quot; on vintage cards</h2>
      <p>Some collectors call the small brown or dark spots that show up on old cards &quot;Pokémold.&quot; Hobby forums don&apos;t agree on what they are. In one <a href="https://www.elitefourum.com/t/help-mold-growing-on-1st-ed-base-set-zard-in-a-psa-case/22311" target="_blank" rel="noopener noreferrer">Elite Fourum thread</a> about spots on a slabbed vintage card, posters pointed to humidity, guessed at a spore sealed in during encapsulation, and some questioned whether it was mold at all. Treat any single explanation as a guess, not a fact.</p>
      <p>What matters for cleaning is where the spot sits. The What We Can Fix page lists minor stains on sports cards &quot;only if the stain is on the surface.&quot; The TCG list covers surface cleaning of dirt, dust, grime, fingerprints and residue, and doesn&apos;t list stains. A spot that has gone into the card stock itself can&apos;t be cleaned off, because there&apos;s nothing on top to remove.</p>
      <p>Prevention is mostly about the air around your cards. Keep them somewhere cool, dry and steady, out of attics, basements and garages. The <Link href="/guides/how-to-store-trading-cards">how to store trading cards guide</Link> covers humidity targets and holders.</p>
      <p>Not sure what you&apos;re looking at? Send photos first for an honest read: a photo of the front, back and close-ups to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram.</p>

      <h2>Results and the honest part</h2>
      <p>Every card responds differently, and results vary. Prep makes a card submission-ready. It doesn&apos;t change its physical condition, so a crease, dent or worn corner is still there after a clean.</p>
      <p>Graders make their own call, so no grade is ever guaranteed. Each grader also decides what counts as altered under its own rules, and with restoration there is always a risk that a grader detects the work or returns a card as altered.</p>

      <h2>How prep works at The Card Doc</h2>
      <p>Each card is cleaned and inspected, then returned in a fresh penny sleeve and Card Saver, ready for you to submit to PSA, BGS, CGC or any grader yourself. Prep pricing is per card, based on declared value, and prep is available to customers in the US and Puerto Rico. If we find damage while prepping, we let you know and you decide whether to add restoration.</p>
      <p>Want a read before you order? DM a photo of the front, back and close-ups to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram. See pricing on the <Link href="/prep">PSA prep page</Link>, or the full lists on <Link href="/what-we-can-fix">What We Can Fix</Link>.</p>
    </GuidePage>
  );
}
