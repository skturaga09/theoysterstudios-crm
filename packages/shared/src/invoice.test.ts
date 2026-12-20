import { expect, it } from "vitest";
import { invoiceSoFar, invoiceTotals } from "./invoice";

it("splits 18% GST and tracks the balance", () => {
  const lines = [{ qty: 1, ratePaise: 100001 }];
  const intra = invoiceTotals({ supply: "intra", lines, payments: [{ amountPaise: 50000 }] });
  expect(intra).toMatchObject({ subtotal: 100001, cgst: 9000, sgst: 9000, igst: 0, total: 118001, paid: 50000, due: 68001 });
  expect(intra.cgst + intra.sgst).toBe(Math.round(100001 * 0.18));
  expect(invoiceTotals({ supply: "inter", lines, payments: [{ amountPaise: 200000 }] })).toMatchObject({ igst: 18000, due: 0 });
  // A credit note lowers what's due, like a payment.
  expect(invoiceTotals({ supply: "intra", lines, payments: [{ amountPaise: 50000 }], credits: [{ totalPaise: 11800 }] })).toMatchObject({ credited: 11800, due: 56201 });
});

it("charges no GST on a cash bill", () => {
  expect(invoiceTotals({ kind: "cash", supply: "intra", lines: [{ qty: 2, ratePaise: 29_475_00 }], payments: [{ amountPaise: 10_000_00 }] })).toMatchObject({ subtotal: 58_950_00, cgst: 0, sgst: 0, igst: 0, total: 58_950_00, due: 48_950_00 });
});

it("says what has settled an invoice so far, for reminders", () => {
  const inv = { number: "TOS/26-27/013", supply: "intra" as const, lines: [{ qty: 1, ratePaise: 53_000_00 }], payments: [] as { amountPaise: number; tdsPaise?: number }[] };
  expect(invoiceSoFar(inv)).toBe("invoice TOS/26-27/013");
  inv.payments.push({ amountPaise: 50_000_00, tdsPaise: 1_251_00 });
  expect(invoiceSoFar(inv)).toBe("invoice TOS/26-27/013: ₹62,540 total · ₹50,000 received · ₹1,251 TDS");
  expect(invoiceTotals(inv).due).toBe(11_289_00);
});
