import type { Paise } from "./money";

export type InvoiceMath = {
  /** "cash": a bill without GST, in its own number series. Missing = a GST tax invoice. */
  kind?: "tax" | "cash";
  supply: "intra" | "inter";
  lines: { qty: number; ratePaise: Paise }[];
  /** Money received; tdsPaise is income tax the client withheld from that payment (it settles the invoice too). */
  payments: { amountPaise: Paise; tdsPaise?: Paise }[];
  /** Credit notes raised against the invoice (their total including GST). */
  credits?: { totalPaise: Paise }[];
};

/** 18% GST: intra-state splits into CGST + SGST, inter-state is IGST. Shared so web and API agree to the paisa. */
export function invoiceTotals(inv: InvoiceMath) {
  const subtotal = inv.lines.reduce((a, l) => a + Math.round(l.qty * l.ratePaise), 0);
  const gst = inv.kind === "cash" ? 0 : Math.round(subtotal * 0.18);
  const total = subtotal + gst;
  const paid = inv.payments.reduce((a, p) => a + p.amountPaise, 0);
  const tds = inv.payments.reduce((a, p) => a + (p.tdsPaise ?? 0), 0);
  const credited = (inv.credits ?? []).reduce((a, c) => a + c.totalPaise, 0);
  return {
    subtotal,
    cgst: inv.supply === "intra" ? Math.round(gst / 2) : 0,
    sgst: inv.supply === "intra" ? gst - Math.round(gst / 2) : 0,
    igst: inv.supply === "inter" ? gst : 0,
    total,
    paid,
    tds,
    credited,
    due: Math.max(0, total - paid - tds - credited),
  };
}
