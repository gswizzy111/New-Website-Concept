import { ImageOff } from "lucide-react";
import { cn, formatCurrency } from "@/lib/utils";
import type { CardSheet, CardSheetRow } from "@/lib/card-price-sheet";
import { PANEL, PANEL_TITLE } from "@/components/account/portal";

/**
 * The order's per-card breakdown, drawn like a small spreadsheet (owner, Dec
 * 11 2026: "The form should look like an excel spreadsheet. Column 1 should
 * be Card Name, Column 2 should be image of card, Column 3 should be service
 * level (DNG, Prep, Restoration tier, etc.) Column 4 should be price for that
 * specific card. It should also show an order total at the bottom"): column
 * letters, a row-number gutter, gridlines, then the order's other charges and
 * its total under a double rule. At the bottom of the customer's order pages
 * (account and tracking) and the admin's order page (lib/card-price-sheet.ts).
 * A server component: nothing on it moves or edits.
 */
export function CardPriceSheet({ sheet, variant }: { sheet: CardSheet; variant: "customer" | "admin" }) {
  const customer = variant === "customer";
  const headingId = `card-sheet-${variant}`;
  const hasLines = sheet.lines.length > 0;

  return (
    <section
      aria-labelledby={headingId}
      data-card-sheet
      className={customer ? PANEL : "bg-white rounded-xl border border-border p-6"}
    >
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id={headingId} className={customer ? PANEL_TITLE : "font-heading font-black text-lg text-foreground"}>
          {customer ? "Cost Per Card" : "Per-Card Breakdown"}
        </h2>
        <p className="text-sm text-ink-soft">
          {sheet.rows.length} card{sheet.rows.length === 1 ? "" : "s"}
          {sheet.unpaid ? " · Not paid yet" : ""}
        </p>
      </div>

      {/* Phones: the sheet takes some of the panel's padding, so the card names have room */}
      <div className="-mx-3 overflow-x-auto rounded-[10px] bg-white shadow-[0_0_0_1px_var(--line-strong)] sm:mx-0">
        <table className="w-full border-collapse text-left text-[13px] leading-snug text-ink sm:text-[14px]">
          <caption className="sr-only">
            Each card on this order with its photo, service level and price, then the order total
          </caption>
          {/* Phones: every column fits the screen, the name and service wrap */}
          <colgroup>
            <col className="w-6 sm:w-9" />
            <col />
            <col className="w-11 sm:w-[4.5rem]" />
            <col className="w-[5.25rem] sm:w-[9.5rem]" />
            <col className="w-[5.25rem] sm:w-[7.5rem]" />
          </colgroup>
          <thead>
            {/* The column letters, as a spreadsheet heads them */}
            <tr aria-hidden="true" className="bg-chalk text-[11px] text-ink-soft">
              <td className={cn(GUTTER, "h-6")} />
              {["A", "B", "C", "D"].map((l) => (
                <td key={l} className="h-6 border border-line text-center font-semibold">{l}</td>
              ))}
            </tr>
            <tr className="bg-chalk">
              <td aria-hidden="true" className={GUTTER} />
              <th scope="col" className={HEAD}>Card Name</th>
              <th scope="col" className={cn(HEAD, "text-center")}>Image</th>
              <th scope="col" className={HEAD}>Service Level</th>
              <th scope="col" className={cn(HEAD, "text-right")}>Price</th>
            </tr>
          </thead>
          <tbody>
            {sheet.rows.map((row, i) => (
              <SheetRow key={row.id} row={row} index={i} />
            ))}
          </tbody>
          <tfoot>
            {hasLines && (
              <TotalRow label={`Cards (${sheet.rows.length})`} cents={sheet.cardsCents} className="border-t-2 border-t-[var(--line-strong)] font-semibold" />
            )}
            {sheet.lines.map((l) => (
              <TotalRow key={l.key} label={l.label} cents={l.cents} quiet />
            ))}
            <TotalRow
              label="Order Total"
              cents={sheet.totalCents}
              strong
              className="border-t-[3px] border-double border-t-ink"
            />
            {sheet.refundedCents > 0 && (
              <>
                <TotalRow label="Refunded" cents={-sheet.refundedCents} quiet />
                {sheet.repaidCents > 0 && <TotalRow label="Paid again by payment link" cents={sheet.repaidCents} quiet />}
                <TotalRow label={customer ? "You Paid" : "Net Paid"} cents={sheet.netCents} className="font-semibold" />
              </>
            )}
          </tfoot>
        </table>
      </div>

      {(sheet.estimated || sheet.unpaid) && (
        <div className="mt-3 flex flex-col gap-1 text-[13px] text-ink-soft">
          {sheet.estimated && (
            <p>
              <span className="font-semibold text-ink">est.</span>{" "}
              {customer
                ? "Worked out from your order total, because this order didn't save a price for each card."
                : "Worked out from the order's total: no price was saved with the card."}
            </p>
          )}
          {sheet.unpaid && <p>{customer ? "This order hasn't been paid yet: these are its prices." : "Not paid: these are the order's prices, not payments."}</p>}
        </div>
      )}
    </section>
  );
}

/** The row-number gutter, as a spreadsheet's */
const GUTTER = "border border-line bg-chalk px-0.5 text-center text-[11px] font-semibold text-ink-soft";
const HEAD = "border border-line px-2 py-2 label-caps text-[12px] tracking-[0.06em] text-ink sm:px-3 sm:text-[13px]";
const CELL = "border border-line px-2 py-2 align-middle sm:px-3";

function SheetRow({ row, index }: { row: CardSheetRow; index: number }) {
  return (
    <tr data-card-sheet-row={row.id} className={cn("bg-white", (row.refunded || row.dng) && "text-ink-soft")}>
      <th scope="row" className={GUTTER}>{index + 1}</th>
      <td className={CELL}>
        <p className="font-semibold break-words [overflow-wrap:anywhere]">{row.name}</p>
        {row.detail && <p className="text-[12px] text-ink-soft sm:text-[12.5px]">{row.detail}</p>}
      </td>
      <td className={cn(CELL, "px-1.5 py-1.5 text-center sm:px-2")}>
        <SheetImage row={row} />
      </td>
      <td className={CELL}>
        <p className={cn(row.dng && "font-semibold")}>{row.service}</p>
        {row.addOns.length > 0 && <p className="text-[12px] text-ink-soft sm:text-[12.5px]">+ {row.addOns.join(", ")}</p>}
      </td>
      <td data-numeric className={cn(CELL, "text-right whitespace-nowrap")}>
        <p className="font-semibold">
          {row.priceCents == null ? "Not set" : formatCurrency(row.priceCents)}
          {row.estimated && <span className="block text-[11px] font-semibold text-ink-soft sm:ml-1 sm:inline">est.</span>}
        </p>
        {row.refundedCents > 0 && (
          <p className="text-[12px] text-ink-soft">
            {row.refunded ? "Refunded" : `Refunded ${formatCurrency(row.refundedCents)}`}
          </p>
        )}
      </td>
    </tr>
  );
}

/** The card's picture in its cell: a small print of it (the full photo in a new tab), else an empty frame. */
function SheetImage({ row }: { row: CardSheetRow }) {
  if (!row.image) {
    return (
      <span
        role="img"
        aria-label="No photo"
        className="mx-auto flex h-11 w-8 items-center justify-center rounded-[3px] border border-dashed border-[var(--line-strong)] bg-chalk text-ink-soft sm:h-14 sm:w-10"
      >
        <ImageOff aria-hidden className="size-4" strokeWidth={1.75} />
      </span>
    );
  }
  const reference = row.image.kind === "reference";
  return (
    <a
      href={row.image.href}
      target="_blank"
      rel="noopener noreferrer"
      className="mx-auto block w-8 rounded-[4px] outline-offset-2 focus-visible:outline-2 focus-visible:outline-cobalt sm:w-10"
      title={reference ? "Catalog reference picture, not the customer's card" : "Open the photo"}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={row.image.src}
        alt={reference ? `Catalog picture of ${row.name}` : `Photo of ${row.name}`}
        loading="lazy"
        decoding="async"
        className="h-11 w-8 rounded-[3px] bg-chalk object-cover shadow-[0_0_0_1px_var(--line)] sm:h-14 sm:w-10"
      />
      {reference && <span className="mt-0.5 block text-[10px] leading-none font-semibold text-ink-soft">Ref</span>}
    </a>
  );
}

function TotalRow({ label, cents, strong, quiet, className }: { label: string; cents: number; strong?: boolean; quiet?: boolean; className?: string }) {
  return (
    <tr className={cn(strong ? "bg-sun-tint" : "bg-white", className)}>
      <td aria-hidden="true" className={GUTTER} />
      <th
        scope="row"
        colSpan={3}
        className={cn(
          "border border-line px-2 py-2 text-right font-normal sm:px-3",
          strong && "label-caps text-[14px] text-ink sm:text-[15px]",
          quiet && "text-ink-soft",
        )}
      >
        {label}
      </th>
      <td
        data-numeric
        className={cn(
          "border border-line px-2 py-2 text-right whitespace-nowrap sm:px-3",
          strong ? "font-heading text-[1.1rem] leading-none font-black sm:text-[1.25rem]" : "font-semibold",
          quiet && "font-normal text-ink-soft",
        )}
      >
        {formatCurrency(cents)}
      </td>
    </tr>
  );
}
