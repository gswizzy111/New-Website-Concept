import { ArrowUpRight, MessageCircle } from "lucide-react";
import { cta } from "@/components/brand";
import { INSTAGRAM_UPDATES_KEYWORD, SHOP_INSTAGRAM, SHOP_INSTAGRAM_DM_URL } from "@/lib/instagram/handle";

/**
 * After checkout, for an order saved with an Instagram username while
 * Instagram updates are set up: one DM turns the updates on
 * (docs/instagram-updates.md). A plain link: it opens the Instagram app.
 */
export function InstagramUpdatesBox({ handle }: { handle: string }) {
  return (
    <div className="mb-7 rounded-[18px] bg-sun-tint p-5 md:p-6">
      <p className="mb-2 flex items-center gap-2.5 text-[16px] font-bold text-ink">
        <span aria-hidden className="grid size-8 place-items-center rounded-full bg-white text-ink">
          <MessageCircle className="size-4" strokeWidth={1.75} />
        </span>
        Turn on Instagram updates
      </p>
      <p className="mb-5 text-[15px] leading-relaxed text-ink-soft">
        From @{handle}, DM <strong className="font-bold text-ink">{INSTAGRAM_UPDATES_KEYWORD}</strong> to @{SHOP_INSTAGRAM}. We&apos;ll message you there when your cards arrive, as they move through restoration, and when they ship.
      </p>
      <a
        href={SHOP_INSTAGRAM_DM_URL}
        target="_blank"
        rel="noopener noreferrer"
        className={cta({ tone: "ink", size: "sm" })}
      >
        Message @{SHOP_INSTAGRAM}
        <ArrowUpRight aria-hidden className="size-4" strokeWidth={1.75} />
        <span className="sr-only"> (opens Instagram)</span>
      </a>
    </div>
  );
}
