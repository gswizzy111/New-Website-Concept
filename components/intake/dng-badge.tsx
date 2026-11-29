import { DNG_BADGE_CLASSES, DNG_LABEL } from "@/lib/intake/no-work";

/**
 * The unmissable staff badge of a DO NOT WORK / DNG card (cards.tier 'dng',
 * lib/intake/no-work.ts): "DO NOT WORK", white on red with a black ring. It
 * sits where a card's Done toggle or step would (order page, desk, receiving
 * pages, support, Fast Pass, Prep), so nobody works the card by mistake.
 * Staff pages only: the customer sees "Not being worked on" (CUSTOMER_DNG_PILL).
 */
export function DngBadge({ className = "", size = "sm" }: { className?: string; size?: "xs" | "sm" | "lg" }) {
  const sizing = size === "lg" ? "text-base px-3 py-1" : size === "xs" ? "text-[10px] px-1.5 py-0.5" : "text-xs px-2 py-0.5";
  return (
    <span data-dng-badge className={`inline-block shrink-0 whitespace-nowrap rounded-full border font-black ${sizing} ${DNG_BADGE_CLASSES} ${className}`}>
      {DNG_LABEL}
    </span>
  );
}
