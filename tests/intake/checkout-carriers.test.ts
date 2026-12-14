/**
 * Carriers hidden at checkout (lib/checkout-carriers.ts): UPS is left out of
 * every customer rate list and refused when a quote is checked; USPS and the
 * rest stay.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HIDDEN_CHECKOUT_CARRIERS, offeredAtCheckout } from "@/lib/checkout-carriers";

test("UPS is hidden at checkout, whatever its spelling", () => {
  assert.ok(HIDDEN_CHECKOUT_CARRIERS.includes("UPS"));
  for (const p of ["UPS", "ups", " UPS "]) assert.equal(offeredAtCheckout(p), false, p);
});

test("USPS and other carriers are still offered (USPS is not mistaken for UPS)", () => {
  for (const p of ["USPS", "usps", "FedEx", "DHL Express"]) assert.equal(offeredAtCheckout(p), true, p);
});

test("a rate list keeps its 5 cheapest after UPS is taken out", () => {
  const rates = [
    { provider: "UPS", amount: "9.10" },
    { provider: "USPS", amount: "10.20" },
    { provider: "UPS", amount: "11.00" },
    { provider: "USPS", amount: "12.40" },
    { provider: "USPS", amount: "15.00" },
    { provider: "USPS", amount: "31.50" },
    { provider: "USPS", amount: "40.00" },
  ];
  const offered = rates.filter((r) => offeredAtCheckout(r.provider)).slice(0, 5);
  assert.equal(offered.length, 5);
  assert.ok(offered.every((r) => r.provider === "USPS"));
});
