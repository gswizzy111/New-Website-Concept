import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { cta } from "@/components/brand";
import { canonical, withOg } from "@/lib/seo";
import restorationKit from "@/public/shop/the-card-doc-restoration-kit.webp";
import prepMicroscope from "@/public/home/prep-microscope.jpg";
import charizardPsa from "@/public/home/charizard-psa.jpg";

const PATH = "/guides/diy-card-restoration-kit-vs-professional";
const DESCRIPTION =
  "DIY card restoration kit vs professional restoration: when a kit makes sense, when to send a card in, and the risks that come with either choice.";

export const metadata: Metadata = withOg(PATH, {
  title: "Card Restoration Kit vs Professional Restoration | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: restorationKit,
  alt: "The Official Card Doc Restoration Kit laid out on a gray backdrop: clamps, swabs, tools, a roller, a cleaning spray and a tin in a clear tray",
});

const FAQ: GuideFaq[] = [
  {
    q: "Is a card restoration kit cheaper than professional restoration?",
    a: "A kit is a one-time purchase. Professional restoration is priced per card, based on the card's declared value and the tier's turnaround, never on how damaged it is. Which makes more sense depends on the card and what's at stake, not only on the price.",
  },
  {
    q: "Will a grader know I used a kit?",
    a: "Possibly. Graders decide under their own rules what counts as cleaned, restored or altered, whether the work was done at home or by a professional. Nobody can honestly give you odds or promise a grade.",
  },
  {
    q: "Can a kit fix whitening or chipping?",
    a: "No. Whitening, chipping where material is gone, tears, print lines and factory defects can't be fixed by restoration, at home or by a professional. Restoration works with what is already on the card.",
  },
  {
    q: "Can I open a slab and restore the card myself?",
    a: "It's your card, but opening a graded holder permanently ends its certification, and the holder can fracture or splinter and damage the card. At The Card Doc, slab cracking is a separate $7-per-card add-on that needs its own signed Slab Removal Authorization for each slab.",
  },
];

export default function DiyKitVsProfessionalGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="DIY Kit vs Professional"
      title="DIY Card Restoration Kit vs Professional Restoration"
      headline="DIY Card Restoration Kit vs Professional Restoration: An Honest Comparison"
      description={DESCRIPTION}
      lead="A card restoration kit and a professional restoration aim at the same thing: a card in better shape than it is now. They suit different cards and different stakes. This guide covers when a kit makes sense, when to send a card in, and the risks that come with either choice."
      photos={[
        { src: restorationKit, alt: "The Official Card Doc Restoration Kit laid out on a gray backdrop: clamps, swabs, tools, a roller, a cleaning spray and a tin in a clear tray", caption: "The Official Card Doc Restoration Kit" },
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep" },
        { src: charizardPsa, alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove" },
      ]}
      faq={FAQ}
      ctaHref="/shop"
      ctaLabel="Shop DIY kits"
    >
      <h2>The short answer</h2>
      <p>A kit makes the most sense for practice, lower-value cards and light cleaning. Sending a card in makes more sense for valuable cards, deep damage and slabbed cards. Neither one is risk-free, and nobody can promise a grade either way.</p>

      <h2>When a DIY kit makes sense</h2>
      <ul>
        <li><strong>Practice.</strong> Restoration is hands-on work, and the feel for it comes from time with the tools. Cards you wouldn&apos;t miss are the place to learn.</li>
        <li><strong>Lower-value cards.</strong> If a card is worth less than what it would cost to send in, working on it yourself can make sense. If something goes wrong, less is at stake.</li>
        <li><strong>Light cleaning.</strong> Dust, fingerprints and surface grime on a card you plan to keep are a sensible first project.</li>
        <li><strong>Cards for your own collection.</strong> If you never plan to grade a card, the grading questions below matter less.</li>
      </ul>

      <h2>When to send a card in</h2>
      <ul>
        <li><strong>Valuable or sentimental cards.</strong> If a card would hurt to lose, a first attempt at home is a lot to risk on it.</li>
        <li><strong>Deep damage.</strong> Creases, dents, corner and edge lifts, holo lifting, water damage and warping take careful, repeated rounds of work. Some damage can&apos;t be fixed by anyone; see <Link href="/what-we-can-fix">What We Can Fix</Link>.</li>
        <li><strong>Slabbed cards.</strong> Opening a graded holder permanently ends its certification and exposes the card to added risk. At The Card Doc, slab cracking is a separate $7-per-card add-on with its own signed Slab Removal Authorization.</li>
        <li><strong>Cards headed for grading.</strong> Every restoration at The Card Doc finishes with full prep, and cards come back in fresh penny sleeves and Card Savers, ready for you to submit to the grader of your choice.</li>
      </ul>
      <p>Sending a card in also means a second set of eyes before any work starts. Every card is inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched (you cover shipping both ways). If a card only needs a clean, we downgrade it to <Link href="/prep">Prep</Link> so you don&apos;t overpay.</p>

      <h2>What the kits include</h2>
      <p>The Card Doc shop carries four kits: The Official Card Doc Restoration Kit, the Card Doc Official Crease Kit, the Essential Restoration Kit and The Starter Kit. Tools and supplies are also sold on their own, including The Card Doc Roller Tool, Doc&apos;s Crease Tool, the Card Doc Clamp Kit, The Card Doc Card Cleaning Spray, The Card Doc Card Polish, clamping paper and exam gloves.</p>
      <p>Each product page lists exactly what comes with it, so check that list before you buy. Kit sales are final; defective or missing items are replaced or refunded. Kits ship in the US at cost plus $2 handling.</p>

      <h2>The risks are the same at home</h2>
      <p>Our <Link href="/terms">Terms of Service</Link> list what restoration can do to a card, and that list doesn&apos;t change because the work happens at your kitchen table. Restoration can:</p>
      <ul>
        <li>permanently alter a card</li>
        <li>reveal or worsen existing damage</li>
        <li>change its appearance</li>
        <li>reduce its market value</li>
        <li>lead a grader to reject it, downgrade it or classify it as altered</li>
      </ul>
      <p>The Terms also name specific changes: new or worse creasing, dents, scratches, gloss and surface changes, foil or ink lifting, staining, warping, whitening, chipping, tearing and delamination. In rare cases a card can become non-gradeable or be destroyed.</p>
      <p>They are just as direct about products. Even a product used correctly can damage an unsuitable or already weakened card. Restoration you do yourself is at your own risk, and no product is guaranteed to be grading-safe, reverse damage or raise a card&apos;s grade or value. Follow the instructions and warnings that come with each product.</p>

      <h2>Graders decide what counts as altered</h2>
      <p>Whether a card was cleaned at home or restored by a professional, the grading company decides what is acceptable, what counts as cleaning and what counts as altered. Each grader makes that call under its own rules, and those rules can change. Nobody can honestly tell you the odds of a card being flagged, and nobody can promise a grade. If a card&apos;s original graded status matters more to you than how it looks, leaving it as it is stays a real option.</p>

      <h2>Not sure? Ask first</h2>
      <p>DM a photo of the front, back and close-ups of the damage to <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for an honest read before you spend anything, on a kit or a service. For how professional work is done, see the <Link href="/guides/card-restoration">card restoration guide</Link>.</p>
      <div className="mt-8 flex flex-col gap-3 sm:flex-row [&_a]:!font-extrabold [&_a]:!text-ink [&_a]:!no-underline">
        <Link href="/tier-selection" className={cta({ size: "lg" })}>
          See restoration pricing
          <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
        </Link>
        <Link href="/shop" className={cta({ tone: "outline", size: "lg" })}>
          Shop DIY kits
        </Link>
      </div>
    </GuidePage>
  );
}
