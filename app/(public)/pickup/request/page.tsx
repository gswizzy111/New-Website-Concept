import Link from "next/link";
import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import { orderForPickupToken } from "@/lib/pickup-server";
import { PickupRequestForm } from "./pickup-request-form";

// The one-time link from the "Your cards are ready for pickup" email
// (/pickup/request?token=..., lib/pickup-server.ts). The token stays in this
// page only: the tracking guard treats /pickup/request as a private path.
// Never shows the pickup address (the time is a request until it's approved).

export const metadata: Metadata = {
  title: "Request a pickup time | The Card Doc",
  robots: { index: false },
};

export const dynamic = "force-dynamic";

export default async function PickupRequestPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token.trim() : "";
  const order = token ? await orderForPickupToken(token) : null;

  return (
    <div className="surface-chalk min-h-screen">
      <div className="wrap max-w-[44rem] py-14 md:py-24">
        <Link href="/" className="mb-8 inline-flex min-h-11 items-center gap-2 text-[15px] font-bold text-cobalt underline-offset-4 hover:underline">
          <ArrowLeft aria-hidden className="size-4" strokeWidth={1.75} />
          Home
        </Link>
        <h1 className="font-display text-[clamp(2.75rem,11vw,4rem)] leading-[0.9] font-black text-ink md:text-[clamp(4rem,6vw,5.25rem)]">
          Pick a pickup time
        </h1>
        <p className="lead mt-5 text-ink-soft">
          Pickups are in Ridgewood, NJ, Monday to Saturday from 11:00 AM to 3:00 PM. Your time is a request until we approve it. We&apos;ll send the exact address once it&apos;s approved.
        </p>

        <div className="panel mt-10 p-6 md:p-8">
          {!token ? (
            <p role="alert" className="rounded-[12px] bg-[#fdecea] px-4 py-3 text-sm font-bold text-destructive">
              This link is missing its code. Please open the link from our email again.
            </p>
          ) : !order ? (
            <p role="alert" className="rounded-[12px] bg-[#fdecea] px-4 py-3 text-sm font-bold text-destructive">
              This link has already been used or has expired. Reply to our email and we&apos;ll help you find a time.
            </p>
          ) : (
            <PickupRequestForm token={token} orderNumber={order.order_number} />
          )}
        </div>
      </div>
    </div>
  );
}
