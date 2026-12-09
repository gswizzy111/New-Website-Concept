import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import mantlePair from "@/public/home/mantle-pair.jpg";
import charizardPsa from "@/public/home/charizard-psa.jpg";

const PATH = "/guides/how-to-tell-if-a-card-was-restored";
const DESCRIPTION =
  "How to tell if a card has been pressed or restored: what hobby writers say to look for, what to ask the seller, and why buying graded helps.";

// Sources summarized below (checked December 2026). Re-read them before
// changing any sentence that says what they say.
const BECKETT_PRESSING = "https://www.beckett.com/news/how-tell-sports-card-pressing/";
const BECKETT_ALTERATIONS = "https://www.beckett.com/news/sports-card-alterations-hiding-in-plain-sight/";
const CARDLINES = "https://cardlines.com/pokemon-cards-restored-or-altered/";
const SI_CARD_CARE = "https://www.si.com/collectibles/card-care-vs-card-alteration-where-is-the-line";
const PSA_STANDARDS = "https://www.psacard.com/resources/gradingstandards";
const BECKETT_TRIMMING = "https://www.beckett.com/news/sports-card-trimming-how-to-spot-it-and-avoid-it/";
const SCD_CARD_DOCTORS = "https://www.sportscollectorsdaily.com/tag/card-doctors/";

export const metadata: Metadata = withOg(PATH, {
  title: "How to Tell If a Card Has Been Pressed or Restored | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: mantlePair,
  alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove",
});

const FAQ: GuideFaq[] = [
  {
    q: "How can you tell if a card has been pressed?",
    a: "Beckett suggests reflecting a proper lamp off the card's surface and tilting it, which reveals most pressed wrinkles and creases. It also says a pressed crease can leave the stock thinner at the crease, and a loupe may show bare stock where the crease broke the surface. You may not feel anything with your finger.",
  },
  {
    q: "Is a restored card a fake?",
    a: "No. A restored card is still the original card. What matters is whether the buyer knows it was restored, so they can decide and price it fairly.",
  },
  {
    q: "Does a graded card mean it was never restored?",
    a: "It helps, but it isn't proof. Graders decide under their own rules, and Cardlines cautions that a numeric grade on a card whose restoration went undetected can suggest more than it should. An Authentic Altered label confirms the card is real but, as SI notes, doesn't say what was done.",
  },
  {
    q: "Does The Card Doc tell customers to disclose restoration?",
    a: "Yes. Our guides tell customers who sell a restored card to say so in the listing and describe what was done.",
  },
  {
    q: "Is The Card Doc one of the \"card doctors\" I've read about?",
    a: "No. In hobby slang, \"card doctors\" are people who alter cards, for example by trimming or recoloring, and resell them without saying so. Sports Collectors Daily has covered them under its \"card doctors\" tag. The Card Doc is a restoration and prep business, and our guides tell customers who sell a restored card to say so in the listing and describe what was done.",
  },
];

export default function HowToTellIfRestoredGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="Spotting a Restored Card"
      title="How to Tell If a Card Was Restored or Pressed"
      headline="How to Tell If a Card Has Been Pressed or Restored: A Guide for Buyers"
      description={DESCRIPTION}
      lead="We restore cards for a living, and we still think every buyer should know what they're paying for. This guide covers what hobby writers say to look for, what to ask a seller, and why the simplest protection is a seller who tells you."
      photos={[
        { src: mantlePair, alt: "A cracked Mickey Mantle baseball card in a black glove next to the same card after restoration in a blue glove", caption: "Fine lines are still visible up close: restoration reduces damage, it doesn't erase a card's history." },
        { src: charizardPsa, alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove" },
      ]}
      faq={FAQ}
      ctaHref="/guides/psa-altered-cards"
      ctaLabel="What graders call altered"
      datePublished="2026-12-08T23:07:40-05:00"
    >
      <h2>Why it matters</h2>
      <p>A restored card is still the real card. Restoration isn&apos;t the problem. Not knowing about it is. If you pay a clean-card price for a card that was pressed or cleaned, you may be overpaying, and you may find out the hard way when you send it in for grading.</p>
      <p>Grading companies set their own rules here. PSA, CGC Cards and Beckett each say they won&apos;t give a numeric grade to a card they find restored or altered, and PSA and CGC Cards name pressing and cleaning specifically. Collectibles On SI <a href={SI_CARD_CARE} target="_blank" rel="noopener noreferrer">notes</a> that PSA treats crease or wrinkle pressing on sports cards as alteration. For each grader&apos;s published policy, with links, read <Link href="/guides/psa-altered-cards">what graders call altered</Link>.</p>

      <h2>What hobby writers say to look for</h2>
      <p>None of these signs is proof on its own, and careful work can be hard to see. Here is what published hobby sources describe:</p>
      <ul>
        <li><strong>Reflected light.</strong> Beckett&apos;s <a href={BECKETT_PRESSING} target="_blank" rel="noopener noreferrer">article on pressing</a> says that examining a card under a proper lamp, reflecting the light off its surface, will reveal most pressed wrinkles and creases. Its <a href={BECKETT_ALTERATIONS} target="_blank" rel="noopener noreferrer">piece on alterations</a> adds that tilting the card under a light can show wrinkles, pressing and changes in gloss.</li>
        <li><strong>Touch isn&apos;t enough.</strong> The same Beckett article says that on a pressed crease, if you run your finger across the surface, you will not feel anything.</li>
        <li><strong>Thinner stock at the crease.</strong> Beckett says that looking at the card&apos;s edge can show the stock thinning near a pressed crease, because the card stock has been pressed thinner there.</li>
        <li><strong>Magnification.</strong> Beckett says a loupe may show bare stock where a crease broke the surface, sometimes with color added.</li>
        <li><strong>Evidence that stays.</strong> <a href={CARDLINES} target="_blank" rel="noopener noreferrer">Cardlines</a> says pressing can make a crease far less obvious but cannot undo the structural damage, so evidence may remain under angled light or magnification. It also lists signs such as unusual gloss, reshaped edges and recoloring.</li>
      </ul>

      <h2>Trimming</h2>
      <p>Trimming means cutting down a card&apos;s edges, for example to hide edge wear or improve centering. Graders treat it as alteration. PSA&apos;s <a href={PSA_STANDARDS} target="_blank" rel="noopener noreferrer">grading standards</a> say it will not grade cards that bear evidence of trimming, and list it as code N1, Evidence of Trimming. PSA describes the signs as a hooked appearance along the edge, unusually sharp or uncommon edges for the issue, an inconsistent tone to the color of the edge, or a wavy, unnatural look to the edges.</p>
      <p>Beckett&apos;s <a href={BECKETT_TRIMMING} target="_blank" rel="noopener noreferrer">article on trimming</a> says not to rely on a ruler, because a trimmed card doesn&apos;t have to be undersized. Instead, it suggests checking all four edges for consistency, holding a finger behind an edge to make waviness easier to see, watching for corners that stick out past the edge, and following each edge end to end with a 10x loupe: a trimmed edge can look smooth and lack the normal texture of the stock. It also says edges differ by brand and era, so compare against known good copies of the same card. In hobby coverage such as Sports Collectors Daily&apos;s <a href={SCD_CARD_DOCTORS} target="_blank" rel="noopener noreferrer">card doctors</a> tag, trimming shows up alongside recoloring as a way cards were altered and resold.</p>
      <p>Our <Link href="/about">About page</Link> lists what we never do: &ldquo;Recolor or repaint&rdquo;, &ldquo;Apply adhesives&rdquo;, &ldquo;Add or replace material&rdquo;.</p>

      <h2>Ask the seller directly</h2>
      <p>The easiest check is a plain question: &ldquo;Has this card been pressed, cleaned or restored in any way?&rdquo; Ask it in writing, before you pay, on the platform where you&apos;re buying. A clear yes or no is a good sign either way. A dodge is an answer too.</p>
      <p>Beckett&apos;s alterations piece gives practical advice for buyers: slow down, ask the dealer before taking a card out of its holder and look at it under a light, pass on an online card if you can&apos;t get high-resolution images, buy from reputable dealers who accept returns, and have high-dollar cards professionally reviewed.</p>

      <h2>Buy graded, from reputable graders</h2>
      <p>For a card where condition drives the price, a slab from an established grading company is a strong layer of protection: someone whose job is judging cards has looked at it under their own published rules. Check the certification number on the grader&apos;s website to make sure the card and label match.</p>
      <p>A slab isn&apos;t a guarantee, though. Cardlines cautions that a numeric grade on a card whose restoration went undetected can suggest its condition was independently verified. And an Authentic Altered label confirms the card is genuine, but SI notes that PSA&apos;s label doesn&apos;t say what the alteration was. Asking the seller still matters.</p>

      <h2>Sellers of restored cards should say so</h2>
      <p>Cardlines puts it simply: a seller should clearly state that a card was restored and, where possible, describe the work. We agree. Our guides tell customers who sell a restored card to say so in the listing and describe what was done, whether the card is raw or later graded as Authentic Altered. A buyer who knows can decide and price it fairly.</p>
      <p>That holds for our own work too. At The Card Doc we add no material and only work with what&apos;s already on the card. We never recolor or repaint, apply adhesives, or add or replace material. That doesn&apos;t make a restored card the same as an untouched one, and graders decide under their own rules, so no grade is ever guaranteed. A card we restore is still a restored card, and the next buyer should hear that from the seller.</p>

      <h2>A quick buyer&apos;s checklist</h2>
      <ol>
        <li>Ask the seller in writing whether the card has been pressed, cleaned or restored.</li>
        <li>Look at it under a lamp, tilting it so the light reflects off the surface, and check the edges near any crease.</li>
        <li>Use a loupe on anything that looks off, and ask for high-resolution photos when buying online.</li>
        <li>For valuable cards, prefer graded cards from established graders and check the certification number.</li>
        <li>Buy from sellers who accept returns.</li>
      </ol>
      <p>Want to know how graders treat pressing and cleaning? Read <Link href="/guides/psa-altered-cards">what graders call altered</Link>. Own a damaged card and want it restored? See current tiers and pricing on the <Link href="/tier-selection">card restoration page</Link>.</p>
    </GuidePage>
  );
}
