import type { Metadata } from "next";
import type { StaticImageData } from "next/image";
import { SITE_URL_FALLBACK } from "@/lib/site-url";
import { FOUNDERS } from "@/lib/about";

export const SITE = SITE_URL_FALLBACK;
export const ORG_ID = `${SITE}/#organization`;
export const INSTAGRAM_URL = "https://www.instagram.com/the_card_doc";
export const YOUTUBE_URL = "https://www.youtube.com/@Thecarddoc";
export const TIKTOK_URL = "https://www.tiktok.com/@thecarddoc";
/** Every profile that is ours, so search engines tie them to the site. */
export const SOCIAL_PROFILES = [INSTAGRAM_URL, YOUTUBE_URL, TIKTOK_URL];
/** Public contact address (shown in the FAQ, footer and Terms). */
export const CONTACT_EMAIL = "thecarddoc1@gmail.com";

export function canonical(path: string) {
  return { canonical: `${SITE}${path}` };
}

/** The share image: the site badge, 1080px square, as an optimized JPEG. */
export const OG_IMAGE = { url: "/og-image.jpg", width: 1080, height: 1080 };

/** A page's own share photo: a static import (hashed URL, real size) and its alt text. */
export type OgPhoto = { src: StaticImageData; alt: string };

/**
 * A page's metadata with matching share-preview tags. Next does not copy a
 * page's title or description into openGraph, so without this every page
 * shares with the site-wide title and description. og:url stays relative so
 * metadataBase (siteUrl()) supplies the domain.
 *
 * Pass `photo` to share a real customer photo instead of the badge; those
 * pages also get a large Twitter/X card. The photo's hashed /_next/static path
 * is made absolute by metadataBase as well, so it always points at the build
 * serving the page (the old site's build has no such file).
 */
export function withOg(path: string, meta: Metadata, photo?: OgPhoto): Metadata {
  const t = meta.title;
  const title =
    typeof t === "string" ? t
    : t && typeof t === "object" && "absolute" in t ? t.absolute
    : t && typeof t === "object" && "default" in t ? t.default
    : undefined;
  // A page's openGraph replaces the root one whole, so a page with no title of
  // its own keeps the root's share tags.
  if (!title) return meta;
  const description = typeof meta.description === "string" ? meta.description : undefined;
  const image = photo
    ? { url: photo.src.src, width: photo.src.width, height: photo.src.height, alt: photo.alt }
    : OG_IMAGE;
  return {
    ...meta,
    openGraph: {
      title,
      ...(description ? { description } : {}),
      url: path,
      images: [image],
      ...meta.openGraph,
    },
    // Without a photo the root layout's small "summary" card (the badge) applies.
    ...(photo
      ? {
          twitter: {
            card: "summary_large_image" as const,
            title,
            ...(description ? { description } : {}),
            images: [{ url: image.url, alt: photo.alt }],
            ...meta.twitter,
          },
        }
      : {}),
  };
}

/**
 * A product's stored description as one search-snippet line: its own words
 * with line breaks and tabs folded into spaces, cut at a word near 155
 * characters. A very short one is introduced with the product's name.
 */
export function productMetaDescription(name: string, description: string | null | undefined) {
  const text = (description ?? "").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const full = text.length < 60 ? `${name} from The Card Doc. ${text}` : text;
  if (full.length <= 155) return full;
  const cut = full.slice(0, 155);
  const space = cut.lastIndexOf(" ");
  return `${(space > 100 ? cut.slice(0, space) : cut).replace(/[\s,;:.–—-]+$/, "")}…`;
}

export function breadcrumbs(items: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [{ name: "Home", path: "/" }, ...items].map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: `${SITE}${item.path}`,
    })),
  };
}

export const ORGANIZATION = {
  "@context": "https://schema.org",
  "@graph": [
    {
      // A business with a shop: search shows it for "card restoration near me"
      // and ties the Instagram, YouTube and TikTok profiles to this site
      "@type": ["Organization", "ProfessionalService"],
      "@id": ORG_ID,
      name: "The Card Doc",
      alternateName: "The Card Doc LLC",
      url: `${SITE}/`,
      logo: `${SITE}/card-doctor.jpg`,
      image: `${SITE}/og-image.jpg`,
      description: "Expert card restoration & PSA prep — every card treated like it's worth a fortune.",
      address: { "@type": "PostalAddress", addressLocality: "Ridgewood", addressRegion: "NJ", addressCountry: "US" },
      areaServed: [{ "@type": "Country", name: "United States" }, { "@type": "Place", name: "Puerto Rico" }],
      knowsAbout: [
        "Trading card restoration",
        "Pokémon card restoration",
        "Sports card restoration",
        "Card crease repair",
        "Card dent repair",
        "Card cleaning",
        "PSA grading prep",
        "Card grading submission prep",
      ],
      sameAs: SOCIAL_PROFILES,
      email: CONTACT_EMAIL,
      contactPoint: { "@type": "ContactPoint", contactType: "customer service", email: CONTACT_EMAIL },
      founder: FOUNDERS.map((f) => ({ "@type": "Person", name: f.name })),
      // Kits and other physical products are final sale (Terms v1.1, section 24.2).
      hasMerchantReturnPolicy: {
        "@type": "MerchantReturnPolicy",
        applicableCountry: "US",
        returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
      },
    },
    {
      "@type": "WebSite",
      "@id": `${SITE}/#website`,
      name: "The Card Doc",
      url: `${SITE}/`,
      publisher: { "@id": ORG_ID },
    },
  ],
};
