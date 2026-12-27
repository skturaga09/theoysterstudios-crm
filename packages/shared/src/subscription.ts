import { addDays, addMonths, format, parseISO } from "date-fns";

/** Marketing retainers: which days they're billed on. Days are "yyyy-mm-dd". */
const day = (d: Date) => format(d, "yyyy-MM-dd");

/**
 * The billing day after `current`, counted from the subscription's start so short months don't drift it
 * (started 31 Jan → 28 Feb → 31 Mar, not 28 Mar).
 */
export function nextBillingDay(current: string, plan: "monthly" | "quarterly", start?: string): string {
  const step = plan === "quarterly" ? 3 : 1;
  const from = parseISO(start && start <= current ? start : current);
  for (let k = step; ; k += step) {
    const d = day(addMonths(from, k));
    if (d > current) return d;
  }
}

/**
 * The subscription an accepted quotation starts: its monthly items' prices as the retainer. The quotation itself
 * bills the first month (or as many as the quantity says), so the next invoice comes after those, never twice.
 */
export function retainerFrom(lines: { desc: string; qty: number; ratePaise: number; monthly?: boolean }[], startDate: string) {
  const monthly = lines.filter((l) => l.monthly && l.ratePaise > 0);
  if (!monthly.length) return undefined;
  const months = Math.max(...monthly.map((l) => Math.ceil(l.qty)));
  return {
    plan: "monthly" as const,
    services: monthly.slice(0, 20).map((l) => l.desc.split(" — ")[0]!.replace(" (per month)", "").trim().slice(0, 80)),
    startDate,
    renewalDate: day(addMonths(parseISO(startDate), months)),
    retainerPaise: monthly.reduce((a, l) => a + l.ratePaise, 0),
    paymentStatus: "pending" as const,
    autoInvoice: true,
  };
}

/** The last day a period starting on `current` covers. */
export const periodEnd = (current: string, plan: "monthly" | "quarterly", start?: string) => day(addDays(parseISO(nextBillingDay(current, plan, start)), -1));
