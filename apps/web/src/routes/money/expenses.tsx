import { PEOPLE_COST_CATEGORIES, parseRupees, BUSINESS_SHORT, formatCompact, BUSINESSES, EXPENSE_CATEGORIES, fmtDate, formatFull, istDay, type Business, type ExpenseCategory } from "@pinnacle/shared";
import { Button, cn, confirmDialog, Input, MoneyText, Select, Table, TBody, TD, TH, THead, TR, toast } from "@pinnacle/ui";
import { motion } from "motion/react";
import { Big, Label, Tile, tile } from "../../components/bento";
import { AlertTriangle, Download, ExternalLink, Receipt, Trash2 } from "lucide-react";
import { useState } from "react";
import { Navigate } from "react-router";
import { EmptyState } from "../../components/empty-state";
import { PageHeader } from "../../components/page-header";
import { addExpense, expenseClient, removeExpense, updateExpense } from "../../data/finance";
import type { Expense, Project } from "../../data/types";
import { useFreelancers } from "../../data/people";
import { defaultBusiness, useAccess, useCrm } from "../../data/store";
import { downloadCsv } from "../../lib/download";

const toPaise = (v: string) => parseRupees(v) ?? 0; // exact rupees ("58,950"); "2.5L", "75k" also work
const monthLabel = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });

/** Money going out: what, when, for which business and project, with the GST paid kept apart. Owners and Finance. */
export function ExpensesRoute() {
  const s = useCrm();
  const canSee = useAccess("finance") === "edit";
  const months = [...new Set(s.expenses.map((e) => e.date.slice(0, 7)))].sort().reverse();
  const [month, setMonth] = useState(() => istDay(new Date()).slice(0, 7));
  const [category, setCategory] = useState<"all" | ExpenseCategory>("all");
  const [onlyProblems, setOnlyProblems] = useState(false);
  if (!canSee) return <Navigate to="/" replace />;

  // Entries filed under one client but another client's service, or under a service since deleted (any month).
  const problems = s.expenses.filter((e) => expenseClient(e, useCrm.getState().projects).problem);
  const inMonth = s.expenses.filter((e) => month === "all" || e.date.startsWith(month));
  const shown = (onlyProblems && problems.length ? problems : inMonth.filter((e) => category === "all" || e.category === category)).sort((a, b) => b.date.localeCompare(a.date));
  const total = inMonth.reduce((a, e) => a + e.amountPaise, 0);
  const gst = inMonth.reduce((a, e) => a + e.gstPaise, 0);
  const withReceipt = inMonth.filter((e) => e.receiptUrl).length;
  const project = (id?: string) => s.projects.find((p) => p.id === id)?.name ?? "";
  const client = (e: Expense) => s.companies.find((c) => c.id === expenseClient(e, s.projects).companyId)?.name ?? "";
  const byCategory = [...new Set(inMonth.map((e) => e.category))]
    .map((c) => ({ c, paise: inMonth.filter((e) => e.category === c).reduce((a, e) => a + e.amountPaise, 0) }))
    .sort((a, b) => b.paise - a.paise);
  const catMax = Math.max(1, ...byCategory.map((x) => x.paise));
  const period = month === "all" ? "All time" : monthLabel(month);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Expenses"
        actions={
          <>
            <Select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-[180px]">
              {!months.includes(istDay(new Date()).slice(0, 7)) && <option value={istDay(new Date()).slice(0, 7)}>{monthLabel(istDay(new Date()).slice(0, 7))}</option>}
              {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
              <option value="all">All time</option>
            </Select>
            <Button
              disabled={!shown.length}
              onClick={() =>
                downloadCsv(`expenses-${month}`, [
                  ["Date", "Business", "Category", "Description", "Vendor", "Client", "Project", "Amount before GST (₹)", "GST (₹)", "Receipt"],
                  ...shown.map((e) => [e.date, e.business ? BUSINESS_SHORT[e.business] : "", e.category, e.description, e.vendor ?? "", client(e), project(e.projectId), e.amountPaise / 100, e.gstPaise / 100, e.receiptUrl ?? ""]),
                ])
              }
            >
              <Download strokeWidth={1.5} /> Excel (CSV)
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Tile i={0} className="border-transparent bg-signal text-white">
          <Label light>Spent · {period}</Label>
          <Big paise={total} />
          <p className="m-0 mt-3 fs-12.5 text-white/85">before GST · {inMonth.length} {inMonth.length === 1 ? "expense" : "expenses"}</p>
        </Tile>
        <Tile i={1}>
          <Label>GST paid</Label>
          <Big paise={gst} className="fs-30" />
          <p className="t-meta m-0 mt-2 text-ink-3">input credit to claim · ask your CA</p>
        </Tile>
        <Tile i={2} className="sm:col-span-2">
          <Label>Where it went</Label>
          {!byCategory.length ? <p className="t-meta mt-3 text-ink-3">Nothing recorded for {period.toLowerCase()} yet.</p> : (
            <ul className="m-0 mt-3 flex list-none flex-col gap-1.5 p-0">
              {byCategory.slice(0, 6).map(({ c, paise }, k) => (
                <li key={c}>
                  <button type="button" onClick={() => setCategory(category === c ? "all" : c)} className={cn("grid w-full grid-cols-[minmax(0,11em)_1fr_auto] items-center gap-3 rounded-control px-1 py-0.5 text-left fs-12.5 hover:bg-hover", category === c && "bg-hover")} aria-pressed={category === c}>
                    <span className="truncate text-ink-2">{c}</span>
                    <span className="h-2 overflow-hidden rounded-full bg-sunken">
                      <motion.span className="block h-full rounded-full bg-signal" style={{ opacity: 1 - k * 0.1 }} initial={{ width: 0 }} animate={{ width: `${(paise / catMax) * 100}%` }} transition={{ duration: 0.7, delay: 0.2 + k * 0.05 }} />
                    </span>
                    <span className="font-mono tnum">{formatCompact(paise)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {withReceipt < inMonth.length && <p className="m-0 mt-2 fs-11 text-warn">{inMonth.length - withReceipt} without a receipt link</p>}
        </Tile>
      </div>

      <section className={tile}>
        <h2 className="t-eyebrow m-0 mb-3 text-ink-3">Add an expense</h2>
        <AddExpense />
      </section>

      {problems.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-card bg-warn-wash px-4 py-3 text-warn">
          <AlertTriangle size={16} strokeWidth={1.75} />
          <span className="t-dense min-w-0 flex-1">
            <b>{problems.length} {problems.length === 1 ? "expense needs" : "expenses need"} checking</b> — filed under one client but another client's service, or under a service that was deleted. Pick the right service in the Client · service column.
          </span>
          <Button size="sm" onClick={() => setOnlyProblems(!onlyProblems)}>{onlyProblems ? "Show all" : "Show only these"}</Button>
        </div>
      )}

      <section className={tile}>
        <div className="mb-2 flex flex-wrap items-center gap-3">
          <h2 className="t-eyebrow m-0 text-ink-3">{onlyProblems && problems.length ? "To check" : period} · {shown.length} {shown.length === 1 ? "expense" : "expenses"}</h2>
          <Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value as "all" | ExpenseCategory)} className="ml-auto w-[220px]">
            <option value="all">Every category</option>
            {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
        </div>
        {!shown.length ? (
          <EmptyState icon={Receipt} title={category === "all" ? "No expenses this month" : `No ${category.toLowerCase()} this month`} body="Add freelancer payments, travel, rentals, album printing, ad spend and the rest — profit and loss is worked out from them." />
        ) : (
          <Table>
            <THead>
              <TR interactive={false}>
                <TH>Date</TH>
                <TH>Category</TH>
                <TH>What</TH>
                <TH>Client · service</TH>
                <TH align="right">Amount</TH>
                <TH align="right">GST</TH>
                <TH> </TH>
              </TR>
            </THead>
            <TBody>
              {shown.map((e) => (
                <TR key={e.id} interactive={false}>
                  <TD className="font-mono fs-12 whitespace-nowrap">{fmtDate(e.date)}</TD>
                  <TD><span className="inline-flex items-center gap-1.5"><span className={cn("size-2 rounded-full", e.business === "marketing" ? "bg-ok" : e.business ? "bg-signal" : "bg-ink-3")} />{e.category}</span></TD>
                  <TD>
                    {e.description}
                    {e.vendor && <span className="fs-11.5 text-ink-3"> · {e.vendor}</span>}
                    {e.receiptUrl && <a href={e.receiptUrl} target="_blank" rel="noreferrer" aria-label="Receipt" className="ml-1 inline-flex text-ink-3 hover:text-ink"><ExternalLink size={12} strokeWidth={1.5} /></a>}
                  </TD>
                  <TD className="text-ink-2"><ServicePicker e={e} /></TD>
                  <TD align="right" numeric><MoneyText paise={e.amountPaise} /></TD>
                  <TD align="right" numeric className="text-ink-3">{e.gstPaise ? formatFull(e.gstPaise) : "—"}</TD>
                  <TD align="right"><Button size="icon-sm" variant="ghost" aria-label={`Delete ${e.description}`} onClick={async () => {
                    const sure = await confirmDialog({
                      title: "Delete this expense?",
                      body: `${e.description} · ${formatFull(e.amountPaise)} on ${fmtDate(e.date)}. It comes off Profit & loss and the reports. This can't be undone.`,
                      confirm: "Delete expense",
                    });
                    if (sure) removeExpense(e.id);
                  }}><Trash2 strokeWidth={1.5} /></Button></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
        <p className="t-meta m-0 mt-2 flex items-center gap-3 text-ink-3"><span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-signal" /> Photography</span><span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-ok" /> Marketing</span><span className="inline-flex items-center gap-1"><span className="size-2 rounded-full bg-ink-3" /> Studio overheads</span></p>
      </section>
    </div>
  );
}

/** `project`: opened on a project, so the expense is for it and the client and project aren't asked. */
export function AddExpense({ project }: { project?: Project }) {
  const projects = useCrm((s) => s.projects);
  const companies = useCrm((s) => s.companies);
  const deals = useCrm((s) => s.deals);
  const freelancers = useFreelancers().filter((f) => !f.employee); // employees are paid from Team → Salaries
  const blank = () => ({ date: istDay(new Date()), category: "Freelancers & crew" as ExpenseCategory, description: "", vendor: "", amount: "", gst: "", business: (project?.business ?? defaultBusiness()) as Business, projectId: project?.id ?? "", companyId: project?.companyId ?? "", freelancerId: "", receiptUrl: "" });
  const [f, setF] = useState(blank);
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const clientName = (id: string) => companies.find((c) => c.id === id)?.name ?? "";
  // Every service (project) of the chosen client, named with their client: project names repeat ("Wedding",
  // "Rebrand"), so a bare name sent payments to the wrong client. A chosen freelancer's own projects come first,
  // but the others stay — hiding them left the list empty for a client they weren't crewed on yet.
  const onCrew = (p: (typeof projects)[number]) => !!f.freelancerId && p.crew.some((c) => c.freelancerId === f.freelancerId);
  const projectOptions = projects
    .filter((p) => p.business === f.business && (!f.companyId || p.companyId === f.companyId))
    .sort((a, b) => Number(onCrew(b)) - Number(onCrew(a)) || clientName(a.companyId).localeCompare(clientName(b.companyId)) || a.name.localeCompare(b.name));
  const service = (p: (typeof projects)[number]) => {
    const d = deals.find((x) => x.id === p.dealId);
    return d && (d.service || d.title) !== p.name ? ` · ${d.service || d.title}` : "";
  };
  // Only confirmed clients (a booking confirmed or a project running), split by business, A–Z.
  const confirmedIn = (b: Business) => {
    const ids = new Set([...projects.filter((p) => p.business === b).map((p) => p.companyId), ...deals.filter((d) => d.stage === "won" && (d.business ?? "photography") === b).map((d) => d.companyId)]);
    return companies.filter((c) => ids.has(c.id)).sort((x, y) => x.name.localeCompare(y.name));
  };
  const people = PEOPLE_COST_CATEGORIES.includes(f.category);
  return (
    <form
      className={cn("grid grid-cols-2 gap-2", !project && "md:grid-cols-6")}
      onSubmit={(e) => {
        e.preventDefault();
        const amountPaise = toPaise(f.amount);
        if (!f.description.trim() || !amountPaise) return toast("Add what it was for and the amount");
        if (f.receiptUrl.trim() && !/^https?:\/\/\S+$/.test(f.receiptUrl.trim())) return toast("The receipt link needs a full web address, starting https://");
        addExpense({
          date: f.date,
          category: f.category,
          description: f.description.trim(),
          vendor: f.vendor.trim() || undefined,
          amountPaise,
          gstPaise: toPaise(f.gst),
          business: f.business,
          projectId: f.projectId || undefined,
          // An expense on a project always counts against that project's client.
          companyId: projects.find((p) => p.id === f.projectId)?.companyId || f.companyId || undefined,
          ...(people && f.freelancerId && { freelancerId: f.freelancerId }),
          receiptUrl: f.receiptUrl.trim() || undefined,
        });
        setF({ ...blank(), date: f.date, business: f.business });
        toast("Expense added");
      }}
    >
      <Input type="date" aria-label="Date" value={f.date} onChange={(e) => set({ date: e.target.value })} />
      <Select aria-label="Category" className={cn(!project && "md:col-span-2")} value={f.category} onChange={(e) => set({ category: e.target.value as ExpenseCategory })}>
        {EXPENSE_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
      </Select>
      <Input aria-label="What for" placeholder="What for" value={f.description} onChange={(e) => set({ description: e.target.value })} className={cn("col-span-2", !project && "md:col-span-3")} />
      {people && freelancers.length > 0 ? (
        <Select aria-label="Freelancer" value={f.freelancerId} onChange={(e) => { const fr = freelancers.find((x) => x.id === e.target.value); set({ freelancerId: e.target.value, vendor: fr?.name ?? f.vendor, projectId: project?.id ?? "" }); }} className={cn(project ? "col-span-2" : "md:col-span-2")}>
          <option value="">Paid to (not a freelancer)</option>
          {freelancers.map((x) => <option key={x.id} value={x.id}>{x.name}{x.skill ? ` · ${x.skill}` : ""}</option>)}
        </Select>
      ) : (
        <Input aria-label="Paid to" placeholder="Paid to (optional)" value={f.vendor} onChange={(e) => set({ vendor: e.target.value })} className={cn(project ? "col-span-2" : "md:col-span-2")} />
      )}
      <Input aria-label="Amount before GST in rupees" inputMode="decimal" placeholder="₹ amount" value={f.amount} onChange={(e) => set({ amount: e.target.value })} className="font-mono" />
      <Input aria-label="GST paid in rupees" inputMode="decimal" placeholder="₹ GST" value={f.gst} onChange={(e) => set({ gst: e.target.value })} className="font-mono" />
      {!project && <>
      <Select aria-label="Business" className="md:col-span-2" value={f.business} onChange={(e) => set({ business: e.target.value as Business, projectId: "" })}>
        {BUSINESSES.map((b) => <option key={b} value={b}>{BUSINESS_SHORT[b]}</option>)}
      </Select>
      {/* Value is "business|client": picking a client also sets which business the cost belongs to. */}
      <Select
        aria-label="Client"
        value={(f.companyId || projects.find((p) => p.id === f.projectId)?.companyId) ? `${f.business}|${f.companyId || projects.find((p) => p.id === f.projectId)?.companyId}` : ""}
        onChange={(e) => {
          const [business, companyId = ""] = e.target.value ? e.target.value.split("|") : [f.business, ""];
          set({ business: business as Business, companyId, projectId: projects.find((p) => p.id === f.projectId)?.companyId === companyId ? f.projectId : "" });
        }}
        className="col-span-2 md:col-span-3"
      >
        <option value="">No client</option>
        {[f.business, ...BUSINESSES.filter((b) => b !== f.business)].map((b) => (
          <optgroup key={b} label={`${BUSINESS_SHORT[b]} clients`}>
            {confirmedIn(b).map((c) => <option key={c.id} value={`${b}|${c.id}`}>{c.name}</option>)}
          </optgroup>
        ))}
      </Select>
      <Select aria-label="Project" value={f.projectId} onChange={(e) => set({ projectId: e.target.value, companyId: projects.find((p) => p.id === e.target.value)?.companyId ?? f.companyId })} className="col-span-2 md:col-span-3">
        <option value="">No project (overheads)</option>
        {projectOptions.map((p) => <option key={p.id} value={p.id}>{f.companyId ? "" : `${clientName(p.companyId)} · `}{p.name}{service(p)}{onCrew(p) ? " · on their crew" : ""}</option>)}
      </Select>
      </>}
      <Input aria-label="Receipt link" placeholder="Receipt link (Drive)" value={f.receiptUrl} onChange={(e) => set({ receiptUrl: e.target.value })} className={cn("col-span-2", !project && "md:col-span-5")} />
      <Button type="submit" variant="ink" className={cn(project && "col-span-2")}>Add expense</Button>
    </form>
  );
}

/**
 * Which client and service an expense counts for, changeable in place. Picking a service files it under that
 * service's client; "no specific service" keeps it with the client only. Studio overheads (no client) stay as they are.
 */
function ServicePicker({ e }: { e: Expense }) {
  const all = useCrm.getState();
  const companies = useCrm((s) => s.companies);
  const projects = all.projects;
  const deals = all.deals;
  const { companyId, problem } = expenseClient(e, projects);
  if (!e.projectId && !e.companyId) return <span className="text-ink-3">Studio overheads</span>;
  const service = (p: (typeof projects)[number]) => {
    const d = deals.find((x) => x.id === p.dealId);
    return d && (d.service || d.title) !== p.name ? `${p.name} · ${d.service || d.title}` : p.name;
  };
  const clientIds = [...new Set([...projects.map((p) => p.companyId), ...(companyId ? [companyId] : [])])];
  const clients = clientIds.map((id) => companies.find((c) => c.id === id)).filter((c) => !!c).sort((a, b) => a.name.localeCompare(b.name));
  const value = problem === "gone" ? "gone" : e.projectId ?? `client:${companyId}`;
  return (
    <span className="flex flex-col gap-0.5">
      <Select
        aria-label={`Client and service for ${e.description}`}
        value={value}
        onChange={async (ev) => {
          const v = ev.target.value;
          if (await updateExpense(e.id, v.startsWith("client:") ? { projectId: null, companyId: v.slice(7) } : { projectId: v })) toast("Expense moved");
        }}
        className={cn("h-8 min-w-[220px] fs-12", problem && "ring-1 ring-warn")}
      >
        {problem === "gone" && <option value="gone" disabled>Deleted service — choose another</option>}
        {clients.map((c) => (
          <optgroup key={c.id} label={c.name}>
            {projects.filter((p) => p.companyId === c.id).map((p) => <option key={p.id} value={p.id}>{c.name} · {service(p)}</option>)}
            <option value={`client:${c.id}`}>{c.name} · no specific service</option>
          </optgroup>
        ))}
      </Select>
      {problem === "mismatch" && <span className="fs-11 text-warn">Was filed under {companies.find((c) => c.id === e.companyId)?.name ?? "another client"} — check it</span>}
    </span>
  );
}
