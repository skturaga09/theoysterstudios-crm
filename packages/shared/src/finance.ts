import type { PlanStep } from "./domain";
import { invoiceTotals, type InvoiceMath } from "./invoice";
import { addDays, istDay } from "./projects";
import type { Business } from "./domain";

export type ScheduleItem = { id: string; label: string; amountPaise: number; dueDate?: string; invoiceId?: string };

/** A service added to a confirmed booking; its amount is already inside the deal's value. */
export type Extra = { id: string; name: string; amountPaise: number; date: string };
type Billed = { lines: { desc: string; qty: number; ratePaise: number }[]; credits?: { taxablePaise: number }[]; cancelled?: boolean };

/**
 * What a project still has to be invoiced for, before GST: the booked service, then each added service. A line on
 * an earlier invoice with an added service's name counts for that service; anything else billed counts for the
 * booking first. The parts always add up to the value less what's been invoiced (credit notes give it back).
 * `monthly`: the booking itself is a retainer billed elsewhere, so only added services are left.
 */
export function unbilledLines(deal: { title: string; valuePaise: number; extras?: Extra[] }, invoices: Billed[], monthly = false): { desc: string; amountPaise: number }[] {
  const key = (name: string) => name.trim().toLowerCase();
  const extras = deal.extras ?? [];
  const named = new Map(extras.map((x) => [key(x.name), 0]));
  let rest = 0;
  for (const inv of invoices) {
    if (inv.cancelled) continue;
    const amounts = inv.lines.map((l) => Math.round(l.qty * l.ratePaise));
    const subtotal = amounts.reduce((a, n) => a + n, 0);
    const kept = subtotal ? 1 - (inv.credits ?? []).reduce((a, c) => a + c.taxablePaise, 0) / subtotal : 0;
    inv.lines.forEach((l, i) => {
      const amount = Math.round(amounts[i]! * kept);
      if (named.has(key(l.desc))) named.set(key(l.desc), named.get(key(l.desc))! + amount);
      else rest += amount;
    });
  }
  const left = extras.map((x) => {
    const used = Math.min(named.get(key(x.name))!, x.amountPaise);
    named.set(key(x.name), named.get(key(x.name))! - used);
    return { desc: x.name, amountPaise: x.amountPaise - used };
  });
  if (monthly) return left.filter((l) => l.amountPaise > 0);
  for (const over of named.values()) rest += over;
  const booked = Math.max(0, deal.valuePaise - extras.reduce((a, x) => a + x.amountPaise, 0));
  return [{ desc: rest > 0 ? `${deal.title} · balance` : deal.title, amountPaise: booked }, ...left].flatMap((l) => {
    const used = Math.min(rest, l.amountPaise);
    rest -= used;
    return l.amountPaise > used ? [{ ...l, amountPaise: l.amountPaise - used }] : [];
  });
}

/**
 * Splits a taxable amount across a payment plan, with dates from the event or the booking (never before the
 * booking). Rounding goes to the last stage so the parts always add up to the whole.
 */
export function scheduleFrom(plan: PlanStep[], amountPaise: number, { confirmedAt, eventDate }: { confirmedAt: string; eventDate?: string }): ScheduleItem[] {
  const confirmed = istDay(confirmedAt);
  let left = amountPaise;
  return plan.map((s, i) => {
    const amount = i === plan.length - 1 ? left : Math.round((amountPaise * s.percent) / 100);
    left -= amount;
    const day = addDays(s.from === "event" && eventDate ? eventDate : confirmed, s.days);
    return { id: `m${i + 1}`, label: s.label, amountPaise: amount, dueDate: day < confirmed ? confirmed : day };
  });
}

type Sale = Omit<InvoiceMath, "payments"> & { business?: Business; sent?: boolean; cancelled?: boolean; issuedAt: string; dealId?: string };
type Cost = { business?: Business; date: string; amountPaise: number; projectId?: string };
export type PnlRow = { month: string; business: Business | "none"; revenuePaise: number; expensesPaise: number; profitPaise: number };

/**
 * Profit and loss by month (IST, "2026-10") and business, before GST: sent invoices' taxable value less credit
 * notes, minus expenses. Accrual basis: revenue counts when invoiced, not when paid.
 */
export function profitAndLoss({ invoices, creditNotes, expenses }: { invoices: Sale[]; creditNotes: Sale[]; expenses: Cost[] }): PnlRow[] {
  const rows = new Map<string, PnlRow>();
  const row = (at: string, business?: Business) => {
    const month = istDay(at).slice(0, 7);
    const key = `${month}|${business ?? "none"}`;
    if (!rows.has(key)) rows.set(key, { month, business: business ?? "none", revenuePaise: 0, expensesPaise: 0, profitPaise: 0 });
    return rows.get(key)!;
  };
  const taxable = (s: Sale) => invoiceTotals({ ...s, payments: [] }).subtotal;
  for (const i of invoices) if (i.sent && !i.cancelled) row(i.issuedAt, i.business).revenuePaise += taxable(i);
  for (const c of creditNotes) row(c.issuedAt, c.business).revenuePaise -= taxable(c);
  for (const e of expenses) row(`${e.date}T12:00:00+05:30`, e.business).expensesPaise += e.amountPaise;
  return [...rows.values()].map((r) => ({ ...r, profitPaise: r.revenuePaise - r.expensesPaise })).sort((a, b) => b.month.localeCompare(a.month) || a.business.localeCompare(b.business));
}
