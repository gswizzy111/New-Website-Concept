import { cache } from "react";
import type { Metadata } from "next";
import { createAdminClient } from "@/lib/supabase/admin";
import { catalogProduct } from "@/lib/shop-catalog";
import { PREVIEW_MODE } from "@/lib/preview";
import { productRating } from "@/lib/shop-ratings";
import { JsonLd } from "@/components/seo/json-ld";
import { ORG_ID, SITE, breadcrumbs, canonical, productMetaDescription, withOg } from "@/lib/seo";
import { productImage, shareImage, thumbnail } from "@/lib/thumbnail";
import { formatCurrency } from "@/lib/utils";
import { notFound } from "next/navigation";
import Link from "next/link";
import { AddToCartButtonLarge } from "./add-to-cart-button-large";
import { ArrowLeft, ArrowRight, Info, Package, Star } from "lucide-react";
import { isSoldOut } from "@/lib/site-config";
import { PixelViewContent } from "@/components/pixel-view-content";
import { cta } from "@/components/brand";
import { KIT_REVIEW } from "@/lib/reviews";

export const dynamic = "force-dynamic";

const getProduct = cache(async (slug: string) => {
  const admin = createAdminClient();
  const { data } = await admin.from("products").select("*").eq("slug", slug).eq("active", true).single();
  // Only a preview (no database products) falls back to the shop's listed item;
  // the live site shows active products only, as on thecarddoc1.com (else 404).
  return data ?? (PREVIEW_MODE ? catalogProduct(slug) ?? null : null);
});

/** Meta title: kits get "Card Cleaning Kit", single tools "Card Restoration
 * Tool" (search terms), anything else the plain name. The middle part is
 * dropped when the title would pass 65 characters. */
function productTitle(name: string, category: string | null | undefined) {
  const plain = `${name} | The Card Doc`;
  const kind = category === "Kits" || /\bkits?\b/i.test(name)
    ? "Card Cleaning Kit"
    : category === "Tools" ? "Card Restoration Tool" : null;
  if (!kind) return plain;
  const full = `${name} | ${kind} | The Card Doc`;
  return full.length <= 65 ? full : plain;
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProduct(slug);
  if (!product) return {};
  const description = productMetaDescription(product.name, product.description);
  const image = product.images?.[0];
  return withOg(`/shop/${slug}`, {
    title: productTitle(product.name, product.category),
    description,
    alternates: canonical(`/shop/${slug}`),
    openGraph: image ? { images: [shareImage(image)] } : undefined,
  });
}

/** The /shop shelf a product sits on (shop/page.tsx puts Cleaning and Storage
 * under Supplies), so the eyebrow names the shelf the customer came from. */
function shelfName(category: string) {
  return category === "Cleaning" || category === "Storage" ? "Supplies" : category;
}

function DescriptionBlock({ text }: { text: string }) {
  // If description contains "includes:" pull out the items after it and render as bullets
  const match = text.match(/^(.+?includes:)\s*/i);
  if (match) {
    const itemsText = text.slice(match[0].length);
    // Split before each quantity pattern like "10x", "2x", "5×", "1×"
    const items = itemsText.split(/\s+(?=\d+[x×])/).filter(Boolean);
    if (items.length > 1) {
      return (
        <ul className="flex flex-col">
          {items.map((item, i) => (
            <li key={i} className="flex items-start gap-3 border-b border-line py-3 text-[16px] leading-snug last:border-0">
              <span className="mt-[7px] size-2.5 shrink-0 rounded-[3px] bg-cobalt" aria-hidden />
              <span className="text-ink">{item.trim()}</span>
            </li>
          ))}
        </ul>
      );
    }
  }
  return <p className="text-[16px] leading-relaxed text-ink">{text}</p>;
}

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const product = await getProduct(slug);

  if (!product) notFound();

  const inStock = !isSoldOut() && (product.inventory_count === null || product.inventory_count === undefined || product.inventory_count > 0);
  const structured = [
    {
      "@context": "https://schema.org",
      "@type": "Product",
      name: product.name,
      description: typeof product.description === "string" ? product.description.replace(/\s+/g, " ").trim() : undefined,
      image: product.images?.length ? product.images.map((src: string) => new URL(src, SITE).href) : undefined,
      sku: String(product.id),
      category: product.category ?? undefined,
      brand: { "@type": "Brand", name: "The Card Doc" },
      // Google needs a price above zero; the return policy restates the page's
      // own "All sales final" line (Terms 24.2)
      offers: product.price_cents > 0 ? {
        "@type": "Offer",
        price: (product.price_cents / 100).toFixed(2),
        priceCurrency: "USD",
        availability: inStock ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
        itemCondition: "https://schema.org/NewCondition",
        url: `${SITE}/shop/${product.slug}`,
        seller: { "@id": ORG_ID },
        hasMerchantReturnPolicy: {
          "@type": "MerchantReturnPolicy",
          applicableCountry: "US",
          returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
        },
      } : undefined,
    },
    breadcrumbs([
      { name: "Shop Kits", path: "/shop" },
      { name: product.name, path: `/shop/${product.slug}` },
    ]),
  ];

  const images: string[] = product.images ?? [];
  // A database product's rating comes from its name (as on thecarddoc1.com);
  // a listed preview item carries its own
  const rating: { value: string; count: number } | undefined =
    ("rating" in product && product.rating) ? product.rating : productRating(product.name);
  const isKit = product.name.toLowerCase().includes("kit");

  return (
    <div className="surface-chalk">
      <JsonLd data={structured} />
      <PixelViewContent contentName={product.name} contentCategory={product.category ?? "Shop"} />
      <div className="wrap pt-6 pb-20 md:pt-10 md:pb-28">
        <Link
          href="/shop"
          className="mb-6 -ml-3 inline-flex min-h-11 items-center gap-2 rounded-full px-3 text-[15px] font-bold text-ink-soft transition-colors hover:bg-white hover:text-ink md:mb-10"
        >
          <ArrowLeft aria-hidden className="size-4" strokeWidth={2} />
          Back to Shop
        </Link>

        <div className="grid grid-cols-1 gap-10 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] md:gap-14 lg:gap-20">
          {/* The item, on a studio sweep */}
          <div className="flex flex-col gap-4 md:sticky md:top-[calc(var(--header-h)+24px)] md:self-start">
            <div className="seamless relative aspect-square overflow-hidden shadow-[0_0_0_1px_var(--line),var(--panel-shadow)]">
              {images[0] ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  {...productImage(images[0], [400, 600, 800, 1200])}
                  sizes="(min-width: 1280px) 620px, (min-width: 768px) 52vw, 100vw"
                  fetchPriority="high"
                  decoding="async"
                  alt={product.name}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div aria-hidden className="grid h-full w-full place-items-center text-ink/20">
                  <Package className="size-20" strokeWidth={1} />
                </div>
              )}
            </div>
            {images.length > 1 && (
              <div className="flex flex-wrap gap-3">
                {images.slice(1).map((url: string, i: number) => (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={i} src={thumbnail(url, 96)} alt={`${product.name}, photo ${i + 2}`} loading="lazy" decoding="async" className="size-20 rounded-[12px] bg-white object-cover shadow-[0_0_0_1px_var(--line)] md:size-24" />
                ))}
              </div>
            )}
          </div>

          {/* Item card */}
          <div className="flex flex-col gap-8">
            <div>
              {product.category && (
                <p className="eyebrow mb-4 inline-flex items-center gap-2.5 text-cobalt">
                  <span aria-hidden className="h-[3px] w-6 rounded-full bg-cobalt" />
                  {shelfName(product.category)}
                </p>
              )}
              <h1 className="font-heading text-[3rem] leading-[0.9] font-black tracking-[-0.01em] text-ink md:text-[2.75rem] lg:text-[4.25rem]">{product.name}</h1>

              {rating && (
                <p className="mt-4 flex items-center gap-2 text-sm text-ink-soft">
                  <span className="flex text-sun-deep" aria-hidden>
                    {Array.from({ length: 5 }, (_, i) => (
                      <Star key={i} className="size-4 fill-current" strokeWidth={0} />
                    ))}
                  </span>
                  <span className="font-bold text-ink">{rating.value}</span>
                  <span>({rating.count} reviews)</span>
                  <span className="sr-only">Rated {rating.value} out of 5</span>
                </p>
              )}

              <p className="mt-6 font-heading text-[2.75rem] leading-none font-black text-ink tabular-nums">
                {formatCurrency(product.price_cents)}
              </p>
            </div>

            {product.description && (
              <div className="rounded-[22px] bg-white p-5 shadow-[0_0_0_1px_var(--line)] sm:p-6">
                <DescriptionBlock text={product.description} />
              </div>
            )}

            {product.inventory_count > 0 && product.inventory_count <= 5 && (
              <p className="inline-flex items-center gap-2 self-start rounded-full bg-sun-tint px-3.5 py-2 text-sm font-bold text-ink">
                <span aria-hidden className="size-2 rounded-full bg-sun-deep" />
                Only {product.inventory_count} left in stock
              </p>
            )}

            <div className="flex flex-col gap-4">
              {isSoldOut() ? (
                <div className="flex min-h-14 items-center justify-center rounded-full bg-white px-6 shadow-[inset_0_0_0_1.5px_var(--line-strong)]">
                  <span className="font-heading text-xl font-extrabold text-ink-soft">Sold Out — Back Soon</span>
                </div>
              ) : product.inventory_count === 0 ? (
                <p className="font-heading text-2xl font-extrabold text-ink-soft">Out of stock</p>
              ) : (
                <AddToCartButtonLarge
                  product={{
                    id: product.id,
                    name: product.name,
                    price_cents: product.price_cents,
                    slug: product.slug,
                    image: product.images?.[0],
                  }}
                  requiresSize={product.name.toLowerCase().includes("glove")}
                />
              )}

              <p className="mt-1 flex items-start gap-2.5 text-sm leading-relaxed text-ink-soft">
                <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-cobalt" strokeWidth={1.75} />
                All sales final. Defective or missing items are replaced or refunded.
              </p>
            </div>

            {isKit && (
              <figure className="border-t border-line pt-8">
                <blockquote className="font-heading text-[1.75rem] leading-[1.05] font-extrabold text-ink">
                  <p><span aria-hidden className="text-sun-deep">&ldquo;</span>{KIT_REVIEW.quote}<span aria-hidden className="text-sun-deep">&rdquo;</span></p>
                </blockquote>
                <figcaption className="label-caps mt-3 text-[15px] text-ink-soft">{KIT_REVIEW.from}</figcaption>
              </figure>
            )}
          </div>
        </div>

        {/* Related reading: the guides that sit next to a kit purchase */}
        <nav aria-labelledby="related-heading" className="mt-20 md:mt-28">
          <div className="mb-6 flex items-end gap-5">
            <h2 id="related-heading" className="label-caps text-[15px] text-ink-soft">Related</h2>
            <span aria-hidden className="mb-2 h-[3px] flex-1 rounded-full bg-ink/10" />
          </div>
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4">
            {[
              { href: "/guides/diy-card-restoration-kit-vs-professional", title: "DIY Card Restoration Kit vs Professional Restoration" },
              { href: "/guides/how-to-store-trading-cards", title: "How to Store Trading Cards" },
            ].map((guide) => (
              <li key={guide.href}>
                <Link
                  href={guide.href}
                  className="lift group flex h-full min-h-11 items-center justify-between gap-4 rounded-[22px] bg-white p-5 shadow-[0_0_0_1px_var(--line)] focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-cobalt sm:p-6"
                >
                  <span className="flex flex-col gap-1.5">
                    <span className="label-caps text-[13px] text-cobalt">Guide</span>
                    <span className="font-heading text-[1.3rem] leading-[1.02] font-extrabold text-ink decoration-sun-deep decoration-[3px] underline-offset-4 group-hover:underline sm:text-[1.45rem]">
                      {guide.title}
                    </span>
                  </span>
                  <ArrowRight aria-hidden className="size-5 shrink-0 text-ink-soft transition-transform duration-200 ease-[var(--ease-out)] group-hover:translate-x-0.5 group-hover:text-ink" strokeWidth={2} />
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className="mt-10 flex flex-col items-start justify-between gap-6 rounded-[22px] bg-ink p-7 text-white sm:flex-row sm:items-center md:mt-14 md:p-10">
          <p className="font-heading text-[2rem] leading-[0.95] font-black md:text-[2.5rem]">Your Collection Means Something.</p>
          <Link href="/tier-selection" className={cta({ tone: "sun", size: "lg", className: "shrink-0" })}>
            Book a Restoration
            <ArrowRight aria-hidden className="size-5" strokeWidth={2} />
          </Link>
        </div>
      </div>
    </div>
  );
}
