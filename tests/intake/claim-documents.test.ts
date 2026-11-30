/**
 * Claim documents (lib/claim-documents): the order's records turned into the
 * PDF the admin downloads for a shipping claim (USPS insurance). The invoice
 * lines and totals (the order page's Payment Breakdown), missing data
 * ("Not on record", left out, never made up), the declared values, the
 * photo plan, the file name, the PDF itself, and the loader reading a fake
 * database without writing anything. Writes the sample PDF of an order
 * shaped like CD-1516 to tests/intake/e2e/out/claim-documents-sample.pdf
 * (git-ignored).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import sharp from "sharp";
import {
  buildClaimDoc, claimFilename, declaredValues, invoiceLines, pageFooter, photoPlan,
  type ClaimData, type ClaimDoc, type DocElement, type StripePaymentRecord,
} from "@/lib/claim-documents/model";
import { renderClaimPdf } from "@/lib/claim-documents/pdf";
import { imageFormat, loadClaimData } from "@/lib/claim-documents/load";
import { paymentBreakdown } from "@/lib/payment-breakdown";

process.env.BUSINESS_SHIPPING_NAME = "The Card Doc";
process.env.BUSINESS_SHIPPING_STREET1 = "PMB 295";
process.env.BUSINESS_SHIPPING_STREET2 = "";
process.env.BUSINESS_SHIPPING_CITY = "Ridgewood";
process.env.BUSINESS_SHIPPING_STATE = "NJ";
process.env.BUSINESS_SHIPPING_ZIP = "07450";
process.env.CONTACT_EMAIL = "thecarddoc1@gmail.com";
delete process.env.BUSINESS_SHIPPING_PHONE;

const ORDER_ID = "6f37e8de-400f-483c-a6f0-4f4042f27c24";
const CARD_IDS = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];

/** An order shaped like CD-1516 (as the database holds it): Bronze, self-ship from Ireland, paid $274.11, shipped back Oct 20. */
function cd1516(): ClaimData {
  const payment: StripePaymentRecord = {
    kind: "order", paymentIntentId: "pi_3Fixture1516", chargeId: "ch_3Fixture1516", created: Date.parse("2026-08-10T19:23:05Z") / 1000,
    amountCents: 27411, refundedCents: 0, currency: "usd", status: "succeeded", methodType: "card", brand: "visa", last4: "4242",
    expMonth: 4, expYear: 2029, wallet: null, billingName: "Luke Nelson", billingEmail: "luke@example.com", billingPostalCode: "D06Y291",
    billingCountry: "IE", receiptNumber: "1516-0001", receiptUrl: "https://pay.stripe.com/receipts/payment/fixture-cd-1516", statementDescriptor: "THE CARD DOC",
  };
  return {
    now: new Date("2026-11-30T17:00:00Z"),
    business: { addressLines: ["PMB 295", "Ridgewood, NJ 07450"], email: "thecarddoc1@gmail.com", phone: null, legalName: "The Card Doc" },
    order: {
      id: ORDER_ID, order_number: "CD-1516", created_at: "2026-08-10T19:22:29.640Z", status: "shipped_back", payment_status: "paid",
      payment_method: null, customer_name: "Luke Nelson ", customer_email: "luke@example.com", customer_phone: null,
      ship_from_address: { zip: "D06Y291", city: "Rathgar", name: "Luke Nelson ", state: null, country: "IE", street1: "11 Terenure Road East", street2: null },
      ship_to_address: { zip: "07450", city: "Ridgewood", name: "The Card Doc", state: "NJ", country: "US", street1: "PMB 295" },
      inbound_method: "self_ship", inbound_carrier: "USPS", inbound_service_level: "First Class Package International Service",
      inbound_tracking_number: null, inbound_cost_cents: 0, tracking_number: "CA010833825US", return_label_url: "https://shippo-delivery.s3.amazonaws.com/fixture.pdf",
      stripe_session_id: "cs_live_fixture1516", stripe_payment_intent_id: null,
      subtotal_cents: 22500, shipping_cents: 3420, total_cents: 27411, discount_cents: 0, restoration_tier: "regular",
      insurance_declared_value_cents: null, insurance_type: null, add_signature_confirmation: false, refunded_cents: 0,
      slab_crack_count: 0, gift_card_discount_cents: 0, loyalty_discount_percent: null, restoration_photos: null,
    },
    cards: [
      { id: CARD_IDS[0], card_name: "Blastoise ", card_set: "1999", card_number: "2", estimated_value_cents: 40000, status: "active", refunded_cents: 0, created_at: "2026-08-10T19:22:29.715Z" },
      { id: CARD_IDS[1], card_name: "Venosaur ", card_set: "1999", card_number: "15", estimated_value_cents: 40000, status: "active", refunded_cents: 0, created_at: "2026-08-10T19:22:29.715Z" },
      { id: CARD_IDS[2], card_name: "Snorlax ", card_set: "1999", card_number: "51", estimated_value_cents: 20000, status: "active", refunded_cents: 0, created_at: "2026-08-10T19:22:29.715Z" },
    ],
    services: [],
    events: [
      { event_type: "checkout_initiated", description: "Checkout session created — tier: regular", is_customer_visible: false, created_at: "2026-08-10T19:22:29.741Z" },
      { event_type: "customer_signed", description: "Customer signed the Terms & Conditions at checkout. Signature on file: https://pnwokbuprjjkmejjamsb.supabase.co/storage/v1/object/public/card-photos/signatures/fixture.png", is_customer_visible: false, created_at: "2026-08-10T19:22:29.766Z" },
      { event_type: "payment_received", description: "Payment confirmed via Stripe", is_customer_visible: true, created_at: "2026-08-10T19:23:09.435Z" },
      { event_type: "status_updated", description: "Status updated to: Cards Received", is_customer_visible: true, created_at: "2026-08-31T19:21:40.532Z" },
      { event_type: "status_updated", description: "Return label purchased — marked Shipped Back. Tracking: CA010833825US", is_customer_visible: true, created_at: "2026-10-20T23:50:18.483Z" },
    ],
    refunds: [],
    signatures: [],
    agreements: [],
    bagShipments: [],
    inboundLabels: [],
    stripe: { state: "ok", payments: [payment] },
    showDropoff: null,
    photos: [],
  };
}

/** Everything the document says, as text (headings, fields, tables, lines). */
function docText(doc: ClaimDoc): string {
  const el = (e: DocElement): string[] => {
    switch (e.type) {
      case "subheading": case "para": case "note": return [e.text];
      case "fields": return e.rows.map(([l, v]) => `${l}: ${v}`);
      case "amounts": return [...e.rows, ...(e.total ?? [])].map((r) => `${r.label}: ${r.amount}`);
      case "table": return [e.columns.map((c) => c.label).join(" | "), ...e.rows.map((r) => r.join(" | ")), ...(e.footer ? [e.footer.join(" | ")] : [])];
      case "photos": return e.items.map((i) => `[photo] ${i.caption}`);
    }
  };
  return [doc.title, doc.intro, ...doc.business.lines, ...doc.meta.map(([l, v]) => `${l}: ${v}`), ...doc.guide.map(([l, v]) => `${l}: ${v}`),
    ...doc.sections.flatMap((s) => [s.heading, ...s.elements.flatMap(el)])].join("\n");
}

const section = (doc: ClaimDoc, name: string) => {
  const s = doc.sections.find((x) => x.heading.includes(name));
  assert.ok(s, `section "${name}"`);
  return s;
};

/** The text drawn on the PDF's pages: its streams inflated, the hex strings decoded (WinAnsi ~ latin1). */
function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  const out: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;
    try {
      const s = inflateSync(Buffer.from(raw.slice(start, end), "latin1")).toString("latin1");
      out.push(s.replace(/<([0-9A-Fa-f]+)>/g, (_x, hex: string) => Buffer.from(hex, "hex").toString("latin1")));
    } catch {
      // not a Flate stream (an image)
    }
    re.lastIndex = end + "endstream".length;
  }
  return out.join("\n");
}

test("file name: CD-XXXX-claim-documents.pdf, safe characters only", () => {
  assert.equal(claimFilename("CD-1516"), "CD-1516-claim-documents.pdf");
  assert.equal(claimFilename(1234), "R1234-claim-documents.pdf");
  assert.equal(claimFilename(' CD-9"/\\x '), "CD-9-x-claim-documents.pdf");
  assert.equal(claimFilename(""), "order-claim-documents.pdf");
});

test("invoice: the order page's Payment Breakdown lines add up to the total charged", () => {
  const d = cd1516();
  const { rows, totalCents } = invoiceLines(d);
  assert.deepEqual(rows.map((r) => [r.label, r.cents]), [
    ["Restoration — Bronze (3 cards)", 22500],
    ["Sales Tax (6.625%)", 1491],
    ["Return shipping (customer ships in)", 3420],
  ]);
  assert.equal(totalCents, 27411);
  assert.equal(rows.reduce((s, r) => s + r.cents, 0), totalCents);

  const text = docText(buildClaimDoc(d));
  assert.match(text, /Total charged: \$274\.11/);
  assert.match(text, /Payment status: Paid/);
  assert.match(text, /No refunds on record\. Net paid equals the total charged\./);
});

test("payment breakdown: the page's own call (no options) is unchanged; the PDF names the tip", () => {
  const order = { subtotal_cents: 10000, total_cents: 10000 + 663 + 1142 + 500, shipping_cents: 1142, restoration_tier: "premium", inbound_method: "buy_label" };
  const page = paymentBreakdown({ order, cards: [{ tier: null }], instagramPaidCents: 25000, repaidCents: 0 });
  assert.deepEqual(page.rows.map((r) => [r.label, r.cents, r.tone ?? null]), [
    ["Restoration — premium (1 card)", 10000, null],
    ["Sales Tax (6.625%)", 663, "muted"],
    ["Shipping (prepaid label)", 1142, "muted"],
    ["Other charges (slab crack, add-ons — check Stripe)", 500, "warn"],
  ]);
  const pdf = paymentBreakdown({ order, cards: [{ tier: null }], instagramPaidCents: 25000, repaidCents: 0 }, { tipCents: 500, tierLabel: () => "Gold" });
  assert.deepEqual(pdf.rows.map((r) => r.label), ["Restoration — Gold (1 card)", "Sales Tax (6.625%)", "Shipping (prepaid label)", "Tip"]);

  // The tip comes from what the customer signed at checkout
  const d = cd1516();
  d.order = { ...d.order, inbound_method: "buy_label", total_cents: (d.order.total_cents ?? 0) + 500 };
  d.signatures = [{
    type: "master_terms", typed_full_name: "Luke Nelson", signed_at: "2026-08-10T19:22:29Z", terms_version: "1.1",
    card_snapshot: { cards: [], order_lines: [{ name: "Prepaid shipping label, to us and back", cents: 3420 }, { name: "Sales tax", cents: 1491 }, { name: "Tip", cents: 500 }], total_cents: 27911 },
  }];
  const lines = invoiceLines(d).rows.map((r) => r.label);
  assert.ok(lines.includes("Tip"));
  assert.ok(!lines.some((l) => l.startsWith("Other charges")));
});

test("statement of value: the customer's declared values, labelled as theirs, totalled; changes after checkout marked", () => {
  const d = cd1516();
  const doc = buildClaimDoc(d);
  const val = docText({ ...doc, sections: [section(doc, "Statement of value")] });
  assert.match(val, /Declared value \(as stated by the customer at checkout\)/);
  assert.match(val, /not an appraisal/);
  assert.match(val, /Blastoise\nSet: 1999 · #2 \| - \| \$400\.00 \| No/);
  assert.match(val, /Total declared value \(3 cards\) \|\s+\| \$1,000\.00/);
  assert.match(val, /Insurance: None on record/);
  // The old Terms & Conditions signature (before Terms v1.0) is listed with its date
  assert.match(val, /Aug 10, 2026, 3:22 PM ET: Customer signed the Terms & Conditions at checkout/);

  // An admin changed a value after checkout: the checkout value shows, the new one is noted
  d.cards[0] = { ...d.cards[0], estimated_value_cents: 55000, original_data: { estimated_value_cents: 40000 } };
  assert.deepEqual(declaredValues(d.cards[0]), { checkout: 40000, now: 55000 });
  const changed = docText(buildClaimDoc(d));
  assert.match(changed, /\$400\.00\*/);
  assert.match(changed, /card 1 now shows \$550\.00/);

  // The signed record of values (Terms v1.0 and later)
  d.signatures = [{
    type: "master_terms", typed_full_name: "Luke Nelson", signed_at: "2026-10-30T14:00:00Z", terms_version: "1.1",
    card_snapshot: {
      cards: [{ card_name: "Blastoise", card_set: "Base Set", card_number: "2", declared_value_cents: 40000, services: [{ name: "Bronze - Full Restoration", cents: 7500 }] }],
      order_lines: [{ name: "Shipping insurance: declined" }, { name: "Sales tax", cents: 497 }], total_cents: 11417,
    },
  }];
  const signed = docText(buildClaimDoc(d));
  assert.match(signed, /Signed by Luke Nelson on Oct 30, 2026, 10:00 AM ET \(Terms of Service v1\.1\)/);
  assert.match(signed, /1\. Base Set Blastoise #2 \| \$400\.00 \| Bronze - Full Restoration: \$75\.00/);
  assert.match(signed, /Total signed for: \$114\.17/);
});

test("shipping and history: return tracking, the shipped-back entry, the customer's timeline", () => {
  const doc = buildClaimDoc(cd1516());
  const text = docText(doc);
  assert.match(text, /Return tracking number: CA010833825US/);
  assert.match(text, /Return service paid for: USPS First Class Package International Service/);
  assert.match(text, /Shipping charged: \$34\.20 \(return shipping\)/);
  assert.match(text, /How: The customer shipped the cards on their own/);
  assert.match(text, /Oct 20, 2026, 7:50 PM ET \| Return label purchased — marked Shipped Back\. Tracking: CA010833825US/);
  const history = docText({ ...doc, sections: [section(doc, "Order history")] });
  assert.match(history, /Aug 10, 2026, 3:22 PM ET \| Order CD-1516 placed online/);
  assert.match(history, /Payment confirmed via Stripe/);
  assert.doesNotMatch(history, /Checkout session created/, "internal entries stay out of the customer's timeline");
  assert.match(text, /Payment method: Visa ending 4242 \(exp 04\/2029\)/);
  assert.match(text, /Stripe receipt: https:\/\/pay\.stripe\.com\/receipts\/payment\/fixture-cd-1516/);
  assert.match(text, /Receipt number: 1516-0001/);
});

test("missing data: 'Not on record' or left out, never made up; Stripe unreadable still makes the document", () => {
  const doc = buildClaimDoc({
    now: new Date("2026-11-30T17:00:00Z"),
    business: { addressLines: null, email: "thecarddoc1@gmail.com", phone: null, legalName: null },
    order: { id: "x", order_number: "CD-9", created_at: "2026-11-01T12:00:00Z", stripe_session_id: "cs_x", total_cents: 0 },
    cards: [{ id: "c1", card_name: null, estimated_value_cents: null }],
    services: [], events: [], refunds: null, signatures: [], agreements: [], bagShipments: [], inboundLabels: [],
    stripe: { state: "unavailable", reason: "Stripe took too long" },
    showDropoff: null,
    photos: [{ key: "c0-p0", url: "https://x.supabase.co/a.heic", caption: "Card 1", image: null, skipped: "not a JPG or PNG" }],
  });
  const text = docText(doc);
  assert.match(text, /Address: Not on record/);
  assert.match(text, /Phone: Not on record/);
  assert.match(text, /Payment record unavailable: Stripe couldn't be read \(Stripe took too long\)/);
  assert.match(text, /Stripe checkout session: cs_x/);
  assert.match(text, /The refund records couldn't be read\./);
  assert.match(text, /No signed record on file for this order\./);
  assert.match(text, /The photos on file couldn't be included\./);
  assert.match(text, /Return tracking number: Not on record/);
  assert.match(text, /1 \| Card \| - \| Not on record \| No/);
  assert.doesNotMatch(text, /Total declared value/, "no total without a value");
  assert.doesNotMatch(text, /undefined|null|NaN/);

  // Not paid through Stripe: the stored method, or "Not on record"
  const cash = docText(buildClaimDoc({ ...cd1516(), order: { ...cd1516().order, stripe_session_id: null, payment_method: "cash" }, stripe: { state: "none" } }));
  assert.match(cash, /No Stripe checkout or payment is stored on this order\./);
  assert.match(cash, /Paid via: Cash/);
});

test("refunds: each ledger refund with its date, the total refunded and the net paid", () => {
  const d = cd1516();
  d.order = { ...d.order, refunded_cents: 7500, payment_status: "paid" };
  d.cards[2] = { ...d.cards[2], status: "refunded", refunded_cents: 7500, refunded_at: "2026-09-01T15:00:00Z" };
  d.refunds = [{ amount_cents: 7500, refunded_at: "2026-09-01T15:00:00Z", status: "succeeded", stripe_refund_id: "re_fixture", card_id: CARD_IDS[2] }];
  const text = docText(buildClaimDoc(d));
  assert.match(text, /Sep 1, 2026, 11:00 AM ET \| \$75\.00 \| Card 3: Snorlax \| re_fixture/);
  assert.match(text, /Refunded: -\$75\.00/);
  assert.match(text, /Net paid: \$199\.11/);
  assert.match(text, /Refunded \(\$75\.00\), Sep 1, 2026/);
});

test("photos: up to 3 per card (one taken on arrival when there is one), https only, then the order's", () => {
  const plan = photoPlan([
    { id: "a", card_name: "A", photo_urls: ["https://s.supabase.co/1.jpg", "https://s.supabase.co/2.jpg", "https://s.supabase.co/3.jpg", "https://s.supabase.co/4.jpg"], receiving_photo_urls: ["https://s.supabase.co/r1.jpg"] },
    { id: "b", card_name: "B", photo_urls: ["http://insecure/x.jpg", "https://s.supabase.co/b.png"] },
  ], { restoration_photos: ["https://s.supabase.co/o1.jpg"] });
  assert.deepEqual(plan.map((p) => p.caption), [
    "Card 1: A, customer's photo 1", "Card 1: A, customer's photo 2", "Card 1: A, photo on arrival 1",
    "Card 2: B, customer's photo 1",
    "Order photo 1 (restoration)",
  ]);
  assert.equal(imageFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpg");
  assert.equal(imageFormat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), "png");
  assert.equal(imageFormat(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70])), null);
});

test("the PDF: starts with %PDF, holds the order number on every page's footer, embeds the photos", async () => {
  const d = cd1516();
  const jpg = new Uint8Array(await sharp({ create: { width: 500, height: 700, channels: 3, background: "#c9d3ff" } }).jpeg().toBuffer());
  const png = new Uint8Array(await sharp({ create: { width: 700, height: 500, channels: 3, background: "#e4e9ff" } }).png().toBuffer());
  d.photos = [
    { key: "c0-p0", url: "https://s.supabase.co/1.jpg", caption: "Card 1: Blastoise, customer's photo 1", image: { bytes: jpg, format: "jpg" } },
    { key: "c0-p1", url: "https://s.supabase.co/2.png", caption: "Card 1: Blastoise, customer's photo 2", image: { bytes: png, format: "png" } },
    // Says JPG but isn't: left out, the PDF still made
    { key: "c1-p0", url: "https://s.supabase.co/3.jpg", caption: "Card 2: Venosaur, customer's photo 1", image: { bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]), format: "jpg" } },
  ];
  const doc = buildClaimDoc(d);
  const bytes = await renderClaimPdf(doc);
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString("latin1"), "%PDF-");
  const loaded = await PDFDocument.load(bytes);
  assert.match(loaded.getTitle() ?? "", /CD-1516/);
  const pages = loaded.getPageCount();
  assert.ok(pages >= 3, `pages: ${pages}`);
  const { width, height } = loaded.getPage(0).getSize();
  assert.deepEqual([width, height], [612, 792], "US Letter");
  const text = pdfText(bytes);
  for (let i = 1; i <= pages; i++) assert.ok(text.includes(pageFooter(doc, i, pages)), `footer of page ${i}`);
  assert.ok(text.includes("The Card Doc · Order CD-1516 · page 1 of"));
  assert.ok(text.includes("Claim documents: order CD-1516"));
  assert.ok(text.includes("CA010833825US"));
});

test("the sample: an order shaped like CD-1516, written to tests/intake/e2e/out/claim-documents-sample.pdf", async () => {
  const bytes = await renderClaimPdf(buildClaimDoc(cd1516()));
  const out = path.join(process.cwd(), "tests", "intake", "e2e", "out");
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "claim-documents-sample.pdf"), bytes);
  assert.ok(bytes.length < 200_000, `size ${bytes.length}`);
});

test("loader: reads the order's records from the database (reads only) and hands them to the document", async () => {
  const d = cd1516();
  const tables: Record<string, Record<string, unknown>[]> = {
    orders: [d.order as unknown as Record<string, unknown>],
    cards: d.cards.map((c) => ({ ...c, order_id: ORDER_ID, photo_urls: c.id === CARD_IDS[0] ? ["https://pnwokbuprjjkmejjamsb.supabase.co/storage/v1/object/public/card-photos/a.jpg"] : null })),
    order_services: [],
    order_events: d.events.map((e) => ({ ...e, order_id: ORDER_ID })),
    refunds: [],
    signatures: [],
    order_agreements: [],
    bag_shipments: [{ order_id: ORDER_ID, bag_id: "bag-1", status: "shipped", carrier: "USPS", service: "Priority Mail", tracking_number: "9305520845500021050693", cost_cents: 962, insurance_cents: null, purchased_at: "2026-10-20T23:50:00Z", shipped_at: "2026-10-20T23:50:00Z" }],
    tier_bags: [{ id: "bag-1", bag_code: "CD-1516-B" }],
    inbound_labels: [],
    show_dropoffs: [],
    terms_versions: [],
  };
  const calls: string[] = [];
  const admin = fakeSupabase(tables, calls);
  const data = await loadClaimData(admin as never, ORDER_ID, {
    now: () => new Date("2026-11-30T17:00:00Z"),
    stripe: async () => ({ state: "unavailable", reason: "test" }),
    photo: async () => ({ skipped: "test" }),
  });
  assert.ok(data);
  assert.equal(data.cards.length, 3);
  assert.equal(data.bagShipments[0].bag_code, "CD-1516-B");
  assert.equal(data.photos.length, 1);
  assert.equal(data.photos[0].image, null);
  assert.deepEqual(data.refunds, []);
  assert.ok(calls.every((c) => c.startsWith("select ")), `reads only: ${calls.filter((c) => !c.startsWith("select ")).join(", ")}`);
  const text = docText(buildClaimDoc(data));
  assert.match(text, /Package: 1: bag CD-1516-B \(shipped\)/);
  assert.match(text, /Tracking number: 9305520845500021050693/);
  assert.match(text, /PMB 295\nRidgewood, NJ 07450/);

  assert.equal(await loadClaimData(fakeSupabase({ ...tables, orders: [] }, []) as never, ORDER_ID, { stripe: async () => ({ state: "none" }), photo: async () => ({ skipped: "x" }) }), null);
});

/** A read-only stand-in for the Supabase client: select / eq / in / order / limit / maybeSingle, nothing that writes. */
function fakeSupabase(tables: Record<string, Record<string, unknown>[]>, calls: string[]) {
  return {
    from(table: string) {
      let rows = [...(tables[table] ?? [])];
      const q = {
        select(cols: string) { calls.push(`select ${table} ${cols}`); return q; },
        eq(col: string, v: unknown) { rows = rows.filter((r) => r[col] === v); return q; },
        in(col: string, vs: unknown[]) { rows = rows.filter((r) => vs.includes(r[col])); return q; },
        order() { return q; },
        limit(n: number) { rows = rows.slice(0, n); return q; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then(resolve: (v: { data: unknown; error: null }) => unknown, reject?: (e: unknown) => unknown) {
          return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
        },
      };
      return q;
    },
  };
}
