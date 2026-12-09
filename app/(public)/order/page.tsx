import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { OrderBuilder } from "@/components/order-builder/builder";
import { isSoldOut, TIER_SELECTION_ENABLED } from "@/lib/site-config";
import { getRestorationsOpen } from "@/lib/store-config";
import type { RestorationTierId } from "@/lib/restoration-tiers";
import { RestorationSoldOut } from "@/app/(public)/restoration/sold-out";

// The order builder: a step of booking, not a page to find in search
export const metadata: Metadata = { title: "Book a Restoration | The Card Doc", robots: { index: false } };

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export const dynamic = "force-dynamic";

export default async function OrderPage({ searchParams }: PageProps) {
  // Same master toggle as /restoration (and the checkout API): when restorations
  // are closed, send the customer to tier-selection (prices + waitlist) before
  // they fill in the whole order
  const restorationsOpen = await getRestorationsOpen();
  if (!restorationsOpen) {
    redirect("/tier-selection");
  }

  // Get tier from query params
  const params = await searchParams;
  const tierParam = params.tier as string | undefined;

  // If tier selection is enabled and no tier selected, redirect to tier selection page
  if (TIER_SELECTION_ENABLED && !tierParam) {
    redirect("/tier-selection");
  }

  if (isSoldOut()) {
    return <RestorationSoldOut />;
  }

  const supabase = await createClient();
  const { data: services } = await supabase
    .from("services")
    .select("id, name, short_description, full_description, price_cents, turnaround_days, display_order, active")
    .eq("active", true)
    .order("display_order");

  return (
    <Suspense fallback={<div className="surface-chalk min-h-[80vh]" />}>
      <OrderBuilder services={services ?? []} selectedTier={tierParam as RestorationTierId | undefined} />
    </Suspense>
  );
}
