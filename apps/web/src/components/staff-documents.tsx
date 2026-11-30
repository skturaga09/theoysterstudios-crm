import { fmtDay } from "@pinnacle/shared";
import { STAFF_DOC_KINDS } from "@pinnacle/shared/schemas";
import { Button, confirmDialog, Input, Select, toast } from "@pinnacle/ui";
import { Copy, Eye, EyeOff, FileText, ImageIcon, Lock, Trash2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { fileUrl, useStaff, type StaffDetails, type StaffDoc, type StaffRef } from "../data/staff";
import { LinkViewer } from "./task-links";

type Field = { key: keyof StaffDetails; label: string; placeholder: string; secret?: boolean; type?: "date"; mono?: boolean };
const GROUPS: { title: string; fields: Field[] }[] = [
  {
    title: "ID",
    fields: [
      { key: "pan", label: "PAN", placeholder: "ABCDE1234F", secret: true, mono: true },
      { key: "aadhaarLast4", label: "Aadhaar (last 4)", placeholder: "9012", mono: true },
      { key: "passportNumber", label: "Passport no.", placeholder: "N1234567", secret: true, mono: true },
      { key: "passportExpiry", label: "Passport expiry", placeholder: "", type: "date" },
    ],
  },
  {
    title: "Payment",
    fields: [
      { key: "bankHolder", label: "Account holder", placeholder: "Name as on the account" },
      { key: "bankAccount", label: "Account no.", placeholder: "50100234567890", secret: true, mono: true },
      { key: "bankIfsc", label: "IFSC", placeholder: "HDFC0001234", mono: true },
      { key: "bankName", label: "Bank & branch", placeholder: "HDFC Bank, Indiranagar" },
      { key: "upiId", label: "UPI ID", placeholder: "name@okhdfcbank", mono: true },
    ],
  },
];
const mask = (f: Field, v: string) => (f.key === "aadhaarLast4" ? `XXXX XXXX ${v}` : f.secret ? `•••• ${v.slice(-4)}` : f.type === "date" ? fmtDay(v) : v);
const size = (n: number) => (n > 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} KB`);

/** A freelancer's or team member's KYC details and ID documents. Owners and Finance only; numbers stay hidden until shown. */
export function StaffDocuments({ who, name }: { who: StaffRef; name: string }) {
  const { details, files, error, save, upload, remove } = useStaff(who);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<StaffDetails>({});
  const [shown, setShown] = useState<Set<string>>(new Set());
  const [kind, setKind] = useState<StaffDoc["kind"]>("PAN card");
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<{ url: string; doc: StaffDoc }>();
  const picker = useRef<HTMLInputElement>(null);

  if (error) return <p className="t-meta m-0 text-ink-3">{error}</p>;
  if (!details) return <p className="t-meta m-0 text-ink-3">Loading…</p>;

  const open = async (doc: StaffDoc) => {
    try {
      setViewing({ url: await fileUrl(doc), doc });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const close = () => {
    if (viewing) URL.revokeObjectURL(viewing.url);
    setViewing(undefined);
  };

  return (
    <section className="flex flex-col gap-5">
      <div className="flex items-center gap-2">
        <h3 className="t-eyebrow m-0 flex-1 text-ink-3">Documents & payment details</h3>
        <span className="inline-flex items-center gap-1 fs-11 text-ink-3"><Lock size={11} strokeWidth={1.75} /> Owners & Finance only</span>
        {!editing && <Button size="sm" onClick={() => (setDraft(details), setEditing(true))}>Edit details</Button>}
      </div>

      {editing ? (
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            // Only what changed; "" clears a field.
            const patch = Object.fromEntries(GROUPS.flatMap((g) => g.fields).map((f) => [f.key, (draft[f.key] ?? "").trim()]).filter(([k, v]) => v !== (details[k as keyof StaffDetails] ?? "")));
            if (!Object.keys(patch).length || (await save(patch))) setEditing(false);
          }}
        >
          {GROUPS.map((g) => (
            <fieldset key={g.title} className="m-0 grid grid-cols-1 gap-2 border-0 p-0 sm:grid-cols-2">
              <legend className="t-meta mb-1.5 p-0 text-ink-2">{g.title}</legend>
              {g.fields.map((f) => (
                <label key={f.key} className="flex flex-col gap-1">
                  <span className="fs-11.5 text-ink-3">{f.label}</span>
                  <Input type={f.type} value={draft[f.key] ?? ""} placeholder={f.placeholder} onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })} className={f.mono ? "font-mono" : undefined} inputMode={f.key === "aadhaarLast4" || f.key === "bankAccount" ? "numeric" : undefined} maxLength={f.key === "aadhaarLast4" ? 4 : undefined} />
                </label>
              ))}
            </fieldset>
          ))}
          <p className="t-meta m-0 text-ink-3">For Aadhaar, keep only the last 4 digits and upload the masked Aadhaar from DigiLocker — the law doesn't allow businesses to store full Aadhaar numbers.</p>
          <span className="flex gap-2">
            <Button type="submit" variant="ink" size="sm">Save details</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>Cancel</Button>
          </span>
        </form>
      ) : (
        <div className="flex flex-col gap-4">
          {GROUPS.map((g) => (
            <dl key={g.title} className="m-0 flex flex-col">
              <dt className="t-meta mb-1 text-ink-2">{g.title}</dt>
              {g.fields.map((f) => {
                const v = details[f.key];
                const open = shown.has(f.key);
                return (
                  <dd key={f.key} className="m-0 flex min-h-[30px] items-center gap-2 border-b border-line">
                    <span className="w-[130px] shrink-0 fs-12 text-ink-3">{f.label}</span>
                    <span className={`min-w-0 flex-1 truncate fs-12.5 ${f.mono ? "font-mono" : ""} ${v ? "" : "text-ink-3"}`}>{v ? (open || !f.secret ? (f.type === "date" ? fmtDay(v) : v) : mask(f, v)) : "—"}</span>
                    {v && f.secret && (
                      <button type="button" aria-label={open ? `Hide ${f.label}` : `Show ${f.label}`} onClick={() => setShown((s) => { const n = new Set(s); if (open) n.delete(f.key); else n.add(f.key); return n; })} className="grid size-6 place-items-center rounded text-ink-3 hover:text-ink">
                        {open ? <EyeOff size={13} strokeWidth={1.5} /> : <Eye size={13} strokeWidth={1.5} />}
                      </button>
                    )}
                    {v && f.type !== "date" && f.key !== "aadhaarLast4" && (
                      <button type="button" aria-label={`Copy ${f.label}`} onClick={() => void navigator.clipboard.writeText(v).then(() => toast(`${f.label} copied`))} className="grid size-6 place-items-center rounded text-ink-3 hover:text-ink">
                        <Copy size={13} strokeWidth={1.5} />
                      </button>
                    )}
                  </dd>
                );
              })}
            </dl>
          ))}
        </div>
      )}

      <div>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="t-meta flex-1 text-ink-2">Files · {files.length}</span>
          <Select aria-label="Document type" value={kind} onChange={(e) => setKind(e.target.value as StaffDoc["kind"])} className="h-8 w-[170px]">
            {STAFF_DOC_KINDS.map((k) => <option key={k}>{k}</option>)}
          </Select>
          <Button size="sm" disabled={busy} onClick={() => picker.current?.click()}><Upload strokeWidth={1.5} /> {busy ? "Uploading…" : "Upload"}</Button>
          <input
            ref={picker}
            type="file"
            hidden
            accept="application/pdf,image/jpeg,image/png,image/webp"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              setBusy(true);
              await upload(kind, file);
              setBusy(false);
            }}
          />
        </div>
        {!files.length ? (
          <p className="t-meta m-0 text-ink-3">No documents yet. Upload {name}'s PAN card, masked Aadhaar, passport or a cancelled cheque — PDF or photo, up to 5 MB.</p>
        ) : (
          <ul className="m-0 list-none border-t border-line p-0">
            {files.map((d) => (
              <li key={d.id} className="flex items-center gap-2 border-b border-line py-1.5">
                <button type="button" onClick={() => void open(d)} className="flex min-w-0 flex-1 items-center gap-2.5 rounded py-1 text-left hover:bg-hover">
                  {d.type === "application/pdf" ? <FileText size={15} strokeWidth={1.5} className="shrink-0 text-risk" /> : <ImageIcon size={15} strokeWidth={1.5} className="shrink-0 text-signal" />}
                  <span className="min-w-0 flex-1 leading-tight">
                    <span className="t-dense block truncate font-medium">{d.kind}</span>
                    <span className="block truncate fs-11.5 text-ink-3">{d.name} · {size(d.bytes)} · {fmtDay(d.uploadedAt)}</span>
                  </span>
                </button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`Delete ${d.kind}`}
                  onClick={async () => {
                    const sure = await confirmDialog({ title: `Delete ${name}'s ${d.kind}?`, body: <p className="m-0">“{d.name}” is removed from the CRM. <b className="text-risk">This can't be undone.</b></p>, confirm: "Delete document" });
                    if (sure) await remove(d);
                  }}
                >
                  <Trash2 strokeWidth={1.5} />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <LinkViewer url={viewing?.url} label={viewing && `${name} · ${viewing.doc.kind}`} as={viewing?.doc.type === "application/pdf" ? "frame" : "image"} onClose={close} />
    </section>
  );
}
