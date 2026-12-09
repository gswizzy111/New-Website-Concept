import { readSubscriptionPriceCents } from "@/lib/store-config";
import { JsonLd } from "@/components/seo/json-ld";
import { ORG_ID, SITE, breadcrumbs } from "@/lib/seo";
import { SubscribeForm } from "./subscribe-form";

export const dynamic = "force-dynamic";

export default async function SubscribePage() {
  const stored = await readSubscriptionPriceCents();
  // Same as getSubscriptionPriceCents(): the page shows the fallback when the
  // price can't be read. The structured data only carries a price that was read.
  const priceCents = stored ?? 8999;
  const livePrice = stored !== null && Number.isInteger(stored) && stored > 0 ? stored : null;

  const structured = [
    {
      "@context": "https://schema.org",
      "@type": "Product",
      name: "Monthly Kit Club",
      description:
        "Get a fresh restoration kit delivered every month. 1 Restoration Kit every month, automatic billing, cancel anytime, free US shipping included.",
      brand: { "@type": "Brand", name: "The Card Doc" },
      url: `${SITE}/subscribe`,
      offers: livePrice
        ? {
            "@type": "Offer",
            price: (livePrice / 100).toFixed(2),
            priceCurrency: "USD",
            priceSpecification: {
              "@type": "UnitPriceSpecification",
              price: (livePrice / 100).toFixed(2),
              priceCurrency: "USD",
              billingDuration: "P1M",
            },
            availability: "https://schema.org/InStock",
            itemCondition: "https://schema.org/NewCondition",
            url: `${SITE}/subscribe`,
            seller: { "@id": ORG_ID },
          }
        : undefined,
    },
    breadcrumbs([{ name: "Kit Club", path: "/subscribe" }]),
  ];

  return (
    <>
      <JsonLd data={structured} />
      <SubscribeForm priceCents={priceCents} />
    </>
  );
}
