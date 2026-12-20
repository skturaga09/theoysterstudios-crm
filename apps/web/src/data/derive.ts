import { invoiceTotals, type Pipelines } from "@pinnacle/shared";
import { probabilityOf } from "./pipeline";
import type { Company, Deal, Invoice, InvoiceStatus, Task } from "./types";


export const isOpen = (d: Deal) => d.stage !== "won" && d.stage !== "lost";
export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

const startOfMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d;
};
const endOfMonth = () => {
  const d = startOfMonth();
  d.setMonth(d.getMonth() + 1);
  return d;
};
const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

export function pipelineMetrics(deals: Deal[], pipelines: Pipelines) {
  const open = deals.filter(isOpen);
  const som = startOfMonth();
  const wonThisMonth = deals.filter((d) => d.stage === "won" && d.wonAt && new Date(d.wonAt) >= som);
  return {
    openCount: open.length,
    openPaise: sum(open.map((d) => d.valuePaise)),
    weightedPaise: Math.round(sum(open.map((d) => d.valuePaise * probabilityOf(pipelines, d)))),
    wonPaise: sum(wonThisMonth.map((d) => d.valuePaise)),
    wonCount: wonThisMonth.length,
  };
}

export function closingThisMonth(deals: Deal[]) {
  const eom = endOfMonth();
  return deals
    .filter((d) => isOpen(d) && new Date(d.closeAt) < eom)
    .sort((a, b) => +new Date(a.closeAt) - +new Date(b.closeAt));
}

export type TaskGroup = "overdue" | "today" | "upcoming" | "done";
export function taskGroup(t: Task): TaskGroup {
  if (t.done) return "done";
  const sod = startOfToday();
  const eod = new Date(sod);
  eod.setDate(eod.getDate() + 1);
  const due = new Date(t.dueAt);
  if (due < sod) return "overdue";
  if (due < eod) return "today";
  return "upcoming";
}

/* ---------- invoices ---------- */
export { invoiceTotals };
export function invoiceStatus(inv: Invoice): InvoiceStatus {
  if (inv.cancelled) return "cancelled";
  const t = invoiceTotals(inv);
  if (!inv.sent) return "draft";
  if (t.due <= 100) return t.credited > 0 && t.paid === 0 ? "credited" : "paid";
  if (new Date(inv.dueAt) < startOfToday()) return "overdue";
  if (t.paid > 0) return "partial";
  return "sent";
}
export const daysOverdue = (inv: Invoice) =>
  Math.max(0, Math.floor((+startOfToday() - +new Date(inv.dueAt)) / 86_400_000));
export function agingBucket(inv: Invoice): "0–30" | "31–60" | "61–90" | "90+" {
  const d = daysOverdue(inv);
  if (d <= 30) return "0–30";
  if (d <= 60) return "31–60";
  if (d <= 90) return "61–90";
  return "90+";
}

/* ---------- text ---------- */
const WORDS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten"];
export const countWord = (n: number) => WORDS[n] ?? String(n);
export const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

/** A marketing client: tagged Marketing, or given any marketing-workspace detail. Everyone else is a photography client. */
export const isMarketingClient = (c: Company) => c.business === "marketing" || !!c.accountStatus || !!c.category || !!c.subscription;
/**
 * Where a marketing client's payments stand, from their Marketing invoices: the latest sent one decides
 * (paid, due, overdue), and drafts waiting to be sent are counted.
 */
export function retainerStatus(companyId: string, invoices: Invoice[]) {
  const mine = invoices.filter((i) => i.companyId === companyId && i.business === "marketing" && !i.cancelled).sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
  const last = mine.find((i) => i.sent);
  const drafts = mine.filter((i) => !i.sent);
  const st = last && invoiceStatus(last);
  const [label, tone] =
    !last ? (["Not billed yet", "mute"] as const)
    : st === "paid" || st === "credited" ? (["Paid", "ok"] as const)
    : st === "overdue" ? (["Overdue", "risk"] as const)
    : (["Payment due", "warn"] as const);
  return { label, tone, last, drafts };
}

/** A marketing lead turned into a deal from Inbox isn't a client yet: it stays in the Pipeline until won (or set up by hand). */
export const isMarketingLead = (c: Company, deals: Deal[]) => !c.clientSince && !c.accountStatus && !c.category && !c.subscription && deals.some((d) => d.companyId === c.id);
/** Who the Marketing clients board lists. */
export const onMarketingBoard = (c: Company, deals: Deal[]) => isMarketingClient(c) && !isMarketingLead(c, deals);
