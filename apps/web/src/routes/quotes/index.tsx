import { parseRupees, BUSINESS_SHORT, fmtDate, formatFull, invoiceTotals, scheduleFrom, type ScheduleItem } from "@pinnacle/shared";
import { Button, confirmDialog, Input, MoneyText, Pill, Segmented, Select, Textarea, toast, Checkbox } from "@pinnacle/ui";
import { ArrowLeft, FileSignature, Plus, Printer, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { ClientPhoto } from "../../components/client-photo";
import { api } from "../../lib/api";
import { IS_DEMO } from "../../lib/demo";
import { EmptyState } from "../../components/empty-state";
import { PageHeader } from "../../components/page-header";
import { acceptQuote, removeQuote, retainerNote, sacFor, updateQuote } from "../../data/finance";
import { useAccess, useCanEdit, useCrm } from "../../data/store";
import type { Quote } from "../../data/types";
import { useCreateAction, usePref } from "../../lib/hooks";
import { useUi } from "../../lib/ui-store";
import { changesBetween, confirmChange } from "../../lib/confirm-change";

const STATUS_LABEL: Record<Quote["status"], string> = { draft: "Draft", sent: "Sent", accepted: "Accepted", declined: "Declined" };
const STATUS_TONE: Record<Quote["status"], "mute" | "warn" | "ok" | "risk"> = { draft: "mute", sent: "warn", accepted: "ok", declined: "risk" };
const PER_MONTH = " (per month)";
const rupees = (paise: number) => (paise ? String(paise / 100) : "");
const toPaise = (v: string) => parseRupees(v) ?? 0; // exact rupees ("58,950"); "2.5L", "75k" also work

/** Every quotation, newest first. New ones start here or on the lead. */
export function QuotesRoute() {
  const s = useCrm();
  const [show, setShow] = usePref<"open" | "all">("quotes.show", "open");
  const canCreate = ["edit", "own"].includes(useAccess("sales"));
  const create = () => useUi.getState().openComposer("quote");
  useCreateAction(canCreate ? create : undefined);
  const quotes = s.quotes.filter((q) => show === "all" || q.status === "draft" || q.status === "sent").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <>
      <PageHeader
        title="Quotations"
        stats={[
          { label: "Awaiting the client", value: s.quotes.filter((q) => q.status === "sent").length, tone: "signal" },
          { label: "Drafts", value: s.quotes.filter((q) => q.status === "draft").length },
        ]}
        actions={
          <>
            <Segmented label="Show" value={show} onChange={setShow} options={[{ value: "open", label: "Open" }, { value: "all", label: "All" }]} />
            {canCreate && <Button variant="ink" size="sm" onClick={create}><Plus strokeWidth={1.5} /> New quotation</Button>}
          </>
        }
      />
      {!quotes.length ? (
        <EmptyState icon={FileSignature} title={s.quotes.length ? "No open quotations" : "No quotations yet"} body={s.quotes.length ? "Accepted and declined ones are under All." : "Choose the client, pick packages, adjust the price, then send it for signing or save it as a PDF."} />
      ) : (
        <ul className="m-0 list-none border-t border-line p-0">
          {quotes.map((q) => {
            const co = s.companies.find((c) => c.id === q.companyId);
            return (
              <li key={q.id}>
                <Link to={`/quotes/${q.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line py-3 hover:bg-hover">
                  <span className="w-[130px] font-mono fs-12">{q.number}</span>
                  <ClientPhoto company={co} />
                  <span className="min-w-0 flex-1 basis-[200px]">
                    <span className="t-dense block truncate font-medium">{co?.name ?? "—"}</span>
                    <span className="fs-11.5 text-ink-3">{BUSINESS_SHORT[q.business]} · valid until {fmtDate(q.validUntil)}</span>
                  </span>
                  <MoneyText paise={invoiceTotals({ ...q, payments: [] }).total} />
                  <Pill tone={STATUS_TONE[q.status]}>{STATUS_LABEL[q.status]}</Pill>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/**
 * The client's link to read and sign this quotation as a service agreement. Signing accepts it and confirms the
 * booking; editing the quotation after sharing means the client must reload and sign the new version.
 */
function SignLink({ q, contactPhone }: { q: Quote; contactPhone?: string }) {
  const [url, setUrl] = useState<string>();
  const [busy, setBusy] = useState(false);
  const make = async (reset = false) => {
    if (reset && !(await confirmChange(`Quotation ${q.number}`, [{ label: "Signing link", to: "A new link" }], "The link you shared stops working at once; send the client the new one."))) return;
    if (q.status === "draft" && !(await confirmChange(`Quotation ${q.number}`, changesBetween(q, { status: "sent" })))) return;
    setBusy(true);
    try {
      const link = IS_DEMO ? `${window.location.origin}/sign/demo` : (await api<{ url: string }>(`/quotes/${q.id}/sign-link`, { method: "POST", body: { origin: window.location.origin, reset } })).url;
      setUrl(link);
      if (q.status === "draft") useCrm.setState((s) => ({ quotes: s.quotes.map((x) => (x.id === q.id ? { ...x, status: "sent" } : x)) }));
      toast(reset ? "New signing link — the old one no longer works" : "Signing link ready");
    } catch (e) {
      toast(`Couldn't make the link — ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const message = url && `Hello! Here is your agreement from The Oyster Studios for review and signature. Please read it and sign online: ${url}`;
  return (
    <section className="mb-6 flex flex-col gap-2 rounded-card bg-sunken p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className="t-dense block font-medium">Sign online</span>
          <span className="t-meta text-ink-3">The client reads the agreement on their phone, types their name and signs. That accepts this quotation and confirms the booking. Name, time, IP and a fingerprint of the exact document are recorded.</span>
        </span>
        {!url && <Button variant="ink" disabled={busy} onClick={() => void make()}><FileSignature strokeWidth={1.5} /> Get it signed online</Button>}
      </div>
      {url && (
        <>
          <span className="flex gap-2">
            <Input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="Signing link" className="h-8 flex-1 font-mono fs-11" />
            <Button size="sm" onClick={() => void navigator.clipboard.writeText(url).then(() => toast("Copied"))}>Copy</Button>
            {contactPhone && (
              <Button size="sm" variant="ink" asChild>
                <a href={`https://wa.me/${contactPhone.replace(/\D/g, "").replace(/^(\d{10})$/, "91$1")}?text=${encodeURIComponent(message!)}`} target="_blank" rel="noreferrer">Send on WhatsApp</a>
              </Button>
            )}
          </span>
          <span className="flex gap-3">
            <a href={url} target="_blank" rel="noreferrer" className="t-meta text-ink-3 hover:text-ink">Preview as the client</a>
            <button className="t-meta text-ink-3 hover:text-ink" disabled={busy} onClick={() => void make(true)}>Replace link</button>
          </span>
        </>
      )}
    </section>
  );
}

const REPLAN = "The payment plan is worked out again from the new total, replacing any dates or names you changed in it.";

/** One quotation: packages and prices, payment plan, terms; then send, accept or decline. */
export function QuoteRoute() {
  const { id } = useParams();
  const navigate = useNavigate();
  const s = useCrm();
  const q = s.quotes.find((x) => x.id === id);
  const canEdit = useCanEdit(q?.ownerId);
  if (!q) return <EmptyState icon={FileSignature} title="Quotation not found" body="It may have been removed, or the link is old." action={<Button asChild><Link to="/quotes">All quotations</Link></Button>} />;

  const co = s.companies.find((c) => c.id === q.companyId);
  const deal = s.deals.find((d) => d.id === q.dealId);
  const locked = q.status === "accepted" || !canEdit;
  const t = invoiceTotals({ ...q, payments: [] });
  const set = (patch: Partial<Quote>, asked?: boolean) => updateQuote(q.id, patch, asked);
  /** One line's new values, or (with no line) an item added. Either way the payment plan is worked out again. */
  const setLine = async (i: number, patch: Partial<Quote["lines"][number]>) => {
    if (await confirmChange(`Quotation ${q.number}`, changesBetween(q.lines[i], patch), REPLAN)) setLines(q.lines.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  };
  const addLine = async (line: Quote["lines"][number]) => {
    // The first item replaces nothing.
    if (!q.schedule.length || await confirmChange(`Quotation ${q.number}`, [{ label: "Item added", to: line.desc }], REPLAN)) setLines([...q.lines, line]);
  };
  const setLines = (lines: Quote["lines"]) => void set({ lines, schedule: replan(lines) }, true);
  const setStage = async (i: number, patch: Partial<ScheduleItem>) => {
    if (await confirmChange(`Quotation ${q.number}`, changesBetween(q.schedule[i], patch))) void set({ schedule: q.schedule.map((x, k) => (k === i ? { ...x, ...patch } : x)) }, true);
  };
  // Changing the items recalculates the plan from the business's standard one; dates and names can then be edited.
  const replan = (lines: Quote["lines"]): ScheduleItem[] =>
    scheduleFrom(s.finance.plans[q.business], invoiceTotals({ supply: q.supply, lines, payments: [] }).subtotal, { confirmedAt: deal?.wonAt ?? new Date().toISOString(), eventDate: deal?.eventDate });
  const packages = s.finance.packages.filter((p) => p.business === q.business);

  return (
    <>
      <button onClick={() => navigate(-1)} className="t-meta mb-2 inline-flex items-center gap-1 text-ink-3 hover:text-ink-2">
        <ArrowLeft size={13} strokeWidth={1.5} /> Back
      </button>
      <PageHeader
        eyebrow={<>{q.number} · {co ? <Link to={`/clients/${co.id}`} className="hover:underline">{co.name}</Link> : "—"}{deal && <> · <button className="hover:underline" onClick={() => navigate(`/deals/${deal.id}`)}>{deal.title}</button></>}</>}
        title="Quotation"
        actions={
          <>
            <Pill tone={STATUS_TONE[q.status]}>{STATUS_LABEL[q.status]}</Pill>
            <Button asChild><Link to={`/quotes/${q.id}/print`}><Printer strokeWidth={1.5} /> Print / PDF</Link></Button>
            {q.status === "accepted" && <Button asChild><Link to={`/quotes/${q.id}/agreement`}><FileSignature strokeWidth={1.5} /> Agreement</Link></Button>}
            {!locked && q.status === "draft" && <Button onClick={async () => (await set({ status: "sent" })) && toast("Marked as sent")} disabled={!q.lines.length}>Mark as sent</Button>}
            {!locked && q.status !== "declined" && (
              <Button variant="ink" disabled={!q.lines.length} onClick={async () => (await acceptQuote(q)) && toast(deal ? `Accepted — ${deal.title} is confirmed` : "Accepted")}>
                Client accepted
              </Button>
            )}
            {!locked && q.status === "draft" && (
              <Button variant="ghost" className="text-risk" onClick={async () => {
                const sure = await confirmDialog({ title: `Delete quotation ${q.number}?`, body: <p className="m-0">This draft for {co?.name ?? "the client"} is removed; the lead stays. <b className="text-risk">This can't be undone.</b></p>, confirm: "Delete draft" });
                if (sure && (await removeQuote(q.id))) { toast(`${q.number} deleted`); navigate("/quotes", { replace: true }); }
              }}><Trash2 strokeWidth={1.5} /> Delete draft</Button>
            )}
            {!locked && q.status === "sent" && <Button variant="ghost" onClick={() => void set({ status: "declined" })}>Declined</Button>}
          </>
        }
      />

      {q.signature ? (
        <p className="t-dense mb-6 rounded-card border border-ok/30 bg-ok-wash px-4 py-3 text-ok">
          Signed online by <b>{q.signature.name}</b>{q.signature.email ? ` (${q.signature.email})` : ""} on {new Date(q.signature.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" })} IST, from IP {q.signature.ip}. The Agreement printout carries the full record.
        </p>
      ) : (
        !locked && q.status !== "declined" && q.lines.length > 0 && <SignLink q={q} contactPhone={s.contacts.find((c) => c.id === deal?.contactId)?.phone ?? s.contacts.find((c) => c.companyId === q.companyId && c.phone)?.phone} />
      )}

      <fieldset disabled={locked} className="contents">
        <div className="grid grid-cols-1 gap-10 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-8">
            <section>
              <h2 className="t-eyebrow m-0 mb-2 text-ink-3">Packages & items</h2>
              <ul className="m-0 list-none border-t border-line p-0">
                {q.lines.map((l, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-2 border-b border-line py-2">
                    <Textarea key={l.desc} rows={1} aria-label="Description" defaultValue={l.desc} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== l.desc && void setLine(i, { desc: e.target.value.trim() })} className="min-h-[34px] min-w-0 flex-1 basis-[260px]" />
                    <Input aria-label="Quantity" inputMode="decimal" defaultValue={l.qty} onBlur={(e) => { const v = Number(e.target.value) || 1; if (v !== l.qty) void setLine(i, { qty: v }); }} className="h-8 w-14 text-right font-mono" />
                    <Input aria-label="Price in rupees" inputMode="decimal" defaultValue={rupees(l.ratePaise)} onBlur={(e) => { const v = toPaise(e.target.value); if (v !== l.ratePaise) void setLine(i, { ratePaise: v }); }} className="h-8 w-28 text-right font-mono" />
                    <MoneyText paise={Math.round(l.qty * l.ratePaise)} className="w-24 text-right" />
                    {/* The client's copy says so too: "(per month)" is part of the description they sign. */}
                    {q.business === "marketing" && (
                      <span className="flex items-center gap-1.5 fs-12 text-ink-2">
                        <Checkbox checked={!!l.monthly} disabled={locked} label={`${l.desc} is billed every month`} onCheckedChange={(monthly) => void setLine(i, { monthly, desc: monthly ? (l.desc.includes(PER_MONTH) ? l.desc : `${l.desc}${PER_MONTH}`) : l.desc.replace(PER_MONTH, "") })} /> Monthly
                      </span>
                    )}
                    <Button size="icon-sm" variant="ghost" aria-label="Remove line" onClick={async () => { if (await confirmDialog({ title: `Remove “${l.desc}”?`, body: `This item (${formatFull(Math.round(l.qty * l.ratePaise))} before GST) comes off quotation ${q.number}. ${REPLAN}`, confirm: "Remove item" })) setLines(q.lines.filter((_, k) => k !== i)); }}><Trash2 strokeWidth={1.5} /></Button>
                  </li>
                ))}
              </ul>
              {!locked && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Select aria-label="Add a package" value="" onChange={(e) => {
                    const p = packages.find((x) => x.id === e.target.value);
                    if (p) void addLine({ desc: `${p.name}${p.description ? ` — ${p.description}` : ""}${p.monthly ? PER_MONTH : ""}`, sac: sacFor(q.business), qty: 1, ratePaise: p.pricePaise, ...(p.monthly && { monthly: true }) });
                  }} className="w-[280px]">
                    <option value="">Add a package or add-on…</option>
                    {packages.map((p) => <option key={p.id} value={p.id}>{p.addOn ? "+ " : ""}{p.name} · {formatFull(p.pricePaise)}{p.monthly ? "/mo" : ""}</option>)}
                  </Select>
                  <Button size="sm" variant="ghost" onClick={() => void addLine({ desc: "Custom item", sac: sacFor(q.business), qty: 1, ratePaise: 0 })}><Plus strokeWidth={1.5} /> Custom line</Button>
                </div>
              )}
              <dl className="m-0 mt-4 ml-auto grid max-w-[320px] grid-cols-[1fr_auto] gap-x-6 gap-y-1 font-mono fs-12.5">
                <dt className="text-ink-2">Before GST</dt><dd className="m-0 text-right">{formatFull(t.subtotal)}</dd>
                <dt className="text-ink-2">GST 18%</dt><dd className="m-0 text-right">{formatFull(t.cgst + t.sgst + t.igst)}</dd>
                <dt className="border-t border-line pt-1 font-sans font-semibold">Total</dt><dd className="m-0 border-t border-line pt-1 text-right font-semibold">{formatFull(t.total)}</dd>
              </dl>
              {q.status !== "accepted" && q.status !== "declined" && retainerNote(q) && <p className="t-meta mt-3 mb-0 rounded-card bg-sunken px-3 py-2 text-ink-2">When the client accepts: {retainerNote(q)}</p>}
            </section>

            <section>
              <h2 className="t-eyebrow m-0 mb-2 text-ink-3">Payment plan</h2>
              <ul className="m-0 list-none border-t border-line p-0">
                {q.schedule.map((m, i) => (
                  <li key={m.id} className="flex flex-wrap items-center gap-2 border-b border-line py-2">
                    <Input aria-label="Stage" defaultValue={m.label} onBlur={(e) => e.target.value.trim() && void setStage(i, { label: e.target.value.trim() })} className="h-8 min-w-0 flex-1 basis-[160px]" />
                    <Input type="date" aria-label={`${m.label} due`} value={m.dueDate ?? ""} onChange={(e) => void setStage(i, { dueDate: e.target.value || undefined })} className="h-8 w-[150px]" />
                    <MoneyText paise={m.amountPaise} className="w-28 text-right" />
                    <span className="w-12 text-right font-mono fs-11 text-ink-3">{t.subtotal ? Math.round((m.amountPaise / t.subtotal) * 100) : 0}%</span>
                  </li>
                ))}
                {!q.schedule.length && <li className="t-dense py-2 text-ink-3">Add packages and the {q.business === "photography" ? "wedding" : "marketing"} payment plan fills in.</li>}
              </ul>
              <p className="t-meta mt-2 text-ink-3">Amounts before GST. The plan comes from Settings → Packages & payments; dates count from {q.business === "photography" ? "the wedding date" : "the booking"}.</p>
            </section>
          </div>

          <aside className="flex min-w-0 flex-col gap-6">
            <section className="grid grid-cols-[110px_1fr] items-center gap-x-3 gap-y-2.5">
              <span className="t-meta text-ink-3">Valid until</span>
              <Input type="date" value={q.validUntil} onChange={(e) => e.target.value && set({ validUntil: e.target.value })} />
              <span className="t-meta text-ink-3">GST</span>
              <Select value={q.supply} onChange={(e) => set({ supply: e.target.value as Quote["supply"] })}>
                <option value="intra">Same state (CGST + SGST)</option>
                <option value="inter">Other state (IGST)</option>
              </Select>
            </section>
            <section>
              <h2 className="t-eyebrow m-0 mb-2 text-ink-3">Terms</h2>
              <Textarea key={q.id} rows={10} defaultValue={q.terms} onBlur={(e) => e.target.value !== q.terms && set({ terms: e.target.value })} />
            </section>
          </aside>
        </div>
      </fieldset>
      {q.status === "accepted" && <p className="t-meta mt-6 text-ink-3">Accepted quotations can't change. Use Agreement to print or save the agreed scope, payment plan and terms as a PDF. To revise, make a new quotation from the lead.</p>}
    </>
  );
}
