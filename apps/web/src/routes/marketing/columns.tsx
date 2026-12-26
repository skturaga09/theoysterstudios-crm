import {
  COLUMN_TYPE_LABEL, COLUMN_TYPES, COLUMNS_WITH_OPTIONS, DEFAULT_STATUS_OPTIONS, embedOf, isEmail, isLink, isTicked, readColumn, readFiles, renameOptions,
  splitList, toDmy, writeFiles, type Attachment, type ColumnType,
} from "@pinnacle/shared";
import { Button, Checkbox, cn, confirmDialog, Input, Menu, MenuContent, MenuItem, MenuTrigger, textDialog, toast, Tooltip } from "@pinnacle/ui";
import { AlignLeft, AtSign, Calendar, ChevronDown, CircleChevronDown, FileText, Hash, Link2, List, Loader, Mail, Paperclip, Pencil, Plus, SquareCheck, Trash2, Upload, Users, X, type LucideIcon } from "lucide-react";
import { useRef, useState, type ReactElement } from "react";
import { LinkViewer, PreviewLink } from "../../components/task-links";
import { updateContent, useContent, type ContentItem } from "../../data/content";
import { base64, openFile } from "../../data/staff";
import { assignable, useCrm } from "../../data/store";
import type { Company } from "../../data/types";
import { api } from "../../lib/api";
import { changesBetween, confirmChange } from "../../lib/confirm-change";
import { IS_DEMO } from "../../lib/demo";
import { saveCompany } from "./index";

export type Column = NonNullable<Company["contentColumns"]>[number];
const typeOf = (col: Column): ColumnType => col.type ?? "text";
const ICON: Record<ColumnType, LucideIcon> = {
  text: AlignLeft, number: Hash, select: CircleChevronDown, multi: List, status: Loader, date: Calendar, person: Users, files: Paperclip, checkbox: SquareCheck, link: Link2, email: AtSign,
};
const TINTS = ["tint-[#0284c7]", "tint-[#e11d62]", "tint-[#0d9488]", "tint-[#b7791f]", "tint-[#4f46e5]", "tint-[#7c3aed]", "tint-[#c2410c]", "tint-[#15803d]"];
/** An option's colour, by its place in the list; a status runs from grey through amber to green. */
const tintOf = (col: Column, option: string) => {
  const all = col.options ?? [], i = all.indexOf(option);
  if (i < 0) return "bg-sunken text-ink-2";
  if (typeOf(col) !== "status") return TINTS[i % TINTS.length]!;
  return i === 0 ? "bg-sunken text-ink-2" : i === all.length - 1 ? "bg-ok-wash text-ok" : "bg-warn-wash text-warn";
};

/** Shows a cell's whole text while the mouse is on it: long titles are cut off in the table. */
export function FullText({ text, children }: { text?: string; children: ReactElement<{ onFocus?: (e: React.FocusEvent) => void }> }) {
  return text ? <Tooltip content={text} className="max-w-[min(420px,90vw)] break-words whitespace-pre-wrap">{children}</Tooltip> : children;
}
/** On the cell inside FullText: hover only, so the old text doesn't hang over the cell while someone types in it. */
export const noTipOnFocus = (e: React.FocusEvent) => e.preventDefault();

/* ---------- One post's value in one of the client's own columns, edited as the column's type ---------- */

const HELP: Partial<Record<ColumnType, string>> = { date: "Type a date like 25/12/2026", number: "This column takes numbers only", link: "Paste a full link, starting https://", email: "Type a full email address, like name@clinic.com" };
type CellProps = { className?: string; readOnly?: boolean; onKeyDown?: (e: React.KeyboardEvent<HTMLElement>) => void; "data-cell"?: string };

export function ExtraField({ item: c, col, className, readOnly, ...rest }: { item: ContentItem; col: Column } & CellProps) {
  const people = useCrm((s) => s.members);
  const type = typeOf(col);
  const v = c.extra?.[col.id] ?? "";
  const label = `${col.label} of ${c.title}`;
  const shown = (x: string) => (type === "date" ? toDmy(x) || x : type === "checkbox" ? (isTicked(x) ? "Yes" : x || "No") : x) || "empty";
  const save = async (next: string) => {
    if (next !== v && (await confirmChange(c.title, [{ label: col.label, from: shown(v), to: shown(next) }]))) void updateContent(c.id, { extra: { [col.id]: next } }, true);
  };

  if (type === "files") return <FilesCell item={c} col={col} readOnly={readOnly} />;
  if (type === "multi") return <MultiCell col={col} value={v} label={label} readOnly={readOnly} data-cell={rest["data-cell"]} onSave={save} />;
  if (type === "checkbox") return <span className="flex h-8 items-center px-2"><Checkbox label={label} checked={isTicked(v)} disabled={readOnly} onCheckedChange={(on) => void save(on ? "Yes" : "")} /></span>;
  if (type === "select" || type === "status" || type === "person") {
    const options = type === "person" ? [...new Set(assignable(people).map((m) => m.name))] : (col.options ?? []);
    return (
      <select {...rest} aria-label={label} disabled={readOnly} value={v} onChange={(e) => void save(e.target.value)} className={cn("h-7 w-full max-w-[220px] min-w-[120px] cursor-pointer rounded-full border-0 px-3 fs-12 font-medium", !v ? "bg-transparent text-ink-3 hover:bg-sunken" : type === "person" ? "bg-sunken text-ink" : tintOf(col, v))}>
        <option value="">—</option>
        {/* An option taken off the list, or someone who left, still shows on the posts that have it. */}
        {(v && !options.includes(v) ? [v, ...options] : options).map((x) => <option key={x}>{x}</option>)}
      </select>
    );
  }
  // Text typed before the column became a date stays visible, as text, until it's changed to a date.
  if (type === "date" && (!v || readColumn("date", v) === v)) return <Input {...rest} type="date" aria-label={label} disabled={readOnly} value={v} onChange={(e) => void save(e.target.value)} className={cn(className, "font-mono")} />;
  return (
    <span className="flex items-center">
      <FullText text={v}>
        <Input {...rest} key={v} aria-label={label} readOnly={readOnly} inputMode={type === "number" ? "decimal" : type === "email" ? "email" : undefined} placeholder={type === "link" ? "Paste link" : type === "email" ? "name@…" : undefined} defaultValue={v} onFocus={noTipOnFocus} className={cn(className, type === "number" && "font-mono")} onBlur={(e) => {
          if (e.target.value.trim() === v) return;
          const next = readColumn(type, e.target.value);
          if (next === undefined) { e.target.value = v; return void toast(HELP[type] ?? "That doesn't fit this column"); }
          void save(next);
        }} />
      </FullText>
      {type === "link" && isLink(v) && <PreviewLink url={v} label={label} />}
      {type === "email" && isEmail(v) && <a href={`mailto:${v}`} aria-label={`Email ${v}`} title="Write an email" className="grid size-7 shrink-0 place-items-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"><Mail size={14} strokeWidth={1.5} /></a>}
    </span>
  );
}

/** Several options at once: tick them in the menu; they're saved together when it closes. */
function MultiCell({ col, value, label, readOnly, onSave, ...rest }: { col: Column; value: string; label: string; readOnly?: boolean; onSave: (next: string) => Promise<void>; "data-cell"?: string }) {
  const [picked, setPicked] = useState<string[]>();
  const saved = splitList(value);
  const all = [...new Set([...(col.options ?? []), ...saved])];
  const close = () => {
    const now = picked ?? saved;
    setPicked(undefined);
    if (now.length === saved.length && now.every((x) => saved.includes(x))) return;
    // After the menu has let go of the page, or the warning can't be clicked.
    window.setTimeout(() => void onSave(all.filter((x) => now.includes(x)).join(", ")));
  };
  const shown = picked ?? saved;
  return (
    <Menu open={!!picked} onOpenChange={(o) => (o ? setPicked(saved) : close())}>
      <MenuTrigger asChild>
        <button {...rest} type="button" disabled={readOnly} aria-label={`${label}: ${saved.join(", ") || "nothing chosen"}`} className="flex min-h-8 w-full flex-wrap items-center gap-1 rounded-control border border-transparent px-2 py-1 text-left enabled:hover:border-line">
          {shown.length ? shown.map((x) => <span key={x} className={cn("rounded-full px-2 py-0.5 fs-11.5 font-medium whitespace-nowrap", tintOf(col, x))}>{x}</span>) : <span className="fs-12.5 text-ink-3">—</span>}
        </button>
      </MenuTrigger>
      <MenuContent className="max-h-[320px] overflow-y-auto">
        {all.map((x) => <MenuItem key={x} checked={shown.includes(x)} onSelect={(e) => { e.preventDefault(); setPicked(shown.includes(x) ? shown.filter((y) => y !== x) : [...shown, x]); }}>{x}</MenuItem>)}
      </MenuContent>
    </Menu>
  );
}

/** Files kept in the CRM (PDFs and pictures) and links to bigger ones, opened inside the CRM. */
function FilesCell({ item: c, col, readOnly }: { item: ContentItem; col: Column; readOnly?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<{ url: string; name: string; as?: "image" | "frame" }>();
  const picker = useRef<HTMLInputElement>(null);
  const files = readFiles(c.extra?.[col.id] ?? "");
  /** Works on the latest list: an upload takes a moment, and the list may have changed meanwhile. */
  const change = (edit: (now: Attachment[]) => Attachment[]) => {
    const now = readFiles(useContent.getState().items.find((x) => x.id === c.id)?.extra?.[col.id] ?? "");
    return updateContent(c.id, { extra: { [col.id]: writeFiles(edit(now)) } }, true);
  };
  const room = () => (writeFiles(files).length < 1700 ? true : void toast("This cell is full — put the files in a Drive folder and paste its link"));
  const upload = async (file: File) => {
    if (file.size > 5_000_000) return void toast("That file is over 5 MB — put it on Google Drive and paste the link");
    if (IS_DEMO) return void toast("Uploads work once you're signed in");
    setBusy(true);
    try {
      const saved = await api<{ id: string; name: string }>(`/content/${c.id}/files`, { method: "POST", body: { kind: col.id, name: file.name.replace(/\s+/g, " ").slice(0, 120), data: await base64(file) } });
      await change((now) => [...now, { name: saved.name, file: saved.id }]);
    } catch (e) {
      toast(`Couldn't upload it — ${(e as Error).message}`);
    }
    setBusy(false);
  };
  const link = async () => {
    const v = (await textDialog({ title: "Add a link", label: "Link", placeholder: "https://drive.google.com/…", maxLength: 300, confirm: "Add link" }))?.trim();
    if (!v) return;
    if (!isLink(v)) return void toast("Paste a full link, starting https://");
    void change((now) => [...now, { name: v, url: v }]);
  };
  const open = async (f: Attachment) => {
    if (f.url) return setView({ url: f.url, name: nameOf(f) });
    if (!f.file) return;
    try {
      const { url, type } = await openFile(`/content/${c.id}/files/${f.file}`);
      setView({ url, name: f.name, as: type === "application/pdf" ? "frame" : "image" });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async (f: Attachment) => {
    if (!(await confirmDialog({ title: `Remove “${nameOf(f)}”?`, body: f.file ? <p className="m-0">The file is deleted from the CRM. <b className="text-risk">This can't be undone.</b></p> : "The link comes off this post. The file it points to isn't touched.", confirm: "Remove" }))) return;
    try {
      if (f.file && !IS_DEMO) await api(`/content/${c.id}/files/${f.file}`, { method: "DELETE", confirmed: "asked" });
      await change((now) => now.filter((x) => (f.file ? x.file !== f.file : x.name !== f.name)));
    } catch (e) {
      toast(`Couldn't remove it — ${(e as Error).message}`);
    }
  };
  return (
    <span className="flex min-h-8 flex-wrap items-center gap-1 px-1">
      {files.map((f, i) => (
        <span key={i} className="inline-flex max-w-[190px] items-center rounded-control bg-sunken fs-12">
          <button type="button" onClick={() => void open(f)} title={f.name} className="flex min-w-0 items-center gap-1 px-1.5 py-1 hover:underline">
            {f.url ? <Link2 size={12} strokeWidth={1.75} className="shrink-0 text-ink-3" /> : <FileText size={12} strokeWidth={1.75} className="shrink-0 text-ink-3" />}
            <span className="truncate">{nameOf(f)}</span>
          </button>
          {!readOnly && <button type="button" onClick={() => void remove(f)} aria-label={`Remove ${nameOf(f)}`} className="grid size-6 shrink-0 place-items-center text-ink-3 hover:text-risk"><X size={12} strokeWidth={1.75} /></button>}
        </span>
      ))}
      {!readOnly && (
        <Menu>
          <MenuTrigger asChild>
            <button type="button" disabled={busy} aria-label={`Add to ${col.label} of ${c.title}`} className="inline-flex h-7 items-center gap-1 rounded-control px-1.5 fs-12 text-ink-3 hover:bg-hover hover:text-ink"><Plus size={12} strokeWidth={1.75} /> {busy ? "Uploading…" : "Add"}</button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem onSelect={() => room() && picker.current?.click()}><Upload strokeWidth={1.5} /> Upload a PDF or picture</MenuItem>
            <MenuItem onSelect={() => room() && window.setTimeout(() => void link())}><Link2 strokeWidth={1.5} /> Paste a link (videos, Drive)</MenuItem>
          </MenuContent>
        </Menu>
      )}
      <input ref={picker} type="file" hidden accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (file) void upload(file);
      }} />
      <LinkViewer url={view?.url} label={view?.name} as={view?.as} onClose={() => { if (view?.as) URL.revokeObjectURL(view.url); setView(undefined); }} />
    </span>
  );
}
const nameOf = (f: Attachment) => (f.url ? (embedOf(f.url)?.source ?? new URL(f.url).hostname) : f.name);

/* ---------- The columns themselves: add, edit, delete ---------- */

const valuesOf = (companyId: string, colId: string) => useContent.getState().items.filter((x) => x.companyId === companyId && x.extra?.[colId]);

/** Takes a column off every month, after a warning. What was in it stays saved, so Undo brings it all back. */
export async function deleteColumn(company: Company, col: Column) {
  const n = valuesOf(company.id, col.id).length;
  const sure = await confirmDialog({
    title: `Delete the “${col.label}” column?`,
    body: <p className="m-0">It comes off every month of {company.name}'s content{n ? <>, with what's filled in on <b>{n} {n === 1 ? "post" : "posts"}</b></> : ". It's empty on every post"}. Only this client is affected.</p>,
    confirm: "Delete column",
  });
  if (!sure) return false;
  const latest = () => useCrm.getState().companies.find((x) => x.id === company.id) ?? company;
  const before = latest().contentColumns ?? [];
  const at = before.findIndex((x) => x.id === col.id);
  if (!(await saveCompany(latest(), { contentColumns: before.filter((x) => x.id !== col.id) }, true))) return false;
  toast(`${col.label} deleted`, {
    duration: 10_000,
    action: { label: "Undo", onClick: () => {
      const now = latest();
      const back = [...(now.contentColumns ?? [])];
      back.splice(at, 0, col);
      void saveCompany(now, { contentColumns: back }, true);
    } },
  });
  return true;
}

/** The menu beside a column's name. */
export function ColumnMenu({ company, col, onEdit }: { company: Company; col: Column; onEdit: () => void }) {
  return (
    <Menu>
      <MenuTrigger asChild>
        <button type="button" aria-label={`${col.label} column: edit or delete`} title="Edit or delete this column" className="inline-flex items-center gap-1 rounded-control px-1 py-0.5 uppercase hover:bg-hover hover:text-ink">
          {col.label} <ChevronDown size={13} strokeWidth={2} />
        </button>
      </MenuTrigger>
      <MenuContent>
        <MenuItem onSelect={() => onEdit()}><Pencil strokeWidth={1.5} /> Edit column</MenuItem>
        <MenuItem tone="risk" onSelect={() => window.setTimeout(() => void deleteColumn(company, col))}><Trash2 strokeWidth={1.5} /> Delete column</MenuItem>
      </MenuContent>
    </Menu>
  );
}

type Option = { was?: string; text: string };
const asOptions = (xs: string[], known = false): Option[] => xs.map((text) => ({ text, ...(known && { was: text }) }));

/** Name, type and options of a new column (no `col`) or an existing one. */
export function ColumnForm({ company, col, onDone }: { company: Company; col?: Column; onDone: () => void }) {
  const was = col && typeOf(col);
  const [label, setLabel] = useState(col?.label ?? "");
  const [type, setType] = useState<ColumnType>(was ?? "text");
  const [options, setOptions] = useState<Option[]>(asOptions(col?.options ?? [], true));
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const hasOptions = COLUMNS_WITH_OPTIONS.includes(type);

  /** A column that becomes a list starts with what's already typed in it. */
  const typed = () => (col ? [...new Set(valuesOf(company.id, col.id).flatMap((x) => splitList(x.extra![col.id]!)))].filter((x) => x.length <= 40).slice(0, 30) : []);
  const pick = (t: ColumnType) => {
    setType(t);
    setError(undefined);
    if (!COLUMNS_WITH_OPTIONS.includes(t) || (options.some((o) => o.text.trim()) && (t === "status") === (type === "status"))) return;
    if (t === was) return setOptions(asOptions(col?.options ?? [], true));
    const start = typed();
    setOptions(asOptions(start.length ? start : t === "status" ? DEFAULT_STATUS_OPTIONS : [""]));
  };
  const addOption = () => {
    if (options.length >= 30) return void toast("Up to 30 options");
    setOptions([...options, { text: "" }]);
    window.setTimeout(() => document.querySelector<HTMLInputElement>(`[data-option="${options.length}"]`)?.focus());
  };

  const submit = async () => {
    const name = label.trim();
    if (!name) return setError("Give the column a name");
    const list = [...new Set(options.flatMap((o) => splitList(o.text)))];
    if (hasOptions && !list.length) return setError("Add at least one option");
    if (list.length > 30 || list.some((x) => x.length > 40)) return setError("Up to 30 options, 40 letters each");
    const now = useCrm.getState().companies.find((x) => x.id === company.id) ?? company;
    const columns = now.contentColumns ?? [];
    const next: Column = { id: col?.id ?? `col-${Date.now().toString(36)}`, label: name, type, ...(hasOptions && { options: list }) };
    if (!col) {
      if (columns.length >= 15) return setError("Up to 15 extra columns");
      setBusy(true);
      if (await saveCompany(now, { contentColumns: [...columns, next] }, true)) { toast(`${name} added`); onDone(); }
      return setBusy(false);
    }
    const before = (hasOptions && col.options?.join(", ")) || "empty";
    const changes = [
      ...changesBetween({ name: col.label }, { name }),
      ...(type === was ? [] : [{ label: "Type", from: COLUMN_TYPE_LABEL[was!], to: COLUMN_TYPE_LABEL[type] }]),
      ...(hasOptions && list.join(", ") !== before ? [{ label: "Options", from: before, to: list.join(", ") }] : []),
    ];
    if (!changes.length) return onDone();
    if (!(await confirmChange(`${col.label} column`, changes, "It changes for every month of this client's content."))) return;
    setBusy(true);
    if (await saveCompany(now, { contentColumns: columns.map((x) => (x.id === col.id ? next : x)) }, true)) {
      // A renamed option is renamed on the posts that have it.
      const renames = Object.fromEntries(options.flatMap((o) => { const text = splitList(o.text)[0]; return o.was && text && text !== o.was ? [[o.was, text]] : []; }));
      if (hasOptions && Object.keys(renames).length) for (const x of valuesOf(company.id, col.id)) {
        const v = x.extra![col.id]!, to = renameOptions(type, v, renames);
        if (to !== v) void updateContent(x.id, { extra: { [col.id]: to } }, true);
      }
      toast(`${name} saved`);
      onDone();
    }
    setBusy(false);
  };

  const lab = "t-meta mb-1.5 block text-ink-3";
  return (
    <form className="flex flex-col gap-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label><span className={lab}>Column name</span>
        <Input autoFocus value={label} maxLength={40} placeholder="e.g. Platform, Hook, Music" onChange={(e) => setLabel(e.target.value)} />
      </label>
      <div>
        <span className={lab} id="column-type">Type</span>
        <div role="radiogroup" aria-labelledby="column-type" className="grid grid-cols-2 gap-1.5">
          {COLUMN_TYPES.map((t) => {
            const Icon = ICON[t];
            // Files are kept in their own way, so a column can't turn into or out of them.
            const no = !!was && t !== was && (t === "files" || was === "files");
            return (
              <button key={t} type="button" role="radio" aria-checked={type === t} disabled={no} onClick={() => pick(t)} className={cn("flex h-9 items-center gap-2.5 rounded-control border px-3 text-left t-dense disabled:cursor-not-allowed disabled:opacity-40", type === t ? "border-ink bg-sunken font-medium text-ink" : "border-line text-ink-2 enabled:hover:bg-hover")}>
                <Icon size={15} strokeWidth={1.75} className="shrink-0" /> {COLUMN_TYPE_LABEL[t]}
              </button>
            );
          })}
        </div>
        <p className="t-meta m-0 mt-2 text-ink-3">
          {type === "files" ? "PDFs and pictures up to 5 MB each. For videos, paste a Google Drive link." : type === "person" ? "Someone from your team in the CRM." : !col ? "It's added to every month of this client's content." : was === "files" ? "A Files & media column keeps its type." : "Changing the type keeps what's already filled in. For Files & media, add a new column."}
        </p>
      </div>
      {hasOptions && (
        <div>
          <span className={lab}>Options</span>
          <div className="flex flex-col gap-1.5">
            {options.map((o, i) => (
              <span key={i} className="flex items-center gap-1.5">
                <Input data-option={i} aria-label={`Option ${i + 1}`} value={o.text} maxLength={60} placeholder="e.g. Instagram" className="h-8" onChange={(e) => setOptions(options.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)))} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addOption(); } }} />
                <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove option ${o.text || i + 1}`} onClick={() => setOptions(options.filter((_, k) => k !== i))}><X strokeWidth={1.5} /></Button>
              </span>
            ))}
          </div>
          <Button type="button" size="sm" variant="ghost" className="mt-1.5" onClick={addOption}><Plus strokeWidth={1.5} /> Add an option</Button>
          {col && <p className="t-meta m-0 mt-1 text-ink-3">Renaming an option renames it on every post. Removing one leaves it on posts that already have it.</p>}
        </div>
      )}
      {error && <p role="alert" className="t-meta m-0 text-risk">{error}</p>}
      <div className="flex items-center gap-2">
        <Button type="submit" variant="ink" disabled={busy}>{busy ? "Saving…" : col ? "Save column" : "Add column"}</Button>
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        {col && <Button type="button" variant="ghost" className="ml-auto text-risk" onClick={async () => (await deleteColumn(company, col)) && onDone()}><Trash2 strokeWidth={1.5} /> Delete column</Button>}
      </div>
    </form>
  );
}
