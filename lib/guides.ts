/**
 * Every guide under /guides, in reading order. GuidePage uses it for the
 * "More guides" block (the current guide is left out). Titles match each
 * guide's H1; blurbs match the /guides index.
 */

export type GuideLink = { href: string; title: string; blurb: string };

export const GUIDES: readonly GuideLink[] = [
  {
    href: "/guides/card-restoration",
    title: "Card Restoration: What It Fixes and How It Works",
    blurb: "Creases, dents, corner lifts and cleaning: what restoration can and can't do, and the grading risks.",
  },
  {
    href: "/guides/why-prep-cards-before-psa-grading",
    title: "Why Prep Cards Before PSA Grading",
    blurb: "Fingerprints, oils, dirt and grime can all cost you points. Why prep matters before you submit.",
  },
  {
    href: "/guides/can-a-creased-card-be-fixed",
    title: "Can a Creased Card Be Fixed?",
    blurb: "Which creases restoration can reduce, which it can't, and what it means for grading.",
  },
  {
    href: "/guides/card-dents-and-corner-lifts",
    title: "Card Dents and Corner Lifts: What Restoration Can Fix",
    blurb: "Dents, binder dents and corner lifts, how they differ from whitening and wear, and what restoration can do.",
  },
  {
    href: "/guides/pokemon-card-restoration",
    title: "Pokémon Card Restoration and Repair",
    blurb: "Creases, dents, corner and edge lifts, holo surfaces and cleaning on Pokémon cards, and what can't be fixed.",
  },
  {
    href: "/guides/sports-card-restoration",
    title: "Sports Card Restoration: Baseball, Vintage and Modern",
    blurb: "What restoration can and can't fix on baseball, basketball, football and hockey cards.",
  },
  {
    href: "/guides/card-restoration-cost",
    title: "How Much Does Card Restoration Cost?",
    blurb: "Current tier prices, what sets the price, bulk pricing, add-ons and a worked example.",
  },
  {
    href: "/guides/how-long-does-card-restoration-take",
    title: "How Long Does Card Restoration Take?",
    blurb: "Turnaround by tier, when the clock starts, shipping both ways, slots and the waitlist.",
  },
  {
    href: "/guides/prep-vs-restoration",
    title: "Card Prep vs Restoration: Which Do You Need?",
    blurb: "What each service does, which one your card needs, and what to book if you're not sure.",
  },
  {
    href: "/guides/is-it-ok-to-clean-cards-before-grading",
    title: "Is It OK to Clean Cards Before Grading?",
    blurb: "Where PSA, CGC and TAG draw the line between removing dust, fingerprints and oils and altering a card.",
  },
  {
    href: "/guides/psa-altered-cards",
    title: "Does PSA Detect Restoration? What Graders Call Altered",
    blurb: "What PSA, CGC and Beckett publish about altered cards, pressing and cleaning.",
  },
  {
    href: "/guides/how-to-choose-a-card-restoration-service",
    title: "How to Choose a Card Restoration Service",
    blurb: "Questions to ask any restorer, red flags to watch for, and how The Card Doc answers them.",
  },
  {
    href: "/guides/is-card-restoration-worth-it",
    title: "Is Card Restoration Worth It?",
    blurb: "When restoration makes sense, when it doesn't, and what grading policy means for your card.",
  },
  {
    href: "/guides/how-to-ship-trading-cards",
    title: "How to Ship Trading Cards Safely",
    blurb: "How to pack cards so they arrive the way they left, plus shipping and insurance for orders.",
  },
  {
    href: "/guides/psa-grading-scale",
    title: "PSA Grading Scale Explained",
    blurb: "Every PSA grade from 1 to 10, half grades, qualifiers, and what prep can and can't change.",
  },
  {
    href: "/guides/can-card-whitening-be-fixed",
    title: "Can Card Whitening Be Fixed?",
    blurb: "Why edge and corner whitening can't be restored, and what to do instead.",
  },
  {
    href: "/guides/card-scratches",
    title: "Can Scratches Be Removed from a Card?",
    blurb: "Which scratches restoration can reduce, which it can't, and holo surfaces.",
  },
  {
    href: "/guides/water-damaged-cards",
    title: "Can Water-Damaged or Warped Cards Be Fixed?",
    blurb: "What restoration can do for water damage and warping, and what it can't.",
  },
  {
    href: "/guides/card-surface-dirt-and-stains",
    title: "Can Dirt and Stains Be Cleaned Off a Card?",
    blurb: "Surface dirt, wax residue and stains: what cleaning can remove and when prep is enough.",
  },
  {
    href: "/guides/psa-vs-bgs-vs-cgc-vs-tag",
    title: "PSA vs BGS vs CGC vs TAG: Which Grading Company Is Best?",
    blurb: "Grading scales, top labels, altered-card policies and where each grader is popular.",
  },
  {
    href: "/guides/one-piece-card-restoration",
    title: "One Piece Card Restoration",
    blurb: "Factory centering, print lines and condition on One Piece cards, and when prep fits better.",
  },
  {
    href: "/guides/magic-the-gathering-card-restoration",
    title: "Magic: The Gathering Card Restoration",
    blurb: "Foil curl, black borders and old corners on Magic cards, and what restoration can do.",
  },
  {
    href: "/guides/yu-gi-oh-card-restoration",
    title: "Yu-Gi-Oh! Card Restoration",
    blurb: "Smaller card size, foil rarities and 1st Edition condition on Yu-Gi-Oh! cards.",
  },
  {
    href: "/guides/diy-card-restoration-kit-vs-professional",
    title: "DIY Card Restoration Kit vs Professional Restoration",
    blurb: "When a kit makes sense, when to send a card in, and the risks either way.",
  },
  {
    href: "/guides/how-to-tell-if-a-card-was-restored",
    title: "How to Tell If a Card Was Restored or Pressed",
    blurb: "What buyers should look for and ask before buying a card that may have been restored.",
  },
  {
    href: "/guides/how-to-store-trading-cards",
    title: "How to Store Trading Cards",
    blurb: "Sleeves, toploaders, binders, humidity and light: how to keep cards from picking up damage.",
  },
  {
    href: "/guides/psa-grade-lower-than-expected",
    title: "PSA Grade Lower Than Expected? Your Options",
    blurb: "PSA Review, keeping or selling, cracking and resubmitting, and what to do differently next time.",
  },
  {
    href: "/guides/cracking-a-graded-card-slab",
    title: "Cracking a Graded Card Slab: Should You?",
    blurb: "Why people crack slabs, the real risks, what it costs and the alternatives.",
  },
  {
    href: "/guides/print-lines-and-factory-defects",
    title: "Can Print Lines and Factory Defects Be Fixed?",
    blurb: "Print lines, roller lines and other factory defects: why restoration can't fix them and how graders treat them.",
  },
];
