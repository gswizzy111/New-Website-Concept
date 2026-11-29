"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { refreshDashboardMetrics } from "@/app/admin/dashboard-actions";
import { RefundBadge } from "@/components/admin-ui/refund-badge";
import {
  REFUND_REASONS, defaultOutcome, keepableLines, leftCents, quoteRefund, reasonSentence, usd,
  type CardRefundAmount, type OrderOutcome, type RefundFacts, type RefundKind, type RefundReasonCode,
} from "@/lib/refund-options";

/**
 * "Refund or cancel" (the owner, Nov 29 2026: "make sure the refund tab has
 * the partial vs full refund options. Also make the refund system more
 * obvious. Also make it be like a canceled vs refunded option. Make it so we
 * can refund minus shipping and handling"). One panel for the order page and
 * the Refund Requests tab: what goes back (full, minus shipping & handling, a
 * partial amount for the order or for chosen cards, or nothing), what happens
 * to the order (cancelled, or kept going), the reason the customer reads, and
 * a check step before anything is refunded. Amounts are worked out with
 * lib/refund-options.ts, as the server does (it refuses if they changed).
 */

export type RefundPanelTarget = { kind: "order"; orderId: string } | { kind: "request"; requestId: string };

export type RefundPanelProps = {
  target: RefundPanelTarget;
  orderLabel: string;
  status: string;
  statusLabel: string;
  paymentStatus: string | null;
  customerEmail: string | null;
  facts: RefundFacts;
  /** What the order's shipping line is ("Prepaid shipping label (to us and back)"). */
  shippingLabel: string;
  cards: CardRefundAmount[];
  /** Money can go back through Stripe (a paid Stripe checkout). */
  canRefund: boolean;
  /** Why not, when it can't. */
  noRefundReason?: string | null;
  /** Refund Requests: the cards support asked about, and what the request is for. */
  requested?: { cardIds: string[]; scope: "order" | "cards" | "other" };
  /** Show the choices at once (the Refund Requests tab). */
  startOpen?: boolean;
};

type Step = "choose" | "check";

const INPUT = "h-10 w-full rounded-lg border border-border bg-white px-3 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 focus-visible:border-primary";
const OPTION = "flex gap-3 rounded-lg border p-3 cursor-pointer transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary/40";
const OPTION_ON = "border-foreground bg-secondary/60";
const OPTION_OFF = "border-border bg-white hover:border-foreground/40";

const toCents = (v: string): number | null => {
  const clean = v.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{0,2})?$/.test(clean)) return null;
  return Math.round(parseFloat(clean) * 100);
};
const dollars = (c: number) => (c / 100).toFixed(2);

export function RefundPanel(props: RefundPanelProps) {
  const { target, facts, cards, canRefund, status } = props;
  const router = useRouter();
  const left = leftCents(facts);
  const cancelled = status === "cancelled";
  const paid = props.paymentStatus === "paid" || props.paymentStatus === "refunded" || props.paymentStatus === "partially_refunded";
  const moneyChoices = canRefund && left > 0;
  const keepable = keepableLines(facts.charges, props.shippingLabel);
  const hasInsurance = facts.charges.insuranceCents > 0;
  const hasTip = facts.charges.tipCents > 0;

  const initialKind: RefundKind | null = props.requested
    ? props.requested.scope === "order" ? "full" : "partial"
    : null;
  const [open, setOpen] = useState(!!props.startOpen);
  const [step, setStep] = useState<Step>("choose");
  const [kind, setKind] = useState<RefundKind | null>(moneyChoices ? initialKind : cancelled ? null : "none");
  const [outcome, setOutcome] = useState<OrderOutcome>(cancelled ? "keep" : defaultOutcome(initialKind ?? "none"));
  const [outcomeTouched, setOutcomeTouched] = useState(false);
  const [keepInsurance, setKeepInsurance] = useState(true);
  const [keepTip, setKeepTip] = useState(false);
  const [orderAmount, setOrderAmount] = useState("");
  const requestedCards = props.requested?.scope === "cards" ? props.requested.cardIds : [];
  const [picked, setPicked] = useState<Record<string, string>>(() =>
    Object.fromEntries(cards.filter((c) => requestedCards.includes(c.id) && !c.refunded && (c.leftCents ?? 0) > 0)
      .map((c) => [c.id, dollars(Math.min(c.leftCents ?? 0, left))])));
  // The add-ons tapped onto each card's amount (slab cracking, pre-grade): a second tap takes it off again
  const [addedOns, setAddedOns] = useState<Record<string, { slab?: boolean; pregrade?: boolean }>>({});
  const [reasonCode, setReasonCode] = useState<RefundReasonCode | "">("");
  const [reasonText, setReasonText] = useState("");
  const [note, setNote] = useState("");
  const [sendEmail, setSendEmail] = useState(true);
  const [busy, setBusy] = useState(false);
  // A server's answer; what's wrong with the form shows live once Review was tapped
  const [error, setError] = useState("");
  const [triedReview, setTriedReview] = useState(false);
  const [done, setDone] = useState("");
  // One id per refund attempt: a retry after a dropped connection or a server error reuses
  // it, so the server finishes that refund (and emails once) instead of making another
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Focus follows the admin's own taps (opening, Review, Back), never the page load
  const tapped = useRef(false);

  useEffect(() => {
    if (open && tapped.current) headingRef.current?.focus();
  }, [step, open]);

  function pickKind(k: RefundKind) {
    setKind(k);
    setError("");
    if (!outcomeTouched && !cancelled) setOutcome(defaultOutcome(k));
    if (k === "none") setOutcome("cancel");
  }

  const pickedCards = cards.filter((c) => picked[c.id] !== undefined);
  const cardLines = pickedCards.map((c) => ({ card: c, cents: toCents(picked[c.id] ?? "") }));
  const forCards = kind === "partial" && pickedCards.length > 0;

  const quote = useMemo(() => {
    if (!kind || kind === "none") return null;
    if (kind === "partial") {
      if (forCards) return null;
      return quoteRefund(facts, { kind, amountCents: toCents(orderAmount) ?? 0 });
    }
    return quoteRefund(facts, { kind, keepInsurance, keepTip });
  }, [facts, kind, keepInsurance, keepTip, orderAmount, forCards]);

  const cardsTotal = cardLines.reduce((s, l) => s + (l.cents ?? 0), 0);
  // Any amount for a card, up to what's left on the order (more than its figure comes off the rest of the order)
  const cardsProblem = !forCards ? null : (() => {
    for (const { card, cents } of cardLines) {
      if (cents == null || cents <= 0) return `Enter the amount for ${card.name}.`;
      if (cents > left) return `At most ${usd(left)} can be refunded on this order.`;
    }
    if (cardsTotal > left) return `At most ${usd(left)} can be refunded on this order.`;
    return null;
  })();

  /** One tap adds an add-on's price to the card's amount, the next takes it off (the box stays editable). */
  function toggleAddOn(cardId: string, which: "slab" | "pregrade", cents: number) {
    const on = !!addedOns[cardId]?.[which];
    setAddedOns((t) => ({ ...t, [cardId]: { ...t[cardId], [which]: !on } }));
    setPicked((p) => {
      const now = toCents(p[cardId] ?? "") ?? 0;
      return { ...p, [cardId]: dollars(Math.max(0, now + (on ? -cents : cents))) };
    });
  }

  const amountCents = kind === "none" || !kind ? 0 : forCards ? cardsTotal : quote?.amountCents ?? 0;
  const amountProblem = kind === "none" || !kind ? null : forCards ? cardsProblem : quote?.problem ?? null;
  const sentence = reasonSentence(reasonCode || null, reasonText);
  const reasonProblem = kind && kind !== "none" && !sentence
    ? reasonCode === "other" ? "Type the reason the customer will read." : "Pick the reason the customer will be told."
    : null;
  const outcomeProblem = kind === "none" && cancelled ? "This order is already cancelled." : null;
  const problem = !kind ? "Pick what to do." : amountProblem ?? reasonProblem ?? outcomeProblem;

  const willCancel = !cancelled && outcome === "cancel";
  const confirmLabel = kind === "none"
    ? "Cancel the order"
    : willCancel ? `Refund ${usd(amountCents)} and cancel the order` : `Refund ${usd(amountCents)}`;

  function review() {
    setError("");
    if (problem) { setTriedReview(true); return; }
    setTriedReview(false);
    tapped.current = true;
    setStep("check");
  }

  async function confirm() {
    if (problem || !kind) return;
    setBusy(true);
    setError("");
    const body = {
      kind,
      outcome: cancelled ? "keep" : outcome,
      ...(kind === "partial" && forCards ? { cards: cardLines.map((l) => ({ cardId: l.card.id, amountCents: l.cents! })) } : {}),
      ...(kind === "partial" && !forCards ? { amountCents: toCents(orderAmount) ?? 0 } : {}),
      ...(kind === "minus_shipping" ? { keepInsurance, keepTip } : {}),
      ...(kind !== "none" ? { expectedCents: amountCents, reasonCode, ...(reasonCode === "other" ? { reasonText: reasonText.trim() } : {}) } : {}),
      sendEmail: sendEmail && !!props.customerEmail,
      note: note.trim() || undefined,
      // The amounts above are relative to this (the server refuses if the order changed otherwise)
      seenRefundedCents: facts.refundedCents,
      requestId,
    };
    const url = target.kind === "order" ? `/api/admin/orders/${target.orderId}/refund` : `/api/admin/refund-requests/${target.requestId}`;
    const payload = target.kind === "order"
      ? body
      : {
        action: "approve",
        mode: kind === "partial" ? (forCards ? "cards" : "amount") : kind,
        outcome: body.outcome,
        cards: body.cards,
        amountCents: body.amountCents,
        keepInsurance: body.keepInsurance,
        keepTip: body.keepTip,
        expectedCents: body.expectedCents,
        reasonCode: body.reasonCode,
        reasonText: body.reasonText,
        sendEmail: body.sendEmail,
        note: body.note,
        seenRefundedCents: body.seenRefundedCents,
      };
    let res: Response;
    try {
      res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    } catch {
      setBusy(false);
      // The refund may or may not have gone through: the same request id makes trying again safe
      setError("Network error. Check your connection and try again: it won't refund twice.");
      return;
    }
    const json = await res.json().catch(() => null);
    const data = (json ?? {}) as { error?: string; amountCents?: number; emailFailed?: boolean; failed?: string[]; cancelled?: boolean; partial?: boolean };
    // A success, or an answer saying nothing was refunded, ends this attempt (a fresh id: an
    // error Stripe saved under the old one can't come back). Part refunded: keep the id, so
    // Confirm again finishes that same refund and the customer hears about all of it. No
    // answer at all (a dropped connection): keep it too, it may have gone through
    if (res.ok || (json && !data.partial)) setRequestId(crypto.randomUUID());
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "The refund failed. Check the Stripe dashboard before trying again.");
      return;
    }
    // What did happen (a cancel that didn't go through isn't reported as done)
    const parts = [
      kind === "none" ? "Order cancelled." : `Refunded ${usd(data.amountCents ?? amountCents)}${data.cancelled && !cancelled ? " and cancelled the order" : ""}.`,
      willCancel && !data.cancelled && kind !== "none" ? "The order was not cancelled: check it and cancel it again." : null,
      data.failed?.length ? `Not refunded: ${data.failed.join(" · ")}` : null,
      data.emailFailed ? "The email to the customer failed: tell them another way." : null,
    ].filter(Boolean);
    setDone(parts.join(" "));
    setStep("choose");
    setOpen(false);
    setKind(null);
    // A refund changes the dashboard's numbers: drop their cache (its response re-renders this page)
    await refreshDashboardMetrics().catch(() => router.refresh());
  }

  // The kept lines as the order names them (its shipping line, "Packages back for added cards"...)
  const keptList = quote?.kept.map((l) => `${keepable.find((k) => k.key === l.key)?.label ?? l.label} ${usd(l.cents)}`).join(", ");
  const optionCls = (k: RefundKind) => `${OPTION} ${kind === k ? OPTION_ON : OPTION_OFF}`;
  const panelId = target.kind === "order" ? "refund-or-cancel" : `refund-or-cancel-${target.requestId}`;
  const titleId = `${panelId}-title`;

  return (
    <section id={panelId} aria-labelledby={titleId} className="scroll-mt-20 rounded-xl border border-border bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id={titleId} ref={headingRef} tabIndex={-1} className="font-heading font-black text-lg text-foreground outline-none">
          {step === "check" ? "Check before you confirm" : "Refund or cancel"}
        </h2>
        <RefundBadge status={status} paymentStatus={props.paymentStatus} refundedCents={facts.refundedCents} totalCents={facts.paidCents} className="text-sm" />
        {!open && (moneyChoices || !cancelled) && (
          <button
            type="button"
            onClick={() => { tapped.current = true; setOpen(true); setDone(""); }}
            className="ml-auto h-9 rounded-lg border border-foreground/70 bg-white px-4 text-sm font-bold text-foreground transition-colors hover:bg-secondary"
          >
            {moneyChoices ? "Refund or cancel…" : "Cancel the order…"}
          </button>
        )}
      </div>

      <p className="mt-1 text-sm text-muted-foreground">
        {!paid
          ? <>Not paid ({usd(facts.paidCents)} due).</>
          : props.noRefundReason
            // Paid in person (a show drop-off, an order entered by hand): nothing can go back through Stripe
            ? <>Paid {usd(facts.paidCents)} outside Stripe · refunded {usd(facts.refundedCents)}</>
            : <>Paid {usd(facts.paidCents)} · refunded {usd(facts.refundedCents)} · <span className="font-semibold text-foreground">{usd(left)} can still go back</span></>}
        {" · "}Status: <span className="font-semibold text-foreground">{props.statusLabel}</span>
      </p>
      {!canRefund && props.noRefundReason && <p className="mt-1 text-sm font-semibold text-foreground">{props.noRefundReason}</p>}
      {done && <p role="status" className="mt-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm font-semibold text-green-800">{done}</p>}

      {open && step === "choose" && (
        <div className="mt-4 flex flex-col gap-5">
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-bold uppercase tracking-widest text-muted-foreground">1. Money back</legend>
            {moneyChoices && (
              <>
                <label className={optionCls("full")}>
                  <input type="radio" name={`${panelId}-kind`} className="mt-1 accent-foreground" checked={kind === "full"} onChange={() => pickKind("full")} />
                  <span className="flex flex-col">
                    <span className="font-semibold text-foreground">Full refund · {usd(left)}</span>
                    <span className="text-xs text-muted-foreground">Everything paid (checkout, added cards, upgrades, payment links), less refunds already made.</span>
                  </span>
                </label>

                <label className={optionCls("minus_shipping")}>
                  <input type="radio" name={`${panelId}-kind`} className="mt-1 accent-foreground" checked={kind === "minus_shipping"} onChange={() => pickKind("minus_shipping")} />
                  <span className="flex min-w-0 flex-col">
                    <span className="font-semibold text-foreground">
                      Refund minus shipping &amp; handling · {usd(quoteRefund(facts, { kind: "minus_shipping", keepInsurance, keepTip }).amountCents)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {keepable.length
                        ? "Everything except what the shipping and labels cost."
                        : "This order has no shipping or handling charges, so this is the same as a full refund."}
                    </span>
                  </span>
                </label>
                {kind === "minus_shipping" && keepable.length > 0 && (
                  <div className="ml-7 flex flex-col gap-1.5 rounded-lg bg-secondary/40 p-3 text-sm">
                    <p className="text-xs font-bold text-foreground">We keep</p>
                    {keepable.filter((l) => l.key !== "insurance" && l.key !== "tip").map((l) => (
                      <p key={l.key} className="flex justify-between gap-3"><span>{l.label}</span><span className="font-semibold">{usd(l.cents)}</span></p>
                    ))}
                    {hasInsurance && (
                      <label className="flex items-center justify-between gap-3">
                        <span className="flex items-center gap-2"><input type="checkbox" className="accent-foreground" checked={keepInsurance} onChange={(e) => setKeepInsurance(e.target.checked)} />Keep the shipping insurance</span>
                        <span className="font-semibold">{usd(facts.charges.insuranceCents)}</span>
                      </label>
                    )}
                    {hasTip && (
                      <label className="flex items-center justify-between gap-3">
                        <span className="flex items-center gap-2"><input type="checkbox" className="accent-foreground" checked={keepTip} onChange={(e) => setKeepTip(e.target.checked)} />Keep the tip</span>
                        <span className="font-semibold">{usd(facts.charges.tipCents)}</span>
                      </label>
                    )}
                    {quote?.kind === "minus_shipping" && (
                      <p className="mt-1 border-t border-border pt-1.5 text-xs text-muted-foreground">
                        {quote.problem ?? <>Kept {usd(quote.keptCents)} · back to the customer <span className="font-semibold text-foreground">{usd(quote.amountCents)}</span></>}
                      </p>
                    )}
                  </div>
                )}

                <label className={optionCls("partial")}>
                  <input type="radio" name={`${panelId}-kind`} className="mt-1 accent-foreground" checked={kind === "partial"} onChange={() => pickKind("partial")} />
                  <span className="flex flex-col">
                    <span className="font-semibold text-foreground">Partial refund</span>
                    <span className="text-xs text-muted-foreground">An amount you choose, for the order or for the card(s) it&apos;s for.</span>
                  </span>
                </label>
                {kind === "partial" && (
                  <div className="ml-7 flex flex-col gap-3 rounded-lg bg-secondary/40 p-3 text-sm">
                    {cards.length > 0 && (
                      <fieldset className="flex flex-col gap-2">
                        <legend className="mb-1 text-xs font-bold text-foreground">Which card is it for? (optional)</legend>
                        {cards.map((c) => {
                          // The card's own figure starts the amount; any amount up to the order's left is allowed
                          const most = c.leftCents == null ? left : Math.min(c.leftCents, left);
                          const disabled = c.refunded || left <= 0;
                          const on = picked[c.id] !== undefined;
                          const inputId = `${panelId}-card-${c.id}`;
                          const typed = on ? toCents(picked[c.id] ?? "") : null;
                          const above = on && typed != null && c.leftCents != null && typed > c.leftCents && typed <= left;
                          const offers = ([["slab", "Slab cracking"], ["pregrade", "Pre-grade"]] as const)
                            .map(([key, label]) => ({ key, label, offer: c.addOnOffers?.[key] }))
                            .filter((o) => o.offer && o.offer.cents > 0);
                          return (
                            <div key={c.id} className="flex flex-wrap items-start gap-x-3 gap-y-1.5">
                              <label className={`flex min-w-0 flex-1 items-start gap-2 ${disabled ? "text-muted-foreground" : "cursor-pointer"}`}>
                                <input
                                  type="checkbox"
                                  className="mt-1 accent-foreground"
                                  disabled={disabled}
                                  checked={on}
                                  onChange={(e) => {
                                    setPicked((p) => {
                                      const next = { ...p };
                                      if (e.target.checked) next[c.id] = c.leftCents != null ? dollars(most) : "";
                                      else delete next[c.id];
                                      return next;
                                    });
                                    setAddedOns((t) => ({ ...t, [c.id]: {} }));
                                  }}
                                />
                                <span className="flex min-w-0 flex-col">
                                  <span className="break-words font-semibold">
                                    {c.name}
                                    {requestedCards.includes(c.id) && <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 align-middle text-[10px] font-bold text-amber-800">requested</span>}
                                  </span>
                                  <span className="text-xs text-muted-foreground">
                                    {c.refunded
                                      ? "Refunded"
                                      : c.fullCents == null || c.leftCents == null
                                        ? "Price not on record: type the amount"
                                        : `Paid ${usd(c.fullCents)} · ${usd(c.leftCents)} left${c.estimated ? " (estimated)" : ""}${c.workStarted ? " · work started" : ""}`}
                                  </span>
                                </span>
                              </label>
                              {on && (
                                <span className="flex w-full flex-col gap-1.5 pl-6">
                                  <span className="flex flex-wrap items-center gap-2">
                                    <label htmlFor={inputId} className="sr-only">Amount for {c.name}</label>
                                    {/* "$" and its box stay together; the quick-adds wrap beside or under them */}
                                    <span className="inline-flex items-center gap-2">
                                      <span className="text-muted-foreground">$</span>
                                      <input
                                        id={inputId}
                                        inputMode="decimal"
                                        aria-describedby={above ? `${inputId}-above` : undefined}
                                        className={INPUT.replace("w-full", "w-28")}
                                        value={picked[c.id]}
                                        placeholder="0.00"
                                        onChange={(e) => setPicked((p) => ({ ...p, [c.id]: e.target.value }))}
                                      />
                                    </span>
                                    {offers.map(({ key, label, offer }) => offer!.included ? (
                                      <span key={key} className="rounded-full border border-border bg-white px-2.5 py-1 text-xs text-muted-foreground">
                                        {label} {usd(offer!.cents)} included
                                      </span>
                                    ) : (
                                      <button
                                        key={key}
                                        type="button"
                                        aria-pressed={!!addedOns[c.id]?.[key]}
                                        onClick={() => toggleAddOn(c.id, key, offer!.cents)}
                                        className={`h-8 rounded-full border px-3 text-xs font-semibold transition-colors ${addedOns[c.id]?.[key] ? "border-foreground bg-foreground text-background" : "border-foreground/40 bg-white text-foreground hover:border-foreground"}`}
                                      >
                                        {addedOns[c.id]?.[key] ? "✓ " : "+ "}{label} {usd(offer!.cents)}
                                      </button>
                                    ))}
                                  </span>
                                  {above && (
                                    <span id={`${inputId}-above`} className="text-xs font-semibold text-amber-800">
                                      More than this card&apos;s {usd(c.leftCents!)}: the extra comes off the rest of the order.
                                    </span>
                                  )}
                                </span>
                              )}
                            </div>
                          );
                        })}
                        {pickedCards.length > 0 && (
                          <p className="text-xs text-muted-foreground">
                            Each amount starts at what the customer paid for that card (its fee and tax, and any slab cracking or pre-grade it carries), less what went back for it. Change it as you like: lower to refund part, or higher, up to the {usd(left)} left on the order. A card counts as refunded once what went back for it reaches what it was paid.
                          </p>
                        )}
                      </fieldset>
                    )}
                    {!forCards && (
                      <div className="flex flex-col gap-1">
                        <label htmlFor={`${panelId}-amount`} className="text-xs font-bold text-foreground">Amount for the order</label>
                        <span className="flex items-center gap-2">
                          <span className="text-muted-foreground">$</span>
                          <input id={`${panelId}-amount`} inputMode="decimal" className={`${INPUT} sm:w-36`} value={orderAmount} onChange={(e) => setOrderAmount(e.target.value)} placeholder={`0.00 to ${dollars(left)}`} />
                        </span>
                      </div>
                    )}
                    {forCards && <p className="text-sm font-semibold text-foreground">Total {usd(cardsTotal)}</p>}
                    {target.kind === "order" && (
                      <p className="text-xs text-muted-foreground">
                        A card&apos;s fee can also go back from <a href="#work-gates" className="font-semibold text-primary underline underline-offset-2">Terms &amp; work gates</a> before work starts.
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
            {/* A refund request is approved with money or denied (below the panel): no "No refund" there */}
            {!cancelled && target.kind === "order" && (
              <label className={optionCls("none")}>
                <input type="radio" name={`${panelId}-kind`} className="mt-1 accent-foreground" checked={kind === "none"} onChange={() => pickKind("none")} />
                <span className="flex flex-col">
                  <span className="font-semibold text-foreground">No refund</span>
                  <span className="text-xs text-muted-foreground">{paid ? "Cancel without giving money back (agreed with the customer)." : "Cancel this unpaid order."}</span>
                </span>
              </label>
            )}
          </fieldset>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-xs font-bold uppercase tracking-widest text-muted-foreground">2. The order</legend>
            {cancelled ? (
              <p className="text-sm text-muted-foreground">This order is already cancelled. A refund doesn&apos;t change that.</p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                <label className={`${OPTION} ${outcome === "cancel" ? OPTION_ON : OPTION_OFF}`}>
                  <input type="radio" name={`${panelId}-outcome`} className="mt-1 accent-foreground" checked={outcome === "cancel"} onChange={() => { setOutcome("cancel"); setOutcomeTouched(true); }} />
                  <span className="flex flex-col">
                    <span className="font-semibold text-foreground">Cancel the order</span>
                    <span className="text-xs text-muted-foreground">Work stops; the cards go back to the customer.</span>
                  </span>
                </label>
                <label className={`${OPTION} ${outcome === "keep" ? OPTION_ON : OPTION_OFF} ${kind === "none" ? "opacity-50" : ""}`}>
                  <input type="radio" name={`${panelId}-outcome`} className="mt-1 accent-foreground" disabled={kind === "none"} checked={outcome === "keep"} onChange={() => { setOutcome("keep"); setOutcomeTouched(true); }} />
                  <span className="flex flex-col">
                    <span className="font-semibold text-foreground">Keep the order going</span>
                    <span className="text-xs text-muted-foreground">Refund only; it stays {props.statusLabel}.</span>
                  </span>
                </label>
              </div>
            )}
          </fieldset>

          <fieldset className="flex flex-col gap-3">
            <legend className="mb-1 text-xs font-bold uppercase tracking-widest text-muted-foreground">3. Why, and telling the customer</legend>
            {kind !== "none" && (
              <div className="flex flex-col gap-1">
                <label htmlFor={`${panelId}-reason`} className="text-sm font-semibold text-foreground">Reason (required)</label>
                <select id={`${panelId}-reason`} className={INPUT} value={reasonCode} onChange={(e) => setReasonCode(e.target.value as RefundReasonCode | "")}>
                  <option value="">Pick a reason…</option>
                  {REFUND_REASONS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
                </select>
                {reasonCode === "other" ? (
                  <>
                    <label htmlFor={`${panelId}-reason-text`} className="mt-1 text-xs font-semibold text-foreground">What the customer reads</label>
                    <textarea id={`${panelId}-reason-text`} rows={2} maxLength={300} className={`${INPUT} h-auto py-2`} value={reasonText} onChange={(e) => setReasonText(e.target.value)} placeholder="One sentence, shown to the customer as you write it" />
                  </>
                ) : sentence ? (
                  <p className="text-xs text-muted-foreground">The customer reads: &ldquo;{sentence}&rdquo;</p>
                ) : null}
              </div>
            )}
            <div className="flex flex-col gap-1">
              <label htmlFor={`${panelId}-note`} className="text-sm font-semibold text-foreground">{target.kind === "request" ? "Note for support (optional)" : "Staff note (optional, only staff see it)"}</label>
              <input id={`${panelId}-note`} className={INPUT} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5 accent-foreground" checked={sendEmail && !!props.customerEmail} disabled={!props.customerEmail} onChange={(e) => setSendEmail(e.target.checked)} />
              <span>
                Email the customer{props.customerEmail ? <> (<span className="break-all">{props.customerEmail}</span>)</> : " (no email on the order)"}
                <span className="block text-xs text-muted-foreground">{kind === "none" ? "The order-cancelled email." : "What went back, for which cards, and why."}</span>
              </span>
            </label>
          </fieldset>

          {(error || (triedReview && problem)) && <p role="alert" className="text-sm font-semibold text-red-700">{error || problem}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={review} className="h-10 rounded-lg bg-foreground px-5 text-sm font-bold text-background transition-colors hover:bg-foreground/90">
              Review
            </button>
            <button type="button" onClick={() => { setOpen(false); setError(""); setTriedReview(false); }} className="h-10 rounded-lg border border-border bg-white px-4 text-sm font-semibold text-foreground hover:bg-secondary">
              Close
            </button>
          </div>
        </div>
      )}

      {open && step === "check" && kind && (
        <div className="mt-4 flex flex-col gap-4">
          <dl className="grid gap-x-4 rounded-lg border border-border bg-secondary/40 p-4 text-sm sm:grid-cols-[11rem_1fr] sm:gap-y-2 [&>dd]:mb-3 sm:[&>dd]:mb-0 [&>dd:last-child]:mb-0 [&>dt]:text-xs [&>dt]:font-semibold [&>dt]:uppercase [&>dt]:tracking-wide sm:[&>dt]:text-sm sm:[&>dt]:font-normal sm:[&>dt]:normal-case sm:[&>dt]:tracking-normal">
            <dt className="text-muted-foreground">Back to the customer</dt>
            <dd className="font-black text-foreground">
              {kind === "none" ? "Nothing" : <>{usd(amountCents)} <span className="font-normal text-muted-foreground">to their card, through Stripe{forCards ? `, for ${pickedCards.map((c) => c.name).join(", ")}` : ""}</span></>}
            </dd>
            {kind === "minus_shipping" && quote && (
              <>
                <dt className="text-muted-foreground">We keep</dt>
                <dd className="text-foreground">{usd(quote.keptCents)}{keptList ? ` (${keptList})` : ""}</dd>
              </>
            )}
            {kind !== "none" && (
              <>
                <dt className="text-muted-foreground">Still paid after it</dt>
                <dd className="text-foreground">{usd(Math.max(0, left - amountCents))}</dd>
              </>
            )}
            <dt className="text-muted-foreground">The order</dt>
            <dd className="font-semibold text-foreground">
              {cancelled ? "Stays cancelled" : willCancel ? "Cancelled: work stops and the cards go back to the customer" : `Keeps going (stays ${props.statusLabel})`}
            </dd>
            {kind !== "none" && sentence && (
              <>
                <dt className="text-muted-foreground">Reason they read</dt>
                <dd className="text-foreground">&ldquo;{sentence}&rdquo;</dd>
              </>
            )}
            <dt className="text-muted-foreground">Email</dt>
            <dd className="text-foreground">{sendEmail && props.customerEmail ? <>To <span className="break-all">{props.customerEmail}</span></> : "No email"}</dd>
            {note.trim() && (
              <>
                <dt className="text-muted-foreground">{target.kind === "request" ? "Note for support" : "Staff note"}</dt>
                <dd className="text-foreground">{note.trim()}</dd>
              </>
            )}
          </dl>
          {kind !== "none" && <p className="text-xs text-muted-foreground">A refund can&apos;t be undone.</p>}
          {error && <p role="alert" className="text-sm font-semibold text-red-700">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={confirm} disabled={busy} className="h-10 rounded-lg bg-red-700 px-5 text-sm font-bold text-white transition-colors hover:bg-red-800 disabled:opacity-50">
              {busy ? "Working…" : confirmLabel}
            </button>
            <button type="button" onClick={() => { tapped.current = true; setStep("choose"); setError(""); }} disabled={busy} className="h-10 rounded-lg border border-border bg-white px-4 text-sm font-semibold text-foreground hover:bg-secondary disabled:opacity-50">
              Back
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
