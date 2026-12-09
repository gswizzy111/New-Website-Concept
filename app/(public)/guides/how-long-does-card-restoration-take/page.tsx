import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import { getLiveTiers, tierTurnaround } from "@/lib/live-tiers";
import { getRestorationsOpen } from "@/lib/store-config";
import { SLOT_HOLD_MINUTES } from "@/lib/tier-slots";
import mantlePair from "@/public/home/mantle-pair.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";
import garchomp from "@/public/home/garchomp.jpg";

// Turnarounds are the admin's live settings (restoration_settings via
// getLiveTiers(), the defaults when unreadable, as in preview mode), read per
// request like /tier-selection, so this page never shows a stale estimate.
export const dynamic = "force-dynamic";

const PATH = "/guides/how-long-does-card-restoration-take";
const DESCRIPTION =
  "How long card restoration takes at The Card Doc: current turnaround by tier, when the clock starts, shipping both ways, slots and the waitlist.";

export const metadata: Metadata = withOg(PATH, {
  title: "How Long Does Card Restoration Take? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
});

const holdTime = SLOT_HOLD_MINUTES === 60 ? "an hour" : `${SLOT_HOLD_MINUTES} minutes`;

const FAQ: GuideFaq[] = [
  {
    q: "How long does card restoration take?",
    a: "It depends on the tier you pick. Each tier has its own turnaround estimate, shown on the restoration page, and higher tiers move your cards through faster. Every tier gets the same work.",
  },
  {
    q: "Does the turnaround include shipping?",
    a: "No. The estimate starts when your order reaches Cards Received (or on arrival for Fast Pass) and doesn't include shipping time in either direction. Checkout shows an estimated number of business days for each shipping option.",
  },
  {
    q: "Is the turnaround time guaranteed?",
    a: "No. Turnaround times are rough estimates, not a promise. Order volume, card condition, shipping delays and holidays can all affect them, and delays don't entitle you to a refund or cancellation.",
  },
  {
    q: "What if the tier I want is sold out?",
    a: "Each tier takes a limited number of orders, and a tier with none left shows Sold Out until its slots open again. Other tiers may still have room. When restorations are closed altogether, you can join the waitlist on the restoration page.",
  },
];

export default async function HowLongRestorationGuide() {
  const [tiers, restorationsOpen] = await Promise.all([getLiveTiers(), getRestorationsOpen()]);
  const fastPass = tiers.find((t) => t.id === "fast_pass");

  return (
    <GuidePage
      path={PATH}
      crumb="Restoration Turnaround"
      title="How Long Does Card Restoration Take?"
      headline="How Long Does Card Restoration Take? Turnaround by Tier, Shipping and Slots"
      description={DESCRIPTION}
      lead="Card restoration time at The Card Doc comes down mostly to one choice: the tier. Each tier has its own turnaround estimate, and the clock starts once your cards are checked in, not when you order. Here is how the whole trip adds up, from your mailbox and back."
      photos={[
        { src: mantlePair, alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove", caption: "Mickey Mantle, before and after restoration" },
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during PSA prep" },
        { src: garchomp, alt: "A Garchomp holo Pokémon card corner, before and after restoration" },
      ]}
      faq={FAQ}
      ctaHref="/tier-selection"
      ctaLabel="See restoration pricing"
    >
      {!restorationsOpen && (
        <p>
          <strong>Restorations are closed right now.</strong> Turnaround times are still shown on the{" "}
          <Link href="/tier-selection">restoration page</Link>, where you can join the waitlist to hear when we reopen.
        </p>
      )}

      <h2>Card restoration turnaround by tier</h2>
      <p>These are the current estimates, the same ones each tier shows on the restoration page:</p>
      <ul>
        {tiers.map((t) => (
          <li key={t.id}>
            <strong>{t.name}:</strong> {tierTurnaround(t).replace(/\u2013/g, " to ")} (est.)
          </li>
        ))}
      </ul>
      {fastPass && <p>{fastPass.name} skips the restoration queue, and its estimate starts as soon as your cards arrive.</p>}
      <p>Every tier gets the same work. A faster tier costs more because you pay for speed and the card value each tier accepts, never for extra care.</p>
      <p>All turnaround times are rough estimates, not a guarantee. Order volume, card condition, shipping delays and holidays can all move them.</p>

      <h2>When the clock starts</h2>
      <p>Turnaround estimates start when your order status changes to Cards Received (for Fast Pass, on arrival). They don&apos;t include shipping time in either direction.</p>
      <p>We collect from our PO Box once a day. When carrier tracking says Delivered, your package has reached the PO Box. Allow 1 to 3 business days after delivery for check-in: we open your box, log every card and take before photos, and then your status switches to Cards Received.</p>

      <h2>Shipping both ways</h2>
      <p>Shipping sits on top of the tier estimate, once on the way in and once on the way back. Checkout quotes live rates from your ZIP code and shows an estimated number of business days for each option. With our prepaid label, the price covers the trip to us and the trip back. If you ship the cards yourself, you pay only for the return.</p>
      <p>If an order has cards on more than one tier, each tier comes back in its own package by default, so each ships when that tier&apos;s cards are done. You can choose to have everything shipped back together in one package instead.</p>
      <p>We take orders from the US and Puerto Rico only.</p>

      <h2>What happens while your cards are here</h2>
      <p>Every card is inspected on arrival. If we can&apos;t improve a restoration card, we refund the service cost and ship it back untouched. If a card only needs a clean, we downgrade it to Prep so you don&apos;t overpay.</p>
      <p>The work itself is gentle rounds of humidity, tool work, pressing and resting in clamps. Multiple rounds are normal and already built into your turnaround estimate. Every restoration finishes with full prep.</p>
      <p>Your order page follows each step: Awaiting Cards, Cards Received, In Progress, Completed, Shipped Back and Delivered. Return tracking shows on your order once it ships. Want a check-in? Hit Request an Update on your order page, and the technician working on your card replies within 1 to 2 business days.</p>

      <h2>Slots, sold-out tiers and the waitlist</h2>
      <p>Each tier takes a limited number of orders at a time. One slot is one order, however many cards are in it. The restoration page shows how many slots each tier has left, and a tier that runs out shows Sold Out.</p>
      <p>Starting checkout holds your slot for {holdTime} while you pay, and the payment page closes after the same time.</p>
      <p>When restorations are closed, the restoration page still shows every tier and lets you join the waitlist. We&apos;ll notify you the moment we start accepting new restoration orders.</p>

      <h2>Putting it together</h2>
      <p>To estimate the whole trip, add four pieces: shipping to us, 1 to 3 business days for check-in, your tier&apos;s estimate, and shipping back. The tier is the part you control, so pick the one whose turnaround fits your timeline and your card&apos;s value.</p>
      <p>
        Not sure a card is worth restoring? DM photos to{" "}
        <a href="https://www.instagram.com/the_card_doc" target="_blank" rel="noopener noreferrer">@the_card_doc</a> on Instagram for a free, honest read first. Read the <Link href="/guides/card-restoration">card restoration guide</Link> and <Link href="/how-it-works">how it works</Link>. Just need a clean before grading? See <Link href="/prep">PSA prep</Link>. When you&apos;re ready, current turnaround and open slots are on the <Link href="/tier-selection">restoration page</Link>.
      </p>
    </GuidePage>
  );
}
