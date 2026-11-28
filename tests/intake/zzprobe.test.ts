import { test } from "node:test";
import { planBagLabel } from "@/lib/intake/labels/layout";
import { fullWidthPoints, stockPoints } from "@/lib/intake/labels/stock";
import type { LabelBag } from "@/lib/intake/labels/types";
const bag = (n: number, over: Partial<LabelBag> = {}): LabelBag => ({
  bagCode: "CD-10482-P", tierName: "Platinum", orderNumber: "CD-10482", customerName: "Jordan Reyes", receivedOn: "2026-11-15", dueDate: "2026-12-07",
  cards: Array.from({ length: n }, (_, i) => ({ seq: i + 3, code: `CD-10482-${String(i + 3).padStart(2, "0")}`, name: "Michael Jordan", year: "1986", set: "Fleer Basketball", number: String(57 + i) })),
  ...over,
});
test("probe", () => {
  const stocks = { "4x6@3.2": stockPoints("4x6", 3.2), "50x80": fullWidthPoints("50x80mm"), "4x6@2": stockPoints("4x6", 2), "4x6@4": stockPoints("4x6", 4), "3x5@2.6": stockPoints("3x5", 2.6), "3x5@2": stockPoints("3x5", 2), "4x3@3.2": stockPoints("4x3", 3.2), "4x3@4": stockPoints("4x3", 4), "4x3@2": stockPoints("4x3", 2) };
  const bags = { b1: bag(1), b4: bag(4), b16: bag(16), b40: bag(40), fast: bag(4, { tierName: "Fast Pass", bagCode: "CD-12345-F12" }), dia: bag(3, { tierName: "Diamond", bagCode: "CD-2549-D" }), long: bag(12, { customerName: "Maria de los Angeles Gutierrez-Fernandez", bagCode: "CD-12345-P12", orderNumber: "CD-12345", otherBags: [{ bagCode: "CD-12345-G", tierName: "Gold", cardCount: 12 }] }) };
  for (const [sn, s] of Object.entries(stocks)) for (const [bn, b] of Object.entries(bags)) {
    const a = planBagLabel(b, s).fit, r = planBagLabel({ ...b, refunded: true }, s).fit;
    const flag = a.nameSize !== r.nameSize || a.shown !== r.shown ? "  <<<" : "";
    console.log(sn.padEnd(8), bn.padEnd(5), String(r.refundedMark).padEnd(7), "name", a.nameSize, r.nameSize, "shown", a.shown, r.shown, flag);
  }
});
