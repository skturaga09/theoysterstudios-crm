import { fmtDate, formatFull, istDay, parseRupees, type Extra } from "@pinnacle/shared";
import { Button, confirmDialog, Input, toast } from "@pinnacle/ui";
import { FileText, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { extrasTotal, setExtras } from "../../data/finance";
import { startBooking, useAccess, useCrm, useIsAdmin } from "../../data/store";
import type { Company, Deal } from "../../data/types";
import { useUi } from "../../lib/ui-store";
import { tile } from "../bento";
import { changesBetween, confirmChange } from "../../lib/confirm-change";

const COMMON = { photography: ["Additional hours", "Travel expenses"], marketing: ["Website", "Additional reels", "Travel expenses"] };

/** Services the client took after confirming: each has a name, an amount before GST and a date, and raises the total. */
export function DealExtras({ deal }: { deal: Deal }) {
  const canEdit = useIsAdmin();
  const packages = useCrm((s) => s.finance.packages);
  const business = deal.business ?? "photography";
  const [form, setForm] = useState<{ id?: string; name: string; amount: string; date: string }>();
  const extras = deal.extras ?? [];
  if (deal.stage !== "won" || (!extras.length && !canEdit)) return null;
  const save = async () => {
    if (!form) return;
    const name = form.name.trim(), amountPaise = parseRupees(form.amount);
    if (!name) return toast("Say what the service is");
    if (!amountPaise) return toast("Add the amount in rupees, before GST");
    if (!form.date) return toast("Choose the date");
    const next: Extra = { id: form.id ?? `x-${Date.now().toString(36)}`, name, amountPaise, date: form.date };
    const was = extras.find((x) => x.id === form.id);
    if (was && !(await confirmChange(`${deal.title} · ${was.name}`, changesBetween(was, next), "Invoices already made stay as they are."))) return;
    setExtras(deal, was ? extras.map((x) => (x.id === was.id ? next : x)) : [...extras, next], was ? "asked" : "adds");
    if (!was) toast(`${name} added · ${formatFull(amountPaise)}`);
    setForm(undefined);
  };
  const remove = async (x: Extra) => {
    if (!(await confirmDialog({ title: `Remove “${x.name}”?`, body: `${formatFull(x.amountPaise)} comes off the total value. Invoices already made stay as they are.`, confirm: "Remove service" }))) return;
    setExtras(deal, extras.filter((y) => y.id !== x.id), "asked");
  };
  return (
    <section>
      <h3 className="t-eyebrow m-0 mb-2 text-ink-3">Additional services · {extras.length}</h3>
      {extras.length > 0 && (
        <ul className="m-0 list-none border-t border-line p-0">
          {extras.map((x) => (
            <li key={x.id} className="flex items-center gap-2 border-b border-line py-1.5">
              <span className="t-dense min-w-0 flex-1 break-words">{x.name} <span className="fs-11.5 text-ink-3">· {fmtDate(x.date)}</span></span>
              <span className="font-mono fs-12 text-ink-2">{formatFull(x.amountPaise)}</span>
              {canEdit && <>
                <Button size="icon-sm" variant="ghost" aria-label={`Edit ${x.name}`} onClick={() => setForm({ id: x.id, name: x.name, amount: String(x.amountPaise / 100), date: x.date })}><Pencil strokeWidth={1.5} /></Button>
                <Button size="icon-sm" variant="ghost" aria-label={`Remove ${x.name}`} onClick={() => void remove(x)}><Trash2 strokeWidth={1.5} /></Button>
              </>}
            </li>
          ))}
          <li className="flex flex-wrap items-center gap-x-2 py-2 fs-12 text-ink-3">
            <span className="flex-1">Booked {formatFull(Math.max(0, deal.valuePaise - extrasTotal(deal)))} + additional {formatFull(extrasTotal(deal))}</span>
            <b className="font-mono font-medium text-ink">{formatFull(deal.valuePaise)}</b>
          </li>
        </ul>
      )}
      {canEdit && (form ? (
        <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <Input autoFocus aria-label="Service" list={`extras-${deal.id}`} maxLength={120} placeholder="e.g. Additional hours, Travel, Website" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="h-8 min-w-0 flex-1 basis-[190px]" />
          <datalist id={`extras-${deal.id}`}>{[...COMMON[business], ...packages.filter((p) => p.business === business && p.addOn).map((p) => p.name)].map((n) => <option key={n} value={n} />)}</datalist>
          <Input aria-label="Amount before GST in rupees" inputMode="decimal" placeholder="₹ before GST" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="h-8 w-[120px] font-mono" />
          <Input type="date" aria-label="Date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className="h-8 w-[150px]" />
          <Button size="sm" variant="ink" type="submit">{form.id ? "Save" : "Add"}</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setForm(undefined)}>Cancel</Button>
        </form>
      ) : (
        <Button size="sm" className="mt-2" onClick={() => setForm({ name: "", amount: "", date: istDay(new Date()) })}><Plus strokeWidth={1.5} /> Add a service</Button>
      ))}
      {canEdit && form && business === "marketing" && (
        <p className="t-meta m-0 mt-2 text-ink-3">For a one-time service. Something they'll pay every month goes in the retainer, under <Link to={`/marketing/${deal.companyId}?tab=subscription`} className="underline hover:text-ink">Subscription</Link>.</p>
      )}
    </section>
  );
}

/** On a marketing client's page: what they took on top of the retainer, for each confirmed booking, and the invoice for it. */
export function ClientExtras({ company }: { company: Company }) {
  const deals = useCrm((s) => s.deals).filter((d) => d.companyId === company.id && d.stage === "won");
  const isAdmin = useIsAdmin();
  const canBill = useAccess("finance") === "edit";
  const [busy, setBusy] = useState(false);
  if (!isAdmin && !deals.some((d) => d.extras?.length)) return null;
  return (
    <section className={`${tile} flex flex-col gap-5`}>
      {deals.map((d) => (
        <div key={d.id}>
          {deals.length > 1 && <p className="t-dense m-0 mb-2 font-medium">{d.title}</p>}
          <DealExtras deal={d} />
          {canBill && !!d.extras?.length && <Button size="sm" variant="ink" className="mt-2" onClick={() => useUi.getState().openComposer("invoice", { dealId: d.id })}><FileText strokeWidth={1.5} /> Create invoice</Button>}
        </div>
      ))}
      {!deals.length && (
        <div>
          <h3 className="t-eyebrow m-0 mb-2 text-ink-3">Additional services</h3>
          <p className="t-meta m-0 mb-2 text-ink-3">This client was added without a booking. Start one to add services such as a website or an extra shoot. It also opens a project with the marketing checklist.</p>
          <Button size="sm" disabled={busy} onClick={async () => {
            setBusy(true);
            await startBooking(company).catch((e: Error) => toast(`Couldn't start the booking — ${e.message}`));
            setBusy(false);
          }}><Plus strokeWidth={1.5} /> {busy ? "Starting…" : "Start a booking"}</Button>
        </div>
      )}
    </section>
  );
}
