/**
 * Quotations, payment schedules and expenses: screen-first updates saved to the API (rolled back on failure),
 * and the derived "what's due" list that drives payment reminders.
 */
import { addDays, DEFAULT_SAC, formatFull, invoiceTotals, istDay, retainerFrom, scheduleFrom, toDmy, type Business, type Extra, type ScheduleItem } from "@pinnacle/shared";
import { toast } from "@pinnacle/ui";
import { api, save, type Confirmed } from "../lib/api";
import { changesBetween, confirmChange } from "../lib/confirm-change";
import { IS_DEMO } from "../lib/demo";
import { ME_ID } from "./seed";
import { useCrm } from "./store";
import type { Company, Deal, Expense, Invoice, Quote } from "./types";

const set = useCrm.setState;
const get = useCrm.getState;
const temp = (p: string) => `${p}-${Math.random().toString(36).slice(2, 8)}`;

/** A new draft quotation for a deal (or a client), with the business's standard terms and payment plan. */
export async function createQuote({ deal, companyId, business }: { deal?: Deal; companyId: string; business: Business }): Promise<Quote> {
  const today = istDay(new Date());
  // Other-state GST (IGST) when the client's GSTIN is from a different state than the studio's.
  const theirs = get().companies.find((c) => c.id === companyId)?.gstin ?? "";
  const ours = get().workspace.gstin ?? "";
  const supply: Quote["supply"] = theirs.length >= 2 && ours.length >= 2 && theirs.slice(0, 2) !== ours.slice(0, 2) ? "inter" : "intra";
  const body = {
    supply,
    companyId,
    dealId: deal?.id,
    ownerId: deal?.ownerId ?? ME_ID,
    business,
    validUntil: addDays(today, 30),
    lines: [],
    terms: get().finance.terms[business],
    schedule: [],
  };
  const quote: Quote = IS_DEMO
    ? { ...body, id: temp("q"), number: `TOS/Q/26-27/${String(get().quotes.length + 1).padStart(3, "0")}`, status: "draft", createdAt: new Date().toISOString() }
    : await api<Quote>("/quotes", { method: "POST", body });
  set((s) => ({ quotes: [quote, ...s.quotes] }));
  return quote;
}

/** After a warning (`asked`: already shown). False if cancelled. */
export async function updateQuote(id: string, changes: Partial<Quote>, asked?: boolean) {
  const was = get().quotes.find((q) => q.id === id);
  if (!asked && !(await confirmChange(`Quotation ${was?.number ?? ""}`, changesBetween(was, changes)))) return false;
  const prev = get().quotes;
  set({ quotes: prev.map((q) => (q.id === id ? { ...q, ...changes } : q)) });
  save(api(`/quotes/${id}`, { method: "PATCH", body: changes, confirmed: "asked" }), () => set({ quotes: prev }));
  return true;
}

/** Removes a draft; the caller asks first. False if refused. */
export async function removeQuote(id: string) {
  try {
    if (!IS_DEMO) await api(`/quotes/${id}`, { method: "DELETE", confirmed: "asked" });
  } catch (e) {
    toast(`Couldn't delete it — ${(e as Error).message}`);
    return false;
  }
  set((s) => ({ quotes: s.quotes.filter((q) => q.id !== id) }));
  return true;
}

/** What accepting a quotation with monthly items does to the client's Subscription, in words. */
export function retainerNote(q: Quote): string | undefined {
  const retainer = q.business === "marketing" ? retainerFrom(q.lines, istDay(new Date())) : undefined;
  if (!retainer) return undefined;
  const has = get().companies.find((c) => c.id === q.companyId)?.subscription?.retainerPaise;
  return has
    ? `They already have a retainer of ${formatFull(has)}, so their Subscription stays as it is. Change it there if this replaces it or adds to it.`
    : `Their Subscription is set to ${formatFull(retainer.retainerPaise)} a month. The time before ${toDmy(retainer.renewalDate)} is billed from this quotation (quantity = months), so the next invoice is drafted that day.`;
}

/** Accepting confirms the booking: the API sets the deal's value, schedule and stage; this mirrors it. False if cancelled. */
export async function acceptQuote(q: Quote) {
  const booking = get().deals.find((d) => d.id === q.dealId);
  if (!(await confirmChange(`Quotation ${q.number}`, changesBetween(q, { status: "accepted" }), [booking && `This confirms ${booking.title}: its value and payment schedule are set from this quotation.`, booking && retainerNote(q)].filter(Boolean).join(" ")))) return false;
  void updateQuote(q.id, { status: "accepted" }, true);
  if (!q.dealId) return true;
  const subtotal = invoiceTotals({ ...q, payments: [] }).subtotal;
  const retainer = q.business === "marketing" ? retainerFrom(q.lines, istDay(new Date())) : undefined;
  if (IS_DEMO) {
    if (retainer) set((s) => ({ companies: s.companies.map((c) => (c.id === q.companyId && !c.subscription?.retainerPaise ? { ...c, subscription: { ...c.subscription, ...retainer } } : c)) }));
    set((s) => ({ deals: s.deals.map((d) => (d.id === q.dealId ? { ...d, valuePaise: subtotal + extrasTotal(d), schedule: d.schedule?.some((m) => m.invoiceId) ? d.schedule : q.schedule } : d)) }));
    const deal = get().deals.find((d) => d.id === q.dealId);
    if (deal && deal.stage !== "won") get().moveDeal(deal.id, "won");
    return true;
  }
  const deal = get().deals.find((d) => d.id === q.dealId);
  if (deal && deal.stage !== "won") get().moveDeal(deal.id, "won"); // shows the client and project straight away
  // Pick up the value, schedule and retainer the API wrote.
  if (retainer) setTimeout(() => void api<Company>(`/companies/${q.companyId}`).then((c) => set((s) => ({ companies: s.companies.map((x) => (x.id === c.id ? c : x)) })), () => {}), 1500);
  setTimeout(() => void api<Deal>(`/deals/${q.dealId}`).then((d) => set((s) => ({ deals: s.deals.map((x) => (x.id === d.id ? d : x)) })), () => {}), 1500);
  return true;
}

/** The plan's stages for a deal's value, dated from its event and confirmation. */
export const planFor = (deal: Pick<Deal, "business" | "valuePaise" | "wonAt" | "eventDate">, amountPaise = deal.valuePaise) =>
  scheduleFrom(get().finance.plans[deal.business ?? "photography"], amountPaise, { confirmedAt: deal.wonAt ?? new Date().toISOString(), eventDate: deal.eventDate });

export const extrasTotal = (d?: Pick<Deal, "extras">) => (d?.extras ?? []).reduce((a, x) => a + x.amountPaise, 0);

/** Services added after confirming; the deal's value moves with them (the API does the same). The caller asks first. */
export function setExtras(deal: Deal, extras: Extra[], confirmed: Confirmed) {
  const prev = get().deals;
  const valuePaise = Math.max(0, deal.valuePaise - extrasTotal(deal) + extrasTotal({ extras }));
  set({ deals: prev.map((d) => (d.id === deal.id ? { ...d, extras, valuePaise } : d)) });
  save(api(`/deals/${deal.id}/extras`, { method: "PUT", body: { extras }, confirmed }), () => set({ deals: prev }));
}

export async function setSchedule(dealId: string, schedule: ScheduleItem[], asked?: boolean) {
  const was = get().deals.find((d) => d.id === dealId);
  if (!asked && !(await confirmChange(was?.title ?? "this lead", [{ label: "Payment schedule" }]))) return false;
  const prev = get().deals;
  set({ deals: prev.map((d) => (d.id === dealId ? { ...d, schedule } : d)) });
  save(api(`/deals/${dealId}/schedule`, { method: "PUT", body: { schedule }, confirmed: "asked" }), () => set({ deals: prev }));
  return true;
}

/** Raises the invoice for one payment stage (the API numbers it and links it to the stage). */
export async function invoiceStage(dealId: string, itemId: string, kind: "tax" | "cash" = "tax") {
  if (IS_DEMO) return void toast("Invoices are numbered by the server — sign in to raise one");
  try {
    const { invoice, deal } = await api<{ invoice: Invoice; deal: Deal }>(`/deals/${dealId}/schedule/${itemId}/invoice`, { method: "POST", body: { kind } });
    set((s) => ({ invoices: [invoice, ...s.invoices], deals: s.deals.map((d) => (d.id === deal.id ? deal : d)) }));
    toast(`${kind === "cash" ? "Cash bill" : "Invoice"} ${invoice.number} raised as a draft — check it and mark it sent`);
    return invoice;
  } catch (e) {
    toast(`Couldn't raise the invoice — ${(e as Error).message}`);
  }
}

export type StageState = "planned" | "due" | "overdue" | "invoiced" | "part paid" | "paid";
/** Where a payment stage stands: not yet due, due within a week, overdue, or invoiced and how far paid. */
export function stageState(m: ScheduleItem, invoices: Invoice[], today = istDay(new Date())): StageState {
  const inv = m.invoiceId ? invoices.find((i) => i.id === m.invoiceId) : undefined;
  if (inv && !inv.cancelled) {
    const t = invoiceTotals(inv);
    if (t.due <= 100) return "paid";
    if (t.paid > 0) return "part paid";
    return inv.sent && istDay(inv.dueAt) < today ? "overdue" : "invoiced";
  }
  if (!m.dueDate) return "planned";
  if (m.dueDate < today) return "overdue";
  return m.dueDate <= addDays(today, 7) ? "due" : "planned";
}

export type DuePayment = { deal: Deal; item: ScheduleItem; state: StageState; amountPaise: number };
/** Payment stages to chase: overdue, or due within a week, not yet paid. Oldest first. */
export function paymentsDue(deals: Deal[], invoices: Invoice[]): DuePayment[] {
  return deals
    .flatMap((deal) =>
      (deal.schedule ?? []).map((item) => {
        const inv = item.invoiceId ? invoices.find((i) => i.id === item.invoiceId && !i.cancelled) : undefined;
        // What the client owes for it: the invoice balance once invoiced, else the stage plus GST.
        const amountPaise = inv ? invoiceTotals(inv).due : invoiceTotals({ supply: "intra", lines: [{ qty: 1, ratePaise: item.amountPaise }], payments: [] }).total;
        return { deal, item, state: stageState(item, invoices), amountPaise };
      }),
    )
    // A lost lead's plan is dead; only what was already invoiced is still owed.
    .filter((x) => x.deal.stage !== "lost" || !!x.item.invoiceId)
    .filter((x) => x.state === "due" || x.state === "overdue" || ((x.state === "invoiced" || x.state === "part paid") && !!x.item.dueDate && x.item.dueDate <= addDays(istDay(new Date()), 7)))
    .sort((a, b) => (a.item.dueDate ?? "").localeCompare(b.item.dueDate ?? ""))
    // One invoice can bill several stages: its balance is owed once.
    .filter((x, i, all) => !x.item.invoiceId || all.findIndex((y) => y.item.invoiceId === x.item.invoiceId) === i);
}

/** A WhatsApp chat with the client, the reminder already typed (they still press send). */
export function whatsappReminder(phone: string | undefined, text: string) {
  const digits = (phone ?? "").replace(/\D/g, "");
  const to = digits.length === 10 ? `91${digits}` : digits; // Indian numbers saved without the country code
  return `https://wa.me/${to}?text=${encodeURIComponent(text)}`;
}

export const sacFor = (b?: Business) => DEFAULT_SAC[b ?? "photography"];

export function addExpense(e: Omit<Expense, "id" | "createdAt">) {
  const local: Expense = { ...e, id: temp("e"), createdAt: new Date().toISOString() };
  set((s) => ({ expenses: [local, ...s.expenses] }));
  if (IS_DEMO) return;
  api<Expense>("/expenses", { method: "POST", body: e }).then(
    (saved) => set((s) => ({ expenses: s.expenses.map((x) => (x.id === local.id ? saved : x)) })),
    (err: Error) => {
      set((s) => ({ expenses: s.expenses.filter((x) => x.id !== local.id) }));
      toast(`Couldn't save the expense — ${err.message}`);
    },
  );
}

export function removeExpense(id: string) {
  const prev = get().expenses;
  set({ expenses: prev.filter((x) => x.id !== id) });
  save(api(`/expenses/${id}`, { method: "DELETE", confirmed: "asked" }), () => set({ expenses: prev }));
}

/** Moves an expense to a service (project) — its client and business follow the project — or off one (null: client only). */
export async function updateExpense(id: string, patch: { projectId?: string | null; companyId?: string }) {
  const was = get().expenses.find((x) => x.id === id);
  if (!(await confirmChange(was?.description ?? "this expense", changesBetween(was, patch)))) return false;
  const prev = get().expenses;
  const p = patch.projectId ? get().projects.find((x) => x.id === patch.projectId) : undefined;
  const local = (e: Expense): Expense => {
    const next = { ...e, ...patch, ...(p && { companyId: p.companyId, business: p.business }) } as Expense & { projectId?: string | null };
    if (next.projectId === null) delete next.projectId;
    return next as Expense;
  };
  set({ expenses: prev.map((x) => (x.id === id ? local(x) : x)) });
  if (IS_DEMO) return true;
  api<Expense>(`/expenses/${id}`, { method: "PATCH", body: patch, confirmed: "asked" }).then(
    (saved) => set((s) => ({ expenses: s.expenses.map((x) => (x.id === id ? saved : x)) })),
    (err: Error) => {
      set({ expenses: prev });
      toast(`Couldn't move the expense — ${err.message}`);
    },
  );
  return true;
}

/**
 * Which client an expense counts for: its service's client when it has one (older entries could name a different
 * client), else the client it was filed under. `problem` flags entries whose client and service disagree, or whose
 * service was deleted, so they can be put right.
 */
export function expenseClient(e: Expense, projects = get().projects): { companyId?: string; problem?: "mismatch" | "gone" } {
  if (!e.projectId) return { companyId: e.companyId };
  const p = projects.find((x) => x.id === e.projectId);
  if (!p) return { companyId: e.companyId, problem: "gone" };
  return { companyId: p.companyId, ...(e.companyId && e.companyId !== p.companyId && { problem: "mismatch" as const }) };
}
