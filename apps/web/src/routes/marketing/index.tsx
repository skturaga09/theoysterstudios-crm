import {
  ACCOUNT_STATUS_LABEL,
  ACCOUNT_STATUSES,
  CLIENT_CATEGORIES,
  CONTENT_STATUS_LABEL,
  fmtDate,
  formatCompact,
  formatFull,
  invoiceTotals,
  istDay,
  parseRupees,
  TASK_STATUS_LABEL,
  addDays,
  profitAndLoss,
  nextBillingDay,
  type AccountStatus,
} from "@pinnacle/shared";
import { Avatar, Button, Checkbox, cn, Input, Pill, Segmented, Select, Textarea, toast, type PillTone } from "@pinnacle/ui";
import { ArrowLeft, ChevronRight, ExternalLink, FolderOpen, Link2, Mail, Megaphone, Phone, Plus, Search } from "lucide-react";
import { motion } from "motion/react";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { AmountInput } from "../../components/amount-input";
import { tile } from "../../components/bento";
import { ClientPhoto } from "../../components/client-photo";
import { EmptyState } from "../../components/empty-state";
import { PageHeader } from "../../components/page-header";
import { useContentItems, type ContentItem } from "../../data/content";
import { expenseClient } from "../../data/finance";
import { invoiceStatus, isMarketingClient, isMarketingLead, retainerStatus } from "../../data/derive";
import { ME_ID } from "../../data/seed";
import { assignable, useAccess, useCanEdit, useCrm, useWorksOnContent } from "../../data/store";
import { ServiceCosts } from "../records/client";
import type { Company, Contact } from "../../data/types";
import { api } from "../../lib/api";
import { IS_DEMO } from "../../lib/demo";
import { useUi } from "../../lib/ui-store";
import { ClientExtras } from "../../components/deal/deal-extras";
import { UnstartedServices } from "../../components/deal/deal-project";
import { ProjectList } from "../projects/index";
import { ContentCalendar, STATUS_STYLE } from "./content";
import { EditTask } from "../../components/edit-task";
import { TaskLinks } from "../../components/task-links";
import { ScheduleMeet } from "../../components/schedule-meet";
import { ClientName } from "../../components/client-name";
import { changesBetween, confirmChange } from "../../lib/confirm-change";

const STATUS_TONE: Record<AccountStatus, PillTone> = { active: "ok", onboarding: "warn", on_hold: "risk" };
const IN_PRODUCTION = new Set(["planning", "shooting", "editing", "correction"]);
const TO_PUBLISH = new Set(["approval", "ready"]);

const isMarketing = isMarketingClient;
const statusOf = (c: Company): AccountStatus => c.accountStatus ?? (c.clientSince ? "active" : "onboarding");

/** Saves workspace fields on a client after a warning (`asked`: already shown), showing them straight away. False if cancelled or refused. */
export async function saveCompany(c: Company, patch: Partial<Company>, asked?: boolean) {
  if (!asked && !(await confirmChange(c.name, changesBetween({ ...c, accountStatus: statusOf(c) }, patch)))) return false;
  const prev = useCrm.getState().companies;
  useCrm.setState({ companies: prev.map((x) => (x.id === c.id ? { ...x, ...patch } : x)) });
  if (IS_DEMO) return true;
  try {
    const body = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined ? null : v]));
    const saved = await api<Company>(`/companies/${c.id}`, { method: "PATCH", body, confirmed: "asked" });
    useCrm.setState((s) => ({ companies: s.companies.map((x) => (x.id === saved.id ? saved : x)) }));
    return true;
  } catch (e) {
    useCrm.setState({ companies: prev });
    toast(`Couldn't save — ${(e as Error).message}`);
    return false;
  }
}

/** Owners, the client's sales owner, and account managers (projects: edit) run a client's workspace. */
function useCanRun(c?: Company) {
  const sales = useCanEdit(c?.ownerId);
  return useAccess("projects") === "edit" || sales;
}

/** Each client's pending work: content in production, posts waiting to go out, open and late tasks. */
function useWork() {
  const content = useContentItems();
  const tasks = useCrm((s) => s.tasks);
  const projects = useCrm((s) => s.projects);
  const today = istDay(new Date().toISOString());
  return (id: string) => {
    const mine = content.filter((c) => c.companyId === id);
    const t = tasks.filter((x) => !x.done && (x.companyId === id || projects.some((p) => p.id === x.projectId && p.companyId === id)));
    return {
      content: mine,
      production: mine.filter((c) => IN_PRODUCTION.has(c.status)),
      toPublish: mine.filter((c) => TO_PUBLISH.has(c.status)),
      tasks: t,
      late: t.filter((x) => istDay(x.dueAt) < today).length,
    };
  };
}

/* ---------- The clients board ---------- */

export function MarketingClientsRoute() {
  const companies = useCrm((s) => s.companies);
  const contacts = useCrm((s) => s.contacts);
  const deals = useCrm((s) => s.deals);
  const navigate = useNavigate();
  const work = useWork();
  const sales = useAccess("sales");
  const canMove = useAccess("projects") === "edit" || sales === "edit" || sales === "own";
  const inPipeline = (c: Company) => isMarketingLead(c, deals);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("all");
  const [over, setOver] = useState<AccountStatus>();
  const q = query.trim().toLowerCase();
  const leads = companies.filter((c) => isMarketing(c) && inPipeline(c)).length;
  const clients = companies.filter((c) => isMarketing(c) && !inPipeline(c)).filter((c) => (category === "all" || c.category === category) && (!q || c.name.toLowerCase().includes(q)));
  const person = (id: string) => contacts.find((x) => x.companyId === id)?.name;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Marketing clients"
        sub={`Every retainer client, with their content, ${sales === "none" ? "" : "subscription "}and pending work.${canMove ? " Drag a card to change where the account stands." : ""}${leads ? ` ${leads} Marketing ${leads === 1 ? "lead is" : "leads are"} still in the Pipeline and appear here once won.` : ""}`}
        stats={ACCOUNT_STATUSES.map((st) => ({ label: ACCOUNT_STATUS_LABEL[st], value: clients.filter((c) => statusOf(c) === st).length, tone: st === "active" ? ("ok" as const) : st === "on_hold" ? ("risk" as const) : ("signal" as const) }))}
        actions={sales !== "none" && <Button variant="ink" onClick={() => useUi.getState().openComposer("company", { business: "marketing" })}><Plus strokeWidth={1.5} /> Add client</Button>}
      />
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative w-full max-w-[280px]">
          <Search size={14} strokeWidth={1.5} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <Input aria-label="Search clients" placeholder="Search clients" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8" />
        </label>
        <Select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)} className="w-[230px]">
          <option value="all">All categories</option>
          {CLIENT_CATEGORIES.map((c) => <option key={c}>{c}</option>)}
        </Select>
      </div>
      {!companies.some(isMarketing) ? (
        <EmptyState icon={Megaphone} title="No marketing clients yet" body="Add a client, or confirm a Marketing lead: they appear here with their own workspace." />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {ACCOUNT_STATUSES.map((st) => {
            const list = clients.filter((c) => statusOf(c) === st);
            return (
              <section
                key={st}
                aria-label={`${ACCOUNT_STATUS_LABEL[st]}: ${list.length}`}
                onDragOver={(e) => { e.preventDefault(); setOver(st); }}
                onDragLeave={() => setOver(undefined)}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(undefined);
                  const c = companies.find((x) => x.id === e.dataTransfer.getData("text/plain"));
                  if (c && statusOf(c) !== st) {
                    void saveCompany(c, { accountStatus: st }).then((ok) => ok && toast(`${c.name} · ${ACCOUNT_STATUS_LABEL[st]}`));
                  }
                }}
                className={cn("flex min-h-[200px] flex-col gap-3 rounded-[20px] bg-sunken p-3 transition-shadow", over === st && "shadow-[inset_0_0_0_1.5px_var(--signal)]")}
              >
                <header className="flex items-center gap-2 px-1">
                  <span className={cn("size-2 rounded-full", st === "active" ? "bg-ok" : st === "on_hold" ? "bg-risk" : "bg-warn")} />
                  <h2 className="m-0 fs-13 font-medium">{ACCOUNT_STATUS_LABEL[st]}</h2>
                  <span className="font-mono fs-11 text-ink-3">{list.length}</span>
                </header>
                {list.map((c, i) => {
                  const w = work(c.id);
                  return (
                    <motion.div key={c.id} layout initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: Math.min(i, 8) * 0.04 }}>
                    <button
                      draggable={canMove}
                      onDragStart={(e) => e.dataTransfer.setData("text/plain", c.id)}
                      onClick={() => navigate(`/marketing/${c.id}`)}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-[16px] bg-surface p-3 text-left shadow-rest transition-shadow hover:shadow-pop"
                    >
                      <ClientPhoto company={c} size="lg" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-serif fs-18 leading-tight">{c.name}</span>
                        <span className="block truncate fs-12 text-ink-3">{[c.category ?? c.industry, person(c.id)].filter(Boolean).join(" · ") || "Category not set"}</span>
                        <span className="mt-1.5 flex flex-wrap gap-1.5">
                          <Pill tone={STATUS_TONE[st]}>{ACCOUNT_STATUS_LABEL[st]}</Pill>
                          {w.production.length > 0 && <Pill tone="mute">{w.production.length} in production</Pill>}
                          {w.toPublish.length > 0 && <Pill tone="new">{w.toPublish.length} to publish</Pill>}
                          {w.late > 0 && <Pill tone="risk">{w.late} late</Pill>}
                          {c.subscription && <RetainerPill companyId={c.id} only="Overdue" />}
                        </span>
                      </span>
                      <ChevronRight size={16} strokeWidth={1.5} className="shrink-0 text-ink-3" />
                    </button>
                    </motion.div>
                  );
                })}
                {!list.length && <p className="m-0 rounded-[14px] border border-dashed border-line-2 px-3 py-6 text-center fs-12 text-ink-3">Drop a client here</p>}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------- One client's workspace: Overview, Subscription, Content calendar ---------- */

type Tab = "overview" | "subscription" | "content";

export function MarketingClientRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  const c = useCrm((s) => s.companies.find((x) => x.id === id));
  const contact = useCrm((s) => s.contacts.find((x) => x.companyId === id));
  const canRun = useCanRun(c);
  const projectsAccess = useAccess("projects");
  const marketer = useWorksOnContent(); // content only: the API leaves out contacts, billing and the subscription
  const [params, setParams] = useSearchParams();
  const asked = (params.get("tab") as Tab) || "overview";
  const tab = marketer && asked === "subscription" ? "overview" : asked;
  if (!c) return <EmptyState icon={Megaphone} title="Client not found" body="It may have been removed, or the link is old." action={<Button asChild><Link to="/marketing">All marketing clients</Link></Button>} />;
  const st = statusOf(c);
  return (
    <div className="flex flex-col gap-5">
      <button onClick={() => navigate("/marketing")} className="t-meta inline-flex items-center gap-1 self-start text-ink-3 hover:text-ink-2">
        <ArrowLeft size={13} strokeWidth={1.5} /> Back to clients
      </button>
      <header className="flex flex-wrap items-center gap-4">
        <ClientPhoto company={c} size="lg" className="size-16 fs-22" />
        <div className="min-w-0 flex-1">
          <h1 className="t-title m-0 flex flex-wrap items-center gap-3 font-semibold"><ClientName c={c} /> <Pill tone={STATUS_TONE[st]}>{ACCOUNT_STATUS_LABEL[st]}</Pill></h1>
          <p className="t-meta m-0 mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-ink-2">
            <span>{c.category ?? c.industry ?? "Category not set"}</span>
            {contact?.phone && <a href={`tel:${contact.phone}`} className="inline-flex items-center gap-1 hover:text-ink"><Phone size={13} strokeWidth={1.5} />{contact.phone}</a>}
            {contact?.email && <a href={`mailto:${contact.email}`} className="inline-flex items-center gap-1 hover:text-ink"><Mail size={13} strokeWidth={1.5} />{contact.email}</a>}
            {!marketer && <Link to={`/clients/${c.id}`} className="text-ink-3 hover:text-ink">Full client record →</Link>}
          </p>
        </div>
        <ScheduleMeet companyId={c.id} />
      </header>
      <Segmented
        label="Workspace"
        value={tab}
        onChange={(t) => setParams(t === "overview" ? {} : { tab: t }, { replace: true })}
        className="self-start"
        options={[{ value: "overview", label: "Overview" }, ...(marketer ? [] : [{ value: "subscription" as const, label: "Subscription" }]), { value: "content", label: "Content calendar" }]}
      />
      {tab === "overview" ? <Overview c={c} canRun={canRun} /> : tab === "subscription" ? <Subscription key={c.id} c={c} canRun={canRun} /> : <ContentCalendar companyId={c.id} canEdit={projectsAccess === "edit" || projectsAccess === "own"} canDelete={projectsAccess === "edit"} />}
    </div>
  );
}

function Card({ title, link, children, className }: { title: string; link?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn(tile, className)}>
      <div className="mb-3 flex items-baseline justify-between gap-2"><h2 className="t-eyebrow m-0 text-ink-3">{title}</h2>{link}</div>
      {children}
    </section>
  );
}

/** Edit a marketing client's details and main contact in place. */
function ClientInfoForm({ c, contact, onDone }: { c: Company; contact?: Contact; onDone: () => void }) {
  const companies = useCrm((s) => s.companies);
  const [f, setF] = useState({ name: c.name, domain: c.domain === "—" ? "" : (c.domain ?? ""), city: c.city ?? "", gstin: c.gstin ?? "", address: c.address ?? "", person: contact?.name ?? "", phone: contact?.phone ?? "", email: contact?.email ?? "" });
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const input = (k: keyof typeof f, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <label className="flex flex-col gap-1">
      <span className="fs-11.5 text-ink-3">{label}</span>
      <Input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} className="h-8" {...props} />
    </label>
  );
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const name = f.name.trim(), email = f.email.trim().toLowerCase();
        if (!name) return setError("The client needs a name.");
        if (companies.some((x) => x.id !== c.id && x.name.trim().toLowerCase() === name.toLowerCase())) return setError(`Another client is already called ${name}.`);
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return setError("Check the email address.");
        const details = { name, domain: f.domain.trim(), city: f.city.trim(), gstin: f.gstin.trim(), address: f.address.trim() };
        const main = { name: f.person.trim(), phone: f.phone.trim(), email };
        const sure = await confirmChange(c.name, [
          ...changesBetween({ ...c, domain: c.domain === "—" ? "" : c.domain }, details),
          ...changesBetween(contact, main).map((x) => ({ ...x, label: `Contact ${x.label.toLowerCase()}` })),
        ]);
        if (!sure) return;
        if (IS_DEMO) return void (useCrm.setState((s) => ({ companies: s.companies.map((x) => (x.id === c.id ? { ...x, ...details } : x)) })), onDone());
        setBusy(true);
        setError(undefined);
        try {
          const co = await api<Company>(`/companies/${c.id}`, { method: "PATCH", body: details, confirmed: "asked" });
          const person = { name: f.person.trim(), phone: f.phone.trim() };
          let ct: Contact | undefined;
          if (contact) {
            if (person.name !== contact.name || person.phone !== (contact.phone ?? "") || email !== (contact.email ?? ""))
              ct = await api<Contact>(`/contacts/${contact.id}`, { method: "PATCH", body: { name: person.name || contact.name, phone: person.phone, email: email || null }, confirmed: "asked" });
          } else if (person.name || person.phone || email) {
            ct = await api<Contact>("/contacts", { method: "POST", body: { name: person.name || name, companyId: c.id, ownerId: c.ownerId, source: "referral", business: "marketing", ...(person.phone && { phone: person.phone }), ...(email && { email }) } });
          }
          useCrm.setState((s) => ({
            companies: s.companies.map((x) => (x.id === co.id ? co : x)),
            contacts: ct ? (contact ? s.contacts.map((x) => (x.id === ct!.id ? ct! : x)) : [ct, ...s.contacts]) : s.contacts,
          }));
          toast(`Saved ${co.name}`);
          onDone();
        } catch (err) {
          setError((err as Error).message.includes("Invalid") ? "Check the GSTIN (15 characters, like 29ABCDE1234F1Z5) and the email." : (err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      {input("name", "Client name")}
      <div className="grid grid-cols-2 gap-2">
        {input("person", "Contact person")}
        {input("phone", "Phone", { type: "tel", className: "h-8 font-mono" })}
        {input("email", "Email", { type: "email" })}
        {input("domain", "Website", { placeholder: "brand.com" })}
        {input("city", "City")}
        {input("gstin", "GSTIN", { className: "h-8 font-mono" })}
      </div>
      <label className="flex flex-col gap-1">
        <span className="fs-11.5 text-ink-3">Billing address</span>
        <Textarea rows={2} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
      </label>
      {error && <p role="alert" className="t-meta m-0 text-risk">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>Cancel</Button>
        <Button type="submit" variant="ink" size="sm" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
      </div>
    </form>
  );
}

function Overview({ c, canRun }: { c: Company; canRun: boolean }) {
  const s = useCrm();
  const contact = s.contacts.find((x) => x.companyId === c.id);
  const w = useWork()(c.id);
  const seesMoney = useAccess("finance") === "edit";
  const [, setParams] = useSearchParams();
  const toContent = <button onClick={() => setParams({ tab: "content" })} className="t-meta text-ink-3 hover:text-ink">Content calendar →</button>;
  const row = "grid grid-cols-[120px_minmax(0,1fr)] items-center gap-2 py-1.5 fs-12.5";
  const canEditInfo = useCanEdit(c.ownerId);
  const marketer = useWorksOnContent();
  const [editing, setEditing] = useState(false);
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="flex flex-col gap-4">
        {/* Edited here, not on the Photography client page (which has no contact fields). */}
        <Card title="Client information" link={canEditInfo && !editing ? <button onClick={() => setEditing(true)} className="t-meta text-ink-3 hover:text-ink">Edit details</button> : undefined}>
          {editing ? <ClientInfoForm c={c} contact={contact} onDone={() => setEditing(false)} /> : <>
          <div className={row}><span className="text-ink-3">Business type</span>
            <Select aria-label="Business type" disabled={!canRun} value={c.category ?? ""} onChange={(e) => void saveCompany(c, { category: e.target.value || undefined })} className="h-8">
              <option value="">Not set</option>{CLIENT_CATEGORIES.map((x) => <option key={x}>{x}</option>)}
            </Select>
          </div>
          <div className={row}><span className="text-ink-3">Account</span>
            <Select aria-label="Account status" disabled={!canRun} value={statusOf(c)} onChange={(e) => void saveCompany(c, { accountStatus: e.target.value as AccountStatus })} className="h-8">
              {ACCOUNT_STATUSES.map((x) => <option key={x} value={x}>{ACCOUNT_STATUS_LABEL[x]}</option>)}
            </Select>
          </div>
          {!marketer && <><div className={row}><span className="text-ink-3">Contact person</span><span>{contact?.name ?? "—"}</span></div>
          <div className={row}><span className="text-ink-3">Phone</span><span className="font-mono">{contact?.phone ?? "—"}</span></div>
          <div className={row}><span className="text-ink-3">Email</span><span className="truncate">{contact?.email ?? "—"}</span></div></>}
          <div className={row}><span className="text-ink-3">Website</span>{c.domain ? <a href={`https://${c.domain}`} target="_blank" rel="noreferrer" className="truncate text-signal hover:underline">{c.domain}</a> : <span>—</span>}</div>
          <div className={row}><span className="text-ink-3">City</span><span>{c.city || "—"}</span></div>
          {!marketer && <><div className={row}><span className="text-ink-3">GSTIN</span><span className="font-mono">{c.gstin || "Unregistered"}</span></div>
          <div className={row}><span className="text-ink-3">Billing address</span><span className="whitespace-pre-line">{c.address || "—"}</span></div></>}
          </>}
        </Card>

        <Card title="Brand assets">
          {c.brandAssetsUrl && <a href={c.brandAssetsUrl} target="_blank" rel="noreferrer" className="mb-2 inline-flex items-center gap-2 rounded-full bg-signal-wash px-3 py-1.5 fs-12.5 font-medium text-signal hover:opacity-80"><FolderOpen size={15} strokeWidth={1.5} /> Open the Drive folder <ExternalLink size={12} strokeWidth={1.5} /></a>}
          {canRun && (
            <Input
              key={c.brandAssetsUrl ?? ""}
              aria-label="Brand assets folder link"
              placeholder="Paste the Google Drive folder link (logos, photos, brand guide)"
              defaultValue={c.brandAssetsUrl ?? ""}
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v === (c.brandAssetsUrl ?? "")) return;
                if (v && !/^https?:\/\/\S+$/.test(v)) return toast("Paste a full link, starting https://");
                void saveCompany(c, { brandAssetsUrl: v || undefined });
              }}
            />
          )}
          {!c.brandAssetsUrl && !canRun && <p className="t-meta m-0 text-ink-3">No folder linked yet.</p>}
        </Card>

        <TaskList c={c} tasks={w.tasks} />
      </div>

      <div className="flex flex-col gap-4">
        <Card title="Projects">
          <ProjectList projects={s.projects.filter((p) => p.companyId === c.id)} />
          <UnstartedServices companyId={c.id} />
        </Card>
        <ClientExtras company={c} />
        {seesMoney && <MonthByMonth companyId={c.id} />}
        {seesMoney && <section className={tile}><ServiceCosts companyId={c.id} projects={s.projects.filter((p) => p.companyId === c.id)} /></section>}
        <Card title={`Pending production · ${w.production.length}`} link={toContent}>
          <ContentList items={w.production} empty="Nothing waiting for a shoot or an edit." date="shootDate" />
        </Card>
        <Card title={`Pending content · ${w.toPublish.length}`} link={toContent}>
          <ContentList items={w.toPublish} empty="Nothing waiting for approval or publishing." date="publishDate" />
        </Card>
        {c.subscription && !marketer && (
          <Card title="Subscription" link={<button onClick={() => setParams({ tab: "subscription" })} className="t-meta text-ink-3 hover:text-ink">Details →</button>}>
            <p className="m-0 flex flex-wrap items-center gap-2 fs-12.5">
              <b className="font-medium">{c.subscription.plan === "quarterly" ? "Quarterly" : "Monthly"}</b>
              {c.subscription.retainerPaise ? <span className="font-mono">{formatFull(c.subscription.retainerPaise)}</span> : null}
              {c.subscription.renewalDate && <span className="text-ink-3">· {c.subscription.autoInvoice ? "next invoice" : "renews"} {fmtDate(c.subscription.renewalDate)}</span>}
              <RetainerPill companyId={c.id} />
            </p>
          </Card>
        )}
      </div>
    </div>
  );
}

function ContentList({ items, empty, date }: { items: ContentItem[]; empty: string; date: "shootDate" | "publishDate" }) {
  const [, setParams] = useSearchParams();
  if (!items.length) return <p className="t-meta m-0 text-ink-3">{empty}</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-1 p-0">
      {items.map((c) => (
        <li key={c.id}>
          <button onClick={() => setParams({ tab: "content" })} className="flex w-full items-center gap-3 rounded-control px-1 py-1.5 text-left hover:bg-hover">
            <span className="min-w-0 flex-1">
              <span className="t-dense block truncate font-medium">{c.title}</span>
              <span className="block fs-11.5 text-ink-3">{[c.type, c.person, c[date] && `${date === "shootDate" ? "Shoot" : "Publish"} ${fmtDate(c[date]!)}`].filter(Boolean).join(" · ")}</span>
            </span>
            <span className={cn("shrink-0 rounded-full px-2 py-0.5 fs-11 font-medium", STATUS_STYLE[c.status])}>{CONTENT_STATUS_LABEL[c.status]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function TaskList({ c, tasks }: { c: Company; tasks: ReturnType<ReturnType<typeof useWork>>["tasks"] }) {
  const members = useCrm((s) => s.members);
  const canProjects = useAccess("projects");
  const [open, setOpen] = useState<string>();
  const [title, setTitle] = useState("");
  const [who, setWho] = useState(ME_ID);
  const [due, setDue] = useState(istDay(new Date().toISOString()));
  const today = istDay(new Date().toISOString());
  const sorted = [...tasks].sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  return (
    <Card title={`Task list · ${tasks.length}`} link={<Link to="/tasks" className="t-meta text-ink-3 hover:text-ink">All tasks →</Link>}>
      <ul className="m-0 flex max-h-[440px] list-none flex-col overflow-y-auto p-0">
        {sorted.map((t) => {
          const m = members.find((x) => x.id === t.assigneeId);
          const late = istDay(t.dueAt) < today;
          const st = t.status ?? "todo";
          const n = t.links?.length ?? 0;
          return (
            <li key={t.id} className="flex flex-wrap items-center gap-2.5 border-b border-line py-2 last:border-0">
              <button type="button" onClick={() => setOpen(open === t.id ? undefined : t.id)} aria-expanded={open === t.id} className="t-dense min-w-0 flex-1 truncate text-left hover:underline">{t.title}</button>
              <button type="button" onClick={() => setOpen(open === t.id ? undefined : t.id)} aria-label={`Work links for ${t.title}`} className={cn("inline-flex items-center gap-0.5 fs-11", n ? "text-signal" : "text-ink-3")}><Link2 size={13} strokeWidth={1.5} />{n > 0 && n}</button>
              {m && <Avatar name={m.name} me={m.id === ME_ID} size="sm" />}
              <span className={cn("shrink-0 text-right font-mono fs-11 whitespace-nowrap", late ? "text-risk" : "text-ink-3")}>{new Date(t.dueAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}</span>
              <Pill tone={st === "in_progress" ? "new" : st === "review" ? "warn" : st === "pending" ? "risk" : "mute"}>{TASK_STATUS_LABEL[st]}</Pill>
              <EditTask t={t} />
              {open === t.id && <div className="basis-full rounded-card bg-sunken p-2.5"><TaskLinks t={t} canEdit={canProjects === "edit" || t.assigneeId === ME_ID} compact /></div>}
            </li>
          );
        })}
        {!tasks.length && <li className="t-meta py-1 text-ink-3">No open tasks.</li>}
      </ul>
      <form
        className="mt-3 flex flex-wrap gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!title.trim()) return;
          useCrm.getState().addTask({ title: title.trim(), dueAt: `${due}T18:00:00+05:30`, assigneeId: who, companyId: c.id, business: "marketing", status: "todo", priority: "normal", approval: "none" });
          setTitle("");
          toast("Task added");
        }}
      >
        <Input aria-label="New task" placeholder="Add a task…" value={title} onChange={(e) => setTitle(e.target.value)} className="h-8 min-w-0 flex-1 basis-[160px]" />
        <Select aria-label="Assign to" value={who} onChange={(e) => setWho(e.target.value)} className="w-[130px]">{assignable(members, who).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
        <Input type="date" aria-label="Due" value={due} onChange={(e) => setDue(e.target.value)} className="h-8 w-[140px]" />
        <Button type="submit" size="sm" disabled={!title.trim()}>Add</Button>
      </form>
    </Card>
  );
}

/** The first billing day from today on: the start itself, or the next month/quarter after it. */
const firstBill = (start: string, plan: "monthly" | "quarterly") => {
  const today = istDay(new Date().toISOString());
  return start >= today ? start : nextBillingDay(addDays(today, -1), plan, start);
};

/**
 * This client's profit per month, the way Profit & loss counts it: sent invoices before GST (less credit notes)
 * in the month they're issued, minus expenses by their date. Received is the money that came in that month.
 */
function MonthByMonth({ companyId }: { companyId: string }) {
  const s = useCrm();
  const invoices = s.invoices.filter((i) => i.companyId === companyId);
  const ids = new Set(invoices.map((i) => i.id));
  const expenses = s.expenses.filter((e) => expenseClient(e, s.projects).companyId === companyId);
  const pnl = profitAndLoss({ invoices, creditNotes: s.creditNotes.filter((c) => ids.has(c.invoiceId)), expenses });
  const received = new Map<string, number>();
  for (const i of invoices) if (!i.cancelled) for (const p of i.payments) { const m = istDay(p.at).slice(0, 7); received.set(m, (received.get(m) ?? 0) + p.amountPaise); }
  const thisMonth = istDay(new Date().toISOString()).slice(0, 7);
  // Every month from the first with any activity to now, so a month with no invoice shows up as one.
  const first = [...pnl.map((r) => r.month), ...received.keys()].sort()[0];
  const months: string[] = [];
  for (let m = thisMonth; first && m >= first && months.length < 24; m = istDay(new Date(Date.parse(`${m}-15T12:00:00Z`) - 31 * 86_400_000)).slice(0, 7)) months.push(m);
  const rows = months.map((month) => {
    const r = pnl.filter((x) => x.month === month);
    const invoiced = r.reduce((a, x) => a + x.revenuePaise, 0), spent = r.reduce((a, x) => a + x.expensesPaise, 0);
    return { month, invoiced, received: received.get(month) ?? 0, spent, profit: invoiced - spent };
  });
  const total = rows.reduce((a, r) => ({ invoiced: a.invoiced + r.invoiced, received: a.received + r.received, spent: a.spent + r.spent, profit: a.profit + r.profit }), { invoiced: 0, received: 0, spent: 0, profit: 0 });
  const margin = (r: { invoiced: number; profit: number }) => (r.invoiced > 0 ? `${Math.round((r.profit / r.invoiced) * 100)}%` : "—");
  const label = (m: string) => new Date(`${m}-15T12:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
  const money = (v: number, tone?: boolean) => <td className={cn("py-1.5 text-right font-mono tnum", tone && (v < 0 ? "text-risk" : "text-ok"))}>{v ? formatFull(v) : "—"}</td>;
  return (
    <section className={tile}>
      <h2 className="t-eyebrow m-0 mb-1 text-ink-3">Month by month</h2>
      <p className="t-meta m-0 mb-3 text-ink-3">Profit is invoiced before GST (less credit notes) minus this client's expenses. Received includes GST. Add expenses under Expenses and pick this client.</p>
      {!rows.length ? (
        <p className="t-dense m-0 text-ink-3">No invoices or expenses for this client yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse fs-12.5">
            <thead>
              <tr className="border-b border-line text-ink-3">
                <th className="py-1.5 text-left font-normal">Month</th>
                <th className="py-1.5 text-right font-normal">Invoiced</th>
                <th className="py-1.5 text-right font-normal">Received</th>
                <th className="py-1.5 text-right font-normal">Expenses</th>
                <th className="py-1.5 text-right font-normal">Profit</th>
                <th className="py-1.5 text-right font-normal">Margin</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.month} className={cn("border-b border-line", r.month === thisMonth && "font-medium")}>
                  <td className="py-1.5">{label(r.month)}{r.month === thisMonth && <span className="text-ink-3"> · so far</span>}</td>
                  {money(r.invoiced)}{money(r.received)}{money(r.spent)}{money(r.profit, true)}
                  <td className="py-1.5 text-right font-mono tnum text-ink-3">{margin(r)}</td>
                </tr>
              ))}
              <tr className="font-medium">
                <td className="py-1.5">Total</td>
                {money(total.invoiced)}{money(total.received)}{money(total.spent)}{money(total.profit, true)}
                <td className="py-1.5 text-right font-mono tnum text-ink-3">{margin(total)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** Paid / Payment due / Overdue / Not billed yet, from the client's invoices. `only` shows it just in that state. */
function RetainerPill({ companyId, only }: { companyId: string; only?: string }) {
  const invoices = useCrm((s) => s.invoices);
  const st = retainerStatus(companyId, invoices);
  if (only && st.label !== only) return null;
  return <Pill tone={st.tone}>{only === "Overdue" ? "Payment overdue" : st.label}</Pill>;
}

function Subscription({ c, canRun }: { c: Company; canRun: boolean }) {
  const all = useCrm((s) => s.invoices);
  const invoices = all.filter((i) => i.companyId === c.id && i.sent && !i.cancelled);
  const status = retainerStatus(c.id, all);
  const sub = c.subscription;
  const [draft, setDraft] = useState({
    plan: sub?.plan ?? ("monthly" as "monthly" | "quarterly"),
    services: (sub?.services ?? []).join(", "),
    startDate: sub?.startDate ?? "",
    renewalDate: sub?.renewalDate ?? "",
    retainer: sub?.retainerPaise ? String(sub.retainerPaise / 100) : "",
    autoInvoice: sub ? !!sub.autoInvoice : true,
  });
  const put = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  const due = invoices.reduce((a, i) => a + invoiceTotals(i).due, 0);
  const overdue = invoices.filter((i) => invoiceStatus(i) === "overdue");
  const field = "flex flex-col gap-1";
  const lab = "t-meta text-ink-3";
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
      <form
        className={cn(tile, "flex flex-col gap-4")}
        onSubmit={async (e) => {
          e.preventDefault();
          const retainerPaise = draft.retainer.trim() ? parseRupees(draft.retainer) : undefined;
          if (draft.retainer.trim() && retainerPaise === undefined) return toast("Enter the retainer like 60,000");
          const subscription = {
            plan: draft.plan,
            services: draft.services.split(",").map((x) => x.trim()).filter(Boolean),
            ...(draft.startDate && { startDate: draft.startDate }),
            ...(draft.renewalDate && { renewalDate: draft.renewalDate }),
            ...(retainerPaise !== undefined && { retainerPaise }),
            paymentStatus: sub?.paymentStatus ?? ("pending" as const),
            autoInvoice: draft.autoInvoice,
          };
          // A cleared box is left out of what's saved, so it's named here to show in the warning.
          const changes = changesBetween(sub ? { ...sub, autoInvoice: !!sub.autoInvoice } : undefined, { ...subscription, startDate: draft.startDate, renewalDate: draft.renewalDate, retainerPaise });
          if (!(await confirmChange(`${c.name} · subscription`, changes)) || !(await saveCompany(c, { subscription }, true))) return;
          toast(draft.autoInvoice && draft.renewalDate && retainerPaise ? `Saved. A draft invoice will be made on ${fmtDate(draft.renewalDate)}.` : "Subscription saved");
        }}
      >
        <fieldset disabled={!canRun} className="m-0 flex flex-col gap-4 border-0 p-0">
          <label className={field}><span className={lab}>Plan</span>
            <Segmented label="Plan" value={draft.plan} onChange={(plan) => put({ plan, ...(draft.startDate && !draft.renewalDate && { renewalDate: firstBill(draft.startDate, plan) }) })} options={[{ value: "monthly", label: "Monthly" }, { value: "quarterly", label: "Quarterly" }]} className="self-start" />
          </label>
          <label className={field}><span className={lab}>Services included (separate with commas)</span>
            <Input value={draft.services} onChange={(e) => put({ services: e.target.value })} placeholder="8 reels, 4 carousels, Meta ads, monthly report" />
          </label>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className={field}><span className={lab}>Start date</span>
              <Input type="date" value={draft.startDate} onChange={(e) => put({ startDate: e.target.value, ...(e.target.value && !draft.renewalDate && { renewalDate: firstBill(e.target.value, draft.plan) }) })} />
            </label>
            <label className={field}><span className={lab}>Next invoice on</span>
              <Input type="date" value={draft.renewalDate} onChange={(e) => put({ renewalDate: e.target.value })} />
            </label>
            <label className={field}><span className={lab}>{draft.plan === "quarterly" ? "Retainer per quarter" : "Monthly retainer"} (before GST)</span>
              <AmountInput value={draft.retainer} onValue={(retainer) => put({ retainer })} placeholder="60,000" />
            </label>
          </div>
          <div className="flex items-start gap-2.5">
            <Checkbox checked={draft.autoInvoice} onCheckedChange={(autoInvoice) => put({ autoInvoice })} label="Make a draft invoice each period" />
            <span className="fs-12.5 leading-tight">
              Make a draft invoice each {draft.plan === "quarterly" ? "quarter" : "month"}
              <span className="mt-0.5 block t-meta text-ink-3">On the next invoice date the CRM drafts a GST invoice for the retainer and lets admins and Finance know. Nothing goes to the client until someone sends it.</span>
            </span>
          </div>
          {canRun && <Button type="submit" variant="ink" className="self-start">Save subscription</Button>}
        </fieldset>
      </form>

      <section className={cn(tile, "flex flex-col gap-3")}>
        <h2 className="t-eyebrow m-0 text-ink-3">Payments</h2>
        <p className="m-0 flex flex-wrap items-center gap-2 fs-12.5">
          <Pill tone={status.tone}>{status.label}</Pill>
          {status.last && <span className="text-ink-3">latest sent invoice <Link to={`/invoices?open=${status.last.id}`} className="font-mono underline hover:text-ink">{status.last.number}</Link></span>}
        </p>
        {status.drafts.length > 0 && (
          <p className="t-meta m-0 text-warn">
            {status.drafts.length === 1 ? "Draft " : "Drafts "}
            {status.drafts.map((d, k) => <span key={d.id}>{k > 0 && ", "}<Link to={`/invoices?open=${d.id}`} className="font-mono underline hover:text-ink">{d.number}</Link></span>)}
            {status.drafts.length === 1 ? " is" : " are"} waiting to be checked and sent.
          </p>
        )}
        {status.last && status.label !== "Paid" && <Button asChild size="sm" className="self-start"><Link to={`/invoices?open=${status.last.id}`}>Record payment on {status.last.number}</Link></Button>}
        <p className="m-0 font-serif fs-30 leading-none tnum">{formatCompact(due)}</p>
        <p className="t-meta m-0 text-ink-3">still to collect, across {invoices.length} sent {invoices.length === 1 ? "invoice" : "invoices"}</p>
        {overdue.length > 0 && <p className="t-meta m-0 text-risk">{overdue.length} overdue {overdue.length === 1 ? "invoice" : "invoices"}: {overdue.map((i) => i.number).join(", ")}</p>}
        {sub?.autoInvoice && sub.renewalDate && sub.renewalDate < addDays(istDay(new Date().toISOString()), -7) && <p className="t-meta m-0 text-warn">The next invoice date has passed, so no draft will be made: set a new date.</p>}
        <p className="t-meta m-0 text-ink-3">Mark an invoice paid in Invoices: open it and use Record payment (with any TDS the client deducted). Payments through the Razorpay link are recorded automatically.</p>
        <Link to="/invoices" className="t-meta text-ink-3 hover:text-ink">Invoices →</Link>
      </section>
    </div>
  );
}
