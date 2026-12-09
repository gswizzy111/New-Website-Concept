import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import mantleInHand from "@/public/about/mantle-in-hand.jpg";
import charizardPsa from "@/public/home/charizard-psa.jpg";

const PATH = "/guides/how-to-ship-trading-cards";
const DESCRIPTION =
  "How to ship trading cards safely, for restoration or grading: penny sleeve, Card Saver 1 or toploader, cardboard sandwich, tracking and insurance.";

export const metadata: Metadata = withOg(PATH, {
  title: "How to Ship Trading Cards Safely | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charizardPsa,
  alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "What's the safest way to pack a trading card for shipping?",
    a: "Place each card in a penny sleeve, then inside a Card Saver 1 or toploader. Sandwich the holders between two pieces of rigid cardboard. Wrap in bubble wrap and seal inside a padded mailer or small box so nothing shifts.",
  },
  {
    q: "Do I need shipping insurance?",
    a: "It's your choice. Shipping insurance is optional and never included automatically: at checkout you either buy it or decline it. We do not currently insure customer cards while they are in our possession, and a declared value is not insurance.",
  },
  {
    q: "Who pays for shipping?",
    a: "You do, at checkout. With a prepaid label, the price covers shipping to us and return shipping back to you. If you ship your cards yourself, you pay for the trip back when you order, and we ship them back with a tracked label.",
  },
  {
    q: "Do you send my cards to PSA after the work is done?",
    a: "No. We ship your cards back to you in a fresh penny sleeve and Card Saver, and you submit to PSA, BGS, CGC or any grader yourself.",
  },
];

export default function HowToShipTradingCardsGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="How to Ship Trading Cards"
      title="How to Ship Trading Cards Safely"
      headline="How to Ship Trading Cards Safely, for Restoration or Grading"
      description={DESCRIPTION}
      lead="A card that leaves your hands in good shape should arrive in good shape. Good packing, tracking and the right coverage do most of the work. This guide covers how to pack cards, how to ship them to The Card Doc, and how they come back to you ready for grading."
      photos={[
        { src: mantleInHand, alt: "A Mickey Mantle baseball card after restoration, held in a blue glove" },
        { src: charizardPsa, alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration tiers"
    >
      <h2>Before you pack</h2>
      <p>Take your own dated photos of each card first: front, back, corners and edges, and the slab if it has one. Our <Link href="/terms">Terms of Service</Link> ask customers to keep these before shipping, along with packing records. They help if anything is ever in question later.</p>
      <p>The Card Doc accepts orders from within the US only. Puerto Rico is fine; it&apos;s treated as domestic US for shipping and ordering. We can&apos;t accept cards from other countries.</p>

      <h2>How to pack trading cards for shipping</h2>
      <p>These are the same packing steps we give every customer:</p>
      <ol>
        <li>Place each card in a penny sleeve, then inside a Card Saver 1 or toploader.</li>
        <li>Sandwich the holders between two pieces of rigid cardboard.</li>
        <li>Wrap in bubble wrap and seal inside a padded mailer or small box so nothing shifts.</li>
      </ol>
      <p>A few things to avoid: loose cards, exposed tape or adhesive, and makeshift materials that touch the card&apos;s surface.</p>

      <h2>Choose how to ship</h2>
      <p>At checkout you pick one of two ways to send your cards in:</p>
      <ul>
        <li><strong>Buy a prepaid shipping label (recommended).</strong> We generate a prepaid label and email it to you. Print, tape it on, and drop it off. Includes tracking. Insured shipping and signature confirmation are optional add-ons at checkout. The price covers shipping to us and return shipping back to you.</li>
        <li><strong>Ship them yourself.</strong> Use your own carrier and packaging. We&apos;ll send you our shipping address after checkout. Be sure to use a tracked, insured method. You pay for the return trip when you order. We recommend USPS Priority Mail.</li>
      </ul>
      <p>Local to Ridgewood, NJ? Book on the site, select &ldquo;I&apos;ll ship them myself&rdquo; at checkout, then message <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram to schedule your drop-off.</p>

      <h2>Tracking, signature and declared value</h2>
      <p>If you ship on your own, three carrier features are worth knowing:</p>
      <ul>
        <li><strong>Tracking.</strong> USPS includes tracking with Priority Mail and Ground Advantage, among other services (<a href="https://www.usps.com/ship/insurance-extra-services.htm" target="_blank" rel="noopener noreferrer">USPS Insurance &amp; Extra Services</a>).</li>
        <li><strong>Signature confirmation.</strong> USPS Signature Confirmation requires a signature at delivery and keeps a delivery record you can request.</li>
        <li><strong>Insurance or declared value.</strong> USPS Priority Mail includes up to $100 of insurance, with more coverage usually available. UPS covers eligible shipments up to $100 and lets you declare a higher value when you create the shipment (<a href="https://www.ups.com/us/en/support/shipping-support/shipping-services/package-protection" target="_blank" rel="noopener noreferrer">UPS package protection</a>).</li>
      </ul>
      <p>For a card worth more than $5,000, we strongly recommend insured, tracked shipping with signature confirmation.</p>

      <h2>Shipping insurance is your choice</h2>
      <p>Shipping insurance is optional and never automatic. Every restoration and prep checkout asks you to buy it or decline it. What you can insure through us depends on the order:</p>
      <ul>
        <li><strong>Restoration with a prepaid label:</strong> insure the trip to us, or insure both ways.</li>
        <li><strong>Restoration you ship yourself:</strong> insure the trip back to you.</li>
        <li><strong>Prep:</strong> insurance through us covers our prepaid label&apos;s trip to us. Shipping it yourself, you can insure the package with your carrier.</li>
      </ul>
      <p>We do not currently insure customer cards while they are in our possession. The value you declare sets your tier and price; it is not an insurance policy or a promise of reimbursement.</p>

      <h2>When your package arrives</h2>
      <p>We collect from our PO Box once daily. Carrier tracking saying &ldquo;Delivered&rdquo; means it reached our PO Box. Your order switches to Cards Received once we open your box, log every card, and take &ldquo;before&rdquo; photos. Allow 1 to 3 business days after carrier delivery for check-in. Turnaround estimates don&apos;t include shipping transit time.</p>

      <h2>How your cards ship back</h2>
      <p>Your cards come back in a fresh penny sleeve and Card Saver, wrapped in a bubble mailer between two protective &ldquo;ding defender&rdquo; plates. Cracked slabs return raw in Card Savers, ready to resubmit. Your return tracking number appears on your order when it ships.</p>
      <p>When the package arrives, inspect it, keep the packaging, and look over the front, back, corners and edges. Report any problem within five calendar days by emailing thecarddoc1@gmail.com with your order number and clear photos.</p>

      <h2>Shipping cards for grading</h2>
      <p>We don&apos;t submit to graders for you. Your cards come back to you, and you submit to PSA, BGS, CGC or any grader yourself. When you send them on, follow that grader&apos;s own packing and submission instructions.</p>
      <p>If your cards only need a clean before grading, see <Link href="/prep">PSA prep</Link>. If they need real work first, see the current <Link href="/tier-selection">restoration tiers</Link>.</p>
    </GuidePage>
  );
}
