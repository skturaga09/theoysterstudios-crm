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

/** The last day a period starting on `current` covers. */
export const periodEnd = (current: string, plan: "monthly" | "quarterly", start?: string) => day(addDays(parseISO(nextBillingDay(current, plan, start)), -1));
