import type { Metadata } from "next";
import Link from "next/link";
import { GuidePage, type GuideFaq } from "@/components/marketing/guide";
import { canonical, withOg } from "@/lib/seo";
import charizardPsa from "@/public/home/charizard-psa.jpg";
import prepMicroscope from "@/public/home/prep-microscope.jpg";

const PATH = "/guides/psa-vs-bgs-vs-cgc-vs-tag";
const DESCRIPTION =
  "PSA vs BGS vs CGC vs TAG: how each grader's scale, top labels and altered-card policy compare, and which grading company is best for your cards.";

export const metadata: Metadata = withOg(PATH, {
  title: "PSA vs BGS vs CGC vs TAG: Which Grading Company Is Best? | The Card Doc",
  description: DESCRIPTION,
  alternates: canonical(PATH),
}, {
  src: charizardPsa,
  alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove",
});

/** An outside source, opened in a new tab. */
function Src({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

const SOURCES = {
  psaStandards: "https://www.psacard.com/resources/gradingstandards",
  psaHalf: "https://sportscollectorsdigest.com/cards/psa-half-grades",
  psaPricing: "https://www.psacard.com/services/tradingcardgrading",
  psaUpdates: "https://www.psacard.com/info/submission-updates",
  bgsStandards: "https://www.beckett.com/grading-standards",
  bgsBlack: "https://www.beckett.com/news/introducing-bgs-black/",
  bgsFaq: "https://www.beckett.com/grading/faq",
  bgsPricing: "https://www.beckett.com/grading",
  bgsSubgrades: "https://sportscollectorsdigest.com/beckett-making-grading-progress-after-purchase-by-collectors-return-to-its-roots",
  beckettSale: "https://www.espn.com/espn/story/_/id/47319181/psa-parent-company-buys-card-grading-rival-beckett",
  cgcScale: "https://www.cgccards.com/card-grading/grading-scale/",
  cgcTcg: "https://www.cgccards.com/card-grading/trading-card-grading",
  cgcSubgrades: "https://www.cgccards.com/news/article/9814/perfect-10-subgrades/",
  cgcLetter: "https://www.cgccards.com/news/article/14762/",
  cgcPricing: "https://www.cgccards.com/submit/services-fees/cgc-grading/",
  tagScale: "https://taggrading.com/pages/scale",
  tagDig: "https://help.taggrading.com/en/articles/6747781-what-is-the-tag-dig-report",
  tagAltered: "https://help.taggrading.com/en/articles/6747709-how-does-tag-handle-trimmed-or-altered-cards",
  tagCleaning: "https://help.taggrading.com/en/articles/6747759-does-tag-clean-cards-before-grading-or-slabbing",
  tagAccepts: "https://help.taggrading.com/en/articles/6712887-what-can-i-grade-with-tag",
  tagPricing: "https://taggrading.com/pages/pricing",
  gemrate: "https://www.si.com/collectibles/over-26-million-cards-graded-in-2025-how-the-market-exploded",
};

const FAQ: GuideFaq[] = [
  {
    q: "Which grading company is best?",
    a: "There isn't one answer. PSA grades by far the most cards, CGC is second by volume and started with trading card games, BGS gives four subgrades on every card, and TAG gives a 1000-point score with a detailed digital report. Pick the grader whose slabs sell best for your kind of card, then compare current prices and turnaround on each grader's own site.",
  },
  {
    q: "Is a BGS 9.5 the same as a PSA 10?",
    a: "Not exactly. Beckett calls a 9.5 Gem Mint and saves 10 for Pristine, while PSA calls a 10 Gem Mint. The scales use different standards, so compare sold prices for the exact card and grade rather than treating the numbers as equal.",
  },
  {
    q: "Do graders accept cleaned cards?",
    a: "Each grader draws its own line. PSA lists whitening borders and using a solution to remove stains under its N7 cleaning code, while TAG suggests gently wiping cards with a microfiber cloth before you submit. Read each grader's policy, and know that prep is a surface clean with nothing restorative.",
  },
  {
    q: "Do you submit my cards to the grader for me?",
    a: "No. Cards come back to you in a fresh penny sleeve and Card Saver, and you submit to PSA, BGS, CGC or any grader yourself.",
  },
];

export default function GraderComparisonGuide() {
  return (
    <GuidePage
      path={PATH}
      crumb="PSA vs BGS vs CGC vs TAG"
      title="PSA vs BGS vs CGC vs TAG: Which Grading Company Is Best?"
      headline="PSA vs BGS vs CGC vs TAG: Which Grading Company Is Best?"
      description={DESCRIPTION}
      lead="All four graders put your card in a slab with a number on it, but they don't score it the same way, they don't reward the same things, and they don't sell the same in every market. Here's how they compare, with links to each grader's own pages."
      photos={[
        { src: charizardPsa, alt: "A Charizard Gold Star card in a PSA slab, held in a blue glove" },
        { src: prepMicroscope, alt: "Cleaning the back of a Pokémon card under a digital microscope during prep" },
      ]}
      faq={FAQ}
      ctaHref="/prep"
      ctaLabel="See PSA prep pricing"
    >
      <h2>The short version</h2>
      <p>
        Every grader below uses a 1 to 10 scale, and every one has something above a plain 10 or a way to tell two 10s apart. The real differences are subgrades, half points, how much detail you get back, and how each one treats altered cards. Grading volume also matters when you sell: in 2025, PSA graded 71.8% of the cards graded by the major companies and CGC 18.4%, according to GemRate data reported by <Src href={SOURCES.gemrate}>Sports Illustrated</Src>.
      </p>

      <div className="mb-6 overflow-x-auto rounded-[22px] border border-line bg-white">
        <table className="w-full min-w-[40rem] border-collapse text-left text-[15px] leading-snug">
          <caption className="sr-only">PSA, BGS, CGC and TAG compared</caption>
          <thead>
            <tr className="border-b border-line">
              <th scope="col" className="p-4 font-extrabold text-ink"></th>
              <th scope="col" className="p-4 font-extrabold text-ink">PSA</th>
              <th scope="col" className="p-4 font-extrabold text-ink">BGS (Beckett)</th>
              <th scope="col" className="p-4 font-extrabold text-ink">CGC</th>
              <th scope="col" className="p-4 font-extrabold text-ink">TAG</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line text-ink-soft">
            <tr>
              <th scope="row" className="p-4 font-bold text-ink">Scale</th>
              <td className="p-4">1 to 10</td>
              <td className="p-4">1 to 10</td>
              <td className="p-4">1 to 10</td>
              <td className="p-4">1 to 10, plus a 100 to 1000 TAG Score</td>
            </tr>
            <tr>
              <th scope="row" className="p-4 font-bold text-ink">Half points</th>
              <td className="p-4">1.5 to 8.5 (no 9.5)</td>
              <td className="p-4">Yes, including 9.5</td>
              <td className="p-4">Yes, including 9.5</td>
              <td className="p-4">Yes, except between 9 and 10</td>
            </tr>
            <tr>
              <th scope="row" className="p-4 font-bold text-ink">Subgrades</th>
              <td className="p-4">None</td>
              <td className="p-4">Four on every card</td>
              <td className="p-4">On request (check current services)</td>
              <td className="p-4">Eight, in the TAG Score report</td>
            </tr>
            <tr>
              <th scope="row" className="p-4 font-bold text-ink">Top label</th>
              <td className="p-4">Gem Mint 10</td>
              <td className="p-4">Pristine 10; Black Label for four 10 subgrades</td>
              <td className="p-4">Pristine 10 (gold label)</td>
              <td className="p-4">Pristine 10 (990 to 1000)</td>
            </tr>
            <tr>
              <th scope="row" className="p-4 font-bold text-ink">Altered cards</th>
              <td className="p-4">No-grade code; Authentic Altered if requested</td>
              <td className="p-4">Not cased; review fee charged</td>
              <td className="p-4">Authentic Altered</td>
              <td className="p-4">Not graded</td>
            </tr>
            <tr>
              <th scope="row" className="p-4 font-bold text-ink">Pricing</th>
              <td className="p-4"><Src href={SOURCES.psaPricing}>PSA pricing</Src></td>
              <td className="p-4"><Src href={SOURCES.bgsPricing}>Beckett pricing</Src></td>
              <td className="p-4"><Src href={SOURCES.cgcPricing}>CGC pricing</Src></td>
              <td className="p-4"><Src href={SOURCES.tagPricing}>TAG pricing</Src></td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        Grading fees and service levels change often, so we don&apos;t list prices here. Check each grader&apos;s pricing page before you send cards in.
      </p>

      <h2>PSA</h2>
      <p>
        PSA gives one overall grade from 1 to 10 with no subgrades. Half points run from 1.5 to 8.5, and there is no 9.5, so a card is either a 9 or a 10 (<Src href={SOURCES.psaHalf}>Sports Collectors Digest</Src>). Gem Mint 10 is the top grade.
      </p>
      <p>
        On altered cards, PSA&apos;s <Src href={SOURCES.psaStandards}>grading standards</Src> use no-grade codes: N1 for trimming, N2 for restoration, N3 for recoloring, N5 for altered stock (including crease pressing, scratch removal or added gloss) and N7 for cleaning, which covers whitening borders or using a solution to remove wax, gum or tobacco stains. Those cards can be slabbed as Authentic Altered only if you ask for it on the submission form.
      </p>
      <p>
        PSA grades the most cards overall. In 2025 its trading card and non-sports grading rose 97% while its sports grading was nearly flat (<Src href={SOURCES.gemrate}>Sports Illustrated</Src>). Its service levels changed several times in 2026, so check PSA&apos;s <Src href={SOURCES.psaUpdates}>submission updates</Src> and <Src href={SOURCES.psaPricing}>pricing page</Src> first.
      </p>

      <h2>BGS (Beckett)</h2>
      <p>
        Beckett grades every card on centering, corners, edges and surface and gives a final grade in half points (<Src href={SOURCES.bgsStandards}>Beckett grading standards</Src>). A 9.5 is Gem Mint and a 10 is Pristine. A card with four 10 subgrades gets the Black Label, which Beckett says is for modern cards only (<Src href={SOURCES.bgsBlack}>Beckett</Src>).
      </p>
      <p>
        Beckett&apos;s <Src href={SOURCES.bgsFaq}>grading FAQ</Src> says a card that appears altered, restored or counterfeit is charged a review fee and returned without being cased. PSA&apos;s parent company, Collectors, bought Beckett in December 2025 (<Src href={SOURCES.beckettSale}>ESPN</Src>), and Beckett has said it is keeping subgrades and the Black Label (<Src href={SOURCES.bgsSubgrades}>Sports Collectors Digest</Src>). Beckett grades sports, gaming and non-sports cards; see its <Src href={SOURCES.bgsPricing}>grading page</Src> for current services and pricing.
      </p>

      <h2>CGC</h2>
      <p>
        CGC uses a 10-point scale with half points. Gem Mint 10 is a 10 with one criterion short of perfect, and Pristine 10 is for cards that look flawless under 10x magnification, with a special gold label (<Src href={SOURCES.cgcScale}>CGC grading scale</Src>). A 2022 CGC notice says subgrades can be requested and are printed on every card that earns its top 10, then called Perfect 10 (<Src href={SOURCES.cgcSubgrades}>CGC</Src>); check its services page for current options.
      </p>
      <p>
        If a card is authentic but altered, such as trimmed or recolored, CGC prints Authentic Altered in the grade box (<Src href={SOURCES.cgcScale}>CGC</Src>). CGC entered cards with trading card games in 2020 and added sports soon after (<Src href={SOURCES.cgcLetter}>CGC</Src>), and its <Src href={SOURCES.cgcTcg}>TCG grading</Src> covers Pokémon, Magic: The Gathering, Yu-Gi-Oh! and more. Current fees are on its <Src href={SOURCES.cgcPricing}>services and fees page</Src>.
      </p>

      <h2>TAG</h2>
      <p>
        TAG gives a standard 1 to 10 grade plus a TAG Score from 100 to 1000. A score of 950 to 989 is Gem Mint 10, and 990 to 1000 is Pristine (<Src href={SOURCES.tagScale}>TAG grading scale</Src>). Every slab links to a DIG report with high-resolution images, and the TAG Score report breaks the card into eight subgrades: front and back centering, corners, edges and surface (<Src href={SOURCES.tagDig}>TAG</Src>).
      </p>
      <p>
        TAG says it will not grade cards it finds trimmed or altered (<Src href={SOURCES.tagAltered}>TAG</Src>). It also recommends gently wiping cards with a microfiber cloth before you submit (<Src href={SOURCES.tagCleaning}>TAG</Src>). TAG grades licensed trading cards from 1989 to now and English-language TCGs such as Pokémon, One Piece, Magic and Lorcana (<Src href={SOURCES.tagAccepts}>TAG</Src>). See its <Src href={SOURCES.tagPricing}>pricing page</Src> for current services.
      </p>

      <h2>So which one should you use?</h2>
      <ul>
        <li><strong>Selling soon?</strong> Look up recent sold prices for your exact card in each grader&apos;s slab. That tells you what buyers in your market pay for.</li>
        <li><strong>Want the most detail?</strong> BGS and TAG both break a card down by centering, corners, edges and surface.</li>
        <li><strong>Chasing a top label?</strong> Each grader&apos;s best label has its own standard: BGS Black Label, CGC Pristine 10, TAG Pristine or PSA 10.</li>
        <li><strong>Check before you ship.</strong> Prices, service levels and turnaround change, so read the grader&apos;s own pricing and policy pages first.</li>
      </ul>

      <h2>The Card Doc preps for any of them</h2>
      <p>
        Whichever grader you pick, surface is part of every grade. The Card Doc surface-cleans and preps cards so they&apos;re submission-ready for PSA, BGS or CGC. Each card is cleaned and inspected, then returned in a fresh penny sleeve and Card Saver.
      </p>
      <ul>
        <li><strong>We don&apos;t submit for you.</strong> Your cards come back to you and you submit to PSA, BGS, CGC or any grader yourself.</li>
        <li><strong>No surprise work.</strong> If we find damage while prepping, we let you know and you decide whether to add restoration. We never do extra work without asking first.</li>
        <li>Prep is available to customers in the US and Puerto Rico.</li>
      </ul>
      <p>
        Graders make their own call, so no grade is ever guaranteed. See pricing and order on the <Link href="/prep">PSA prep page</Link>, or read <Link href="/guides/why-prep-cards-before-psa-grading">why prep matters before grading</Link>.
      </p>
    </GuidePage>
  );
}
