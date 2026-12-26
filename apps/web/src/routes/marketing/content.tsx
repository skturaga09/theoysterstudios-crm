import { COLUMN_TYPE_LABEL, type ColumnType, CONTENT_STATUS_LABEL, CONTENT_STATUSES, CONTENT_TYPES, fmtDate, fromDmy, istDay, toDmy, type ContentStatus } from "@pinnacle/shared";
import { Button, cn, Input, Segmented, Select, Sheet, Textarea, confirmClosed, textChoiceDialog, toast, Tooltip, confirmDialog } from "@pinnacle/ui";
import { CalendarDays, ChevronLeft, ChevronRight, Columns3, GripVertical, Pencil, Plus, Search, Table2, Trash2 } from "lucide-react";
import { useState, type ReactElement } from "react";
import { addContent, monthOf, removeContent, updateContent, useContentItems, type ContentItem } from "../../data/content";
import { useCrm } from "../../data/store";
import type { Company } from "../../data/types";
import { saveCompany } from "./index";
import { usePref } from "../../lib/hooks";
import { PreviewLink } from "../../components/task-links";
import { changesBetween, confirmChange } from "../../lib/confirm-change";

/** Each status's colour, used by the table, calendar and kanban alike. */
export const STATUS_STYLE: Record<ContentStatus, string> = {
  planning: "bg-sunken text-ink-2",
  shooting: "bg-signal-wash text-signal",
  editing: "bg-warn-wash text-warn",
  approval: "bg-[color-mix(in_srgb,#7c3aed_14%,transparent)] text-[#7c3aed]",
  correction: "bg-risk-wash text-risk",
  ready: "bg-ok-wash text-ok",
  published: "bg-ok text-white",
};
/** Each kind of post's colour, in all three views. */
const TYPE_STYLE: Record<string, string> = {
  Reel: "tint-[#e11d62]",
  Carousel: "tint-[#0284c7]",
  "Static post": "tint-[#0d9488]",
  Story: "tint-[#b7791f]",
  Video: "tint-[#4f46e5]",
  Other: "bg-sunken text-ink-2",
};
const SORTS = { order: "My order", title: "Title A–Z", shootDate: "Shoot date", publishDate: "Publish date", status: "Status" } as const;
type SortBy = keyof typeof SORTS;
const url = /^https?:\/\/\S+$/;

/** Shows a cell's whole text while the mouse is on it: long titles are cut off in the table. */
export function FullText({ text, children }: { text?: string; children: ReactElement<{ onFocus?: (e: React.FocusEvent) => void }> }) {
  return text ? <Tooltip content={text} className="max-w-[min(420px,90vw)] break-words whitespace-pre-wrap">{children}</Tooltip> : children;
}
/** On the cell inside FullText: hover only, so the old text doesn't hang over the cell while someone types in it. */
export const noTipOnFocus = (e: React.FocusEvent) => e.preventDefault();

/** What was typed into a column of this type, as it is saved; undefined when it doesn't fit. Empty always fits. */
export const readColumn = (type: ColumnType, raw: string): string | undefined => {
  const v = raw.trim();
  if (!v || type === "text") return v;
  if (type === "date") return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fromDmy(v);
  if (type === "number") return Number.isFinite(Number(v.replace(/,/g, ""))) ? v : undefined;
  return url.test(v) ? v : undefined;
};
const COLUMN_HELP: Record<ColumnType, string> = { text: "", date: "Type a date like 25/12/2026", number: "This column takes numbers only", link: "Paste a full link, starting https://" };

/** One post's value in one of the client's own columns, edited as the column's type. */
function ExtraField({ item: c, col, className, readOnly, ...rest }: { item: ContentItem; col: { id: string; label: string; type?: ColumnType }; className?: string; readOnly?: boolean; onKeyDown?: (e: React.KeyboardEvent<HTMLElement>) => void; "data-cell"?: string }) {
  const type = col.type ?? "text";
  const v = c.extra?.[col.id] ?? "";
  const shown = (x: string) => (type === "date" ? toDmy(x) || x : x) || "empty";
  const save = async (next: string) => {
    if (next === v || !(await confirmChange(c.title, [{ label: col.label, from: shown(v), to: shown(next) }]))) return;
    const { [col.id]: _, ...others } = c.extra ?? {};
    void updateContent(c.id, { extra: next ? { ...others, [col.id]: next } : others }, true);
  };
  const label = `${col.label} of ${c.title}`;
  // Text typed before the column became a date stays visible, as text, until it's changed to a date.
  if (type === "date" && (!v || readColumn("date", v) === v)) return <Input {...rest} type="date" aria-label={label} disabled={readOnly} value={v} onChange={(e) => void save(e.target.value)} className={cn(className, "font-mono")} />;
  return (
    <span className="flex items-center">
      <FullText text={v}>
        <Input {...rest} key={v} aria-label={label} readOnly={readOnly} inputMode={type === "number" ? "decimal" : undefined} placeholder={type === "link" ? "Paste link" : undefined} defaultValue={v} onFocus={noTipOnFocus} className={cn(className, type === "number" && "font-mono")} onBlur={(e) => {
          if (e.target.value.trim() === v) return;
          const next = readColumn(type, e.target.value);
          if (next === undefined) { e.target.value = v; return void toast(COLUMN_HELP[type]); }
          void save(next);
        }} />
      </FullText>
      {type === "link" && url.test(v) && <PreviewLink url={v} label={label} />}
    </span>
  );
}

/** Built-in columns of the content table, in their default order; the client's own columns follow. */
const BUILT_IN = ["title", "person", "type", "shootDate", "publishDate", "status", "driveUrl", "caption"] as const;
const BUILT_IN_LABEL: Record<(typeof BUILT_IN)[number], string> = { title: "Content title", person: "Doctor / person", type: "Type", shootDate: "Shoot date", publishDate: "Publish date", status: "Status", driveUrl: "Drive link", caption: "Caption" };
const monthName = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
const shiftMonth = (m: string, n: number) => {
  const d = new Date(`${m}-15T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
};
/** Manual order first (rows dragged into place), then by publish date. */
const byOrder = (a: ContentItem, b: ContentItem) => (a.position ?? 1e12) - (b.position ?? 1e12) || (a.publishDate ?? "9999").localeCompare(b.publishDate ?? "9999");
/** The chosen order; ties, and posts without that date, keep the manual order (undated last). */
const sorted = (items: ContentItem[], by: SortBy) => {
  const list = [...items].sort(byOrder);
  if (by === "order") return list;
  if (by === "title") return list.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
  if (by === "status") return list.sort((a, b) => CONTENT_STATUSES.indexOf(a.status) - CONTENT_STATUSES.indexOf(b.status));
  return list.sort((a, b) => (a[by] ?? "9999").localeCompare(b[by] ?? "9999"));
};

/**
 * A client's content calendar, one month's plan at a time (like a "Jeevaa November content" page): the same posts as
 * an editable table, a month calendar by publish date, and a kanban by status. Every view writes to the one list,
 * so a change in one shows in the others straight away.
 */
export function ContentCalendar({ companyId, canEdit, canDelete = canEdit }: { companyId: string; canEdit: boolean; canDelete?: boolean }) {
  const all = useContentItems();
  const company = useCrm((s) => s.companies.find((c) => c.id === companyId));
  const [view, setView] = usePref<"table" | "calendar" | "kanban">("content.view", "table");
  const [month, setMonth] = useState(istDay(new Date().toISOString()).slice(0, 7));
  const [query, setQuery] = useState("");
  const [type, setType] = useState("");
  const [status, setStatus] = useState("");
  const [picked, setPerson] = useState("");
  const [sort, setSort] = useState<SortBy>("order");
  const [openId, setOpenId] = useState<string>();
  const q = query.trim().toLowerCase();
  const mine = all.filter((c) => c.companyId === companyId);
  const people = [...new Set(mine.map((c) => c.person?.trim()).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b));
  const person = people.includes(picked) ? picked : ""; // someone from the client opened before
  const narrowed = !!(q || type || status || person);
  const showAll = () => { setQuery(""); setType(""); setStatus(""); setPerson(""); setSort("order"); };
  const matches = (c: ContentItem) => (!type || c.type === type) && (!status || c.status === status) && (!person || c.person?.trim() === person) && (!q || [c.title, c.person, c.caption, c.type, ...Object.values(c.extra ?? {})].some((x) => x?.toLowerCase().includes(q)));
  const plan = mine.filter((c) => monthOf(c) === month).sort(byOrder);
  const items = sorted(plan.filter(matches), sort);
  const open = all.find((c) => c.id === openId);
  const add = async (patch: Partial<ContentItem> = {}) => {
    const last = plan.at(-1)?.position;
    const saved = await addContent({ companyId, title: "New post", type: "Reel", status: "planning", month: patch.publishDate?.slice(0, 7) ?? month, ...(last !== undefined && { position: last + 10 }), ...patch });
    if (saved && view !== "table") setOpenId(saved.id);
    return saved;
  };
  /** From the New post buttons: in the table, the new row's title is selected, ready to type over. */
  const addAndShow = async () => {
    const at = plan.length;
    if (!(await add())) return;
    showAll(); // a new, empty post would be hidden by the filters
    if (view !== "table") return;
    window.setTimeout(() => {
      const cell = document.querySelector<HTMLInputElement>(`[data-cell="${at}:title"]`);
      cell?.scrollIntoView({ block: "center", behavior: "smooth" });
      cell?.focus();
      cell?.select();
    }, 60);
  };
  // Months that have posts, so the team can jump between plans.
  const months = [...new Set([...mine.map(monthOf), month])].sort();

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-control bg-sunken p-0.5">
          <Button size="icon-sm" variant="ghost" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft strokeWidth={1.5} /></Button>
          <Select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)} className="h-7 w-[230px] font-medium">
            {months.map((m) => <option key={m} value={m}>{company ? `${company.name.split(" ")[0]} · ` : ""}{monthName(m)}</option>)}
          </Select>
          <Button size="icon-sm" variant="ghost" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight strokeWidth={1.5} /></Button>
        </span>
        {canEdit && <Button variant="ink" size="sm" onClick={() => void addAndShow()}><Plus strokeWidth={1.5} /> New post</Button>}
        <label className="relative w-full max-w-[220px]">
          <Search size={14} strokeWidth={1.5} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <Input aria-label="Search content" placeholder="Search content" value={query} onChange={(e) => setQuery(e.target.value)} className="h-8 pl-8" />
        </label>
        <span className="t-meta text-ink-3">{narrowed && `${items.length} of `}{plan.length} {plan.length === 1 ? "post" : "posts"} in {monthName(month)}</span>
        <Segmented
          label="View"
          value={view}
          onChange={setView}
          className="ml-auto"
          options={[
            { value: "table", label: <><Table2 strokeWidth={1.5} />Table</> },
            { value: "calendar", label: <><CalendarDays strokeWidth={1.5} />Calendar</> },
            { value: "kanban", label: <><Columns3 strokeWidth={1.5} />Kanban</> },
          ]}
        />
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Select aria-label="Filter by type" value={type} onChange={(e) => setType(e.target.value)} className={cn("h-8 w-[130px]", TYPE_STYLE[type])}>
          <option value="">All types</option>
          {CONTENT_TYPES.map((t) => <option key={t}>{t}</option>)}
        </Select>
        <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className={cn("h-8 w-[160px]", status && STATUS_STYLE[status as ContentStatus])}>
          <option value="">All statuses</option>
          {CONTENT_STATUSES.map((st) => <option key={st} value={st}>{CONTENT_STATUS_LABEL[st]}</option>)}
        </Select>
        {people.length > 0 && (
          <Select aria-label="Filter by person" value={person} onChange={(e) => setPerson(e.target.value)} className="h-8 w-[170px]">
            <option value="">Everyone</option>
            {people.map((x) => <option key={x}>{x}</option>)}
          </Select>
        )}
        {view !== "calendar" && (
          <label className="flex items-center gap-2"><span className="t-meta text-ink-3">Sort by</span>
            <Select value={sort} onChange={(e) => setSort(e.target.value as SortBy)} className="h-8 w-[140px]">
              {Object.entries(SORTS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
          </label>
        )}
        {(narrowed || sort !== "order") && <Button size="sm" variant="ghost" onClick={showAll}>Clear</Button>}
      </div>

      {view === "table" ? (
        <ContentTable whole={!narrowed && sort === "order"} company={company} items={items} canEdit={canEdit} canDelete={canDelete} onOpen={setOpenId} onAdd={add} onNew={addAndShow} />
      ) : view === "calendar" ? (
        <ContentMonth items={mine.filter(matches)} month={month} setMonth={setMonth} onOpen={setOpenId} onAdd={canEdit ? (d) => void add({ publishDate: d }) : undefined} />
      ) : (
        <ContentKanban items={items} canEdit={canEdit} onOpen={setOpenId} />
      )}

      <Sheet open={!!open} onOpenChange={(o) => !o && setOpenId(undefined)} eyebrow={open ? `${open.type} · ${CONTENT_STATUS_LABEL[open.status]}` : ""} title={open?.title ?? ""}>
        {open && <ContentForm key={open.id} item={open} columns={company?.contentColumns ?? []} canEdit={canEdit} canDelete={canDelete} onDeleted={() => setOpenId(undefined)} />}
      </Sheet>
    </div>
  );
}

/* ---------- Table: edit in place, like a spreadsheet ---------- */

type Col = { key: string; label: string; custom?: { id: string; label: string; type?: ColumnType } };

/** `whole`: the full month in its own order. Rows can only be dragged, and Enter only adds a row, in that view. */
function ContentTable({ whole, company, items, canEdit, canDelete, onOpen, onAdd, onNew }: { whole: boolean; company?: Company; items: ContentItem[]; canEdit: boolean; canDelete: boolean; onOpen: (id: string) => void; onAdd: (patch?: Partial<ContentItem>) => Promise<ContentItem | undefined>; onNew: () => Promise<void> }) {
  const head = "px-2 py-2 text-left font-mono fs-10.5 font-normal tracking-wide text-ink-3 uppercase whitespace-nowrap";
  const cell = "h-8 w-full rounded-control border border-transparent bg-transparent px-2 fs-12.5 hover:border-line focus:border-line-2 focus:bg-surface focus:outline-none disabled:hover:border-transparent";
  const custom = company?.contentColumns ?? [];
  const known: Col[] = [...BUILT_IN.map((k) => ({ key: k, label: BUILT_IN_LABEL[k] })), ...custom.map((c) => ({ key: c.id, label: c.label, custom: c }))];
  const order = company?.contentOrder ?? [];
  const cols = [...order.map((k) => known.find((c) => c.key === k)).filter((c): c is Col => !!c), ...known.filter((c) => !order.includes(c.key))];
  const [dragRow, setDragRow] = useState<string>();
  const [dragCol, setDragCol] = useState<string>();
  const [overRow, setOverRow] = useState<string>();
  const [overCol, setOverCol] = useState<string>();

  /** Enter moves to the same column in the next row; on the last row it starts a new one. */
  const enter = async (e: React.KeyboardEvent<HTMLElement>, row: number, key: string) => {
    if (e.key !== "Enter" || e.shiftKey) return;
    e.preventDefault();
    (e.target as HTMLElement).blur();
    await confirmClosed(); // leaving the cell may have asked about its change
    const focus = (r: number) => window.setTimeout(() => document.querySelector<HTMLElement>(`[data-cell="${r}:${key}"]`)?.focus(), 60);
    if (row < items.length - 1) return focus(row + 1);
    if (canEdit && whole && (await onAdd())) focus(row + 1);
  };
  const text = (c: ContentItem, i: number, key: "title" | "person" | "caption", placeholder: string) => (
    <FullText text={c[key]}><input data-cell={`${i}:${key}`} key={`${c.id}-${key}-${c[key] ?? ""}`} aria-label={`${key} of ${c.title}`} readOnly={!canEdit} defaultValue={c[key] ?? ""} placeholder={placeholder} className={cell} onFocus={noTipOnFocus} onKeyDown={(e) => void enter(e, i, key)} onBlur={(e) => {
      const v = e.target.value.trim();
      if (key === "title" && !v) return void (e.target.value = c.title);
      if (v !== (c[key] ?? "")) updateContent(c.id, { [key]: v || undefined });
    }} /></FullText>
  );
  const render = (col: Col, c: ContentItem, i: number) => {
    if (col.custom) return <ExtraField data-cell={`${i}:${col.key}`} item={c} col={col.custom} readOnly={!canEdit} className={cell} onKeyDown={(e) => void enter(e, i, col.key)} />;
    switch (col.key) {
      case "title": return text(c, i, "title", "Title");
      case "person": return text(c, i, "person", "—");
      case "caption": return text(c, i, "caption", "Caption…");
      case "type":
        return <select data-cell={`${i}:type`} aria-label={`Type of ${c.title}`} disabled={!canEdit} value={c.type} onKeyDown={(e) => void enter(e, i, "type")} onChange={(e) => updateContent(c.id, { type: e.target.value })} className={cn("h-7 w-[120px] cursor-pointer rounded-full border-0 px-3 fs-12 font-medium", TYPE_STYLE[c.type])}>{CONTENT_TYPES.map((t) => <option key={t}>{t}</option>)}</select>;
      case "shootDate":
        return <Input type="date" aria-label={`Shoot date of ${c.title}`} disabled={!canEdit} value={c.shootDate ?? ""} onChange={(e) => updateContent(c.id, { shootDate: e.target.value || undefined })} className={cn(cell, "w-[140px] font-mono")} />;
      case "publishDate":
        return <Input type="date" aria-label={`Publish date of ${c.title}`} disabled={!canEdit} value={c.publishDate ?? ""} onChange={(e) => updateContent(c.id, { publishDate: e.target.value || undefined, ...(e.target.value && { month: e.target.value.slice(0, 7) }) })} className={cn(cell, "w-[140px] font-mono")} />;
      case "status":
        return <select data-cell={`${i}:status`} aria-label={`Status of ${c.title}`} disabled={!canEdit} value={c.status} onKeyDown={(e) => void enter(e, i, "status")} onChange={(e) => updateContent(c.id, { status: e.target.value as ContentStatus })} className={cn("h-7 w-[150px] cursor-pointer rounded-full border-0 px-3 fs-12 font-medium", STATUS_STYLE[c.status])}>{CONTENT_STATUSES.map((st) => <option key={st} value={st}>{CONTENT_STATUS_LABEL[st]}</option>)}</select>;
      case "driveUrl":
        return (
          <span className="flex items-center">
            <input data-cell={`${i}:driveUrl`} key={`${c.id}-d-${c.driveUrl ?? ""}`} aria-label={`Drive link of ${c.title}`} disabled={!canEdit} defaultValue={c.driveUrl ?? ""} placeholder="Paste link" className={cn(cell, "w-[130px]")} onKeyDown={(e) => void enter(e, i, "driveUrl")} onBlur={(e) => {
              const v = e.target.value.trim();
              if (v === (c.driveUrl ?? "")) return;
              if (v && !url.test(v)) return toast("Paste a full link, starting https://");
              updateContent(c.id, { driveUrl: v || undefined });
            }} />
            {c.driveUrl && <PreviewLink url={c.driveUrl} label={c.title} />}
          </span>
        );
    }
    return null;
  };

  /** Drop a dragged row before `target`: the month's rows are renumbered in their new order. */
  const moveRow = async (from: string, target: string) => {
    if (!(await confirmChange(items.find((c) => c.id === from)?.title ?? "this post", [{ label: "Place in the list" }]))) return;
    const ids = items.map((c) => c.id).filter((id) => id !== from);
    ids.splice(ids.indexOf(target), 0, from);
    ids.forEach((id, k) => items.find((c) => c.id === id)?.position !== (k + 1) * 10 && void updateContent(id, { position: (k + 1) * 10 }, true));
  };
  const moveCol = (from: string, target: string) => {
    if (!company) return;
    const keys = cols.map((c) => c.key).filter((k) => k !== from);
    keys.splice(keys.indexOf(target), 0, from);
    void saveCompany(company, { contentOrder: keys });
  };
  const addColumn = async () => {
    if (!company) return;
    if (custom.length >= 15) return toast("Up to 15 extra columns");
    const a = await textChoiceDialog({ title: "Add a column", label: "Column name", placeholder: "e.g. Platform, Hook, Music", choice: { label: "Type", value: "text", options: COLUMN_TYPE_LABEL }, hint: "It's added to every month of this client's content.", confirm: "Add column" });
    if (!a?.text) return;
    void saveCompany(company, { contentColumns: [...custom, { id: `col-${Date.now().toString(36)}`, label: a.text, type: a.choice as ColumnType }] }, true);
  };
  const editColumn = async (col: Col) => {
    if (!company || !col.custom) return;
    const was = col.custom.type ?? "text";
    const a = await textChoiceDialog({ title: `Edit “${col.label}”`, label: "Column name", value: col.label, choice: { label: "Type", value: was, options: COLUMN_TYPE_LABEL }, hint: "Changing the type keeps what's already typed. Clear the name to remove the column.", confirm: "Save" });
    if (!a || (a.text === col.label && a.choice === was)) return;
    const label = a.text;
    if (!label) {
      const sure = await confirmDialog({ title: `Remove the “${col.label}” column?`, body: "The column comes off every month of this client's content. What was typed in it stays saved, but out of sight.", confirm: "Remove column" });
      if (!sure) return;
    }
    if (label && !(await confirmChange(`${col.label} column`, [
      ...changesBetween({ name: col.label }, { name: label }),
      ...(a.choice === was ? [] : [{ label: "Type", from: COLUMN_TYPE_LABEL[was], to: COLUMN_TYPE_LABEL[a.choice as ColumnType] }]),
    ], "It changes for every month of this client's content."))) return;
    void saveCompany(company, { contentColumns: label ? custom.map((c) => (c.id === col.key ? { ...c, label, type: a.choice as ColumnType } : c)) : custom.filter((c) => c.id !== col.key) }, true);
  };

  return (
    <div className="overflow-x-auto rounded-[16px] border border-line bg-surface">
      <table className="w-full border-collapse" style={{ minWidth: 1320 + custom.length * 160 }}>
        <thead className="border-b border-line bg-sunken/50">
          <tr>
            <th className={cn(head, "w-6")}><span className="sr-only">Move</span></th>
            {cols.map((col) => (
              <th
                key={col.key}
                draggable={canDelete}
                onDragStart={(e) => { setDragCol(col.key); e.dataTransfer.effectAllowed = "move"; }}
                onDragOver={(e) => { if (dragCol) { e.preventDefault(); setOverCol(col.key); } }}
                onDrop={(e) => { e.preventDefault(); if (dragCol && dragCol !== col.key) moveCol(dragCol, col.key); setDragCol(undefined); setOverCol(undefined); }}
                onDragEnd={() => { setDragCol(undefined); setOverCol(undefined); }}
                title={canDelete ? "Drag to move this column" : undefined}
                className={cn(head, col.key === "title" && "min-w-[240px]", (col.key === "caption" || col.key === "person" || col.custom) && "min-w-[150px]", canDelete && "cursor-grab", overCol === col.key && dragCol && "shadow-[inset_2px_0_0_var(--signal)]")}
              >
                {col.custom && canDelete ? <button type="button" onClick={() => void editColumn(col)} className="uppercase hover:text-ink" title="Rename, change type or remove">{col.label}</button> : col.label}
              </th>
            ))}
            <th className={head}>
              {canDelete && company && <button type="button" onClick={() => void addColumn()} className="inline-flex items-center gap-1 normal-case text-ink-3 hover:text-ink" title="Add your own column"><Plus size={13} strokeWidth={1.5} /> Column</button>}
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((c, i) => (
            <tr
              key={c.id}
              onDragOver={(e) => { if (dragRow) { e.preventDefault(); setOverRow(c.id); } }}
              onDrop={(e) => { e.preventDefault(); if (dragRow && dragRow !== c.id) void moveRow(dragRow, c.id); setDragRow(undefined); setOverRow(undefined); }}
              className={cn("border-b border-line last:border-0 hover:bg-hover/50", dragRow === c.id && "opacity-40", overRow === c.id && dragRow && dragRow !== c.id && "shadow-[inset_0_2px_0_var(--signal)]")}
            >
              <td className="w-6 px-0.5">
                {canEdit && whole && (
                  <span draggable onDragStart={(e) => { setDragRow(c.id); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => { setDragRow(undefined); setOverRow(undefined); }} aria-label={`Drag ${c.title} to reorder`} title="Drag to reorder" className="grid h-8 w-5 cursor-grab place-items-center text-ink-3 hover:text-ink active:cursor-grabbing">
                    <GripVertical size={14} strokeWidth={1.5} />
                  </span>
                )}
              </td>
              {cols.map((col) => <td key={col.key} className="px-1 py-1">{render(col, c, i)}</td>)}
              <td className="px-1 py-1 whitespace-nowrap">
                <Button size="icon-sm" variant="ghost" aria-label={`Open ${c.title}`} onClick={() => onOpen(c.id)}><Pencil strokeWidth={1.5} /></Button>
                {canDelete && <Button size="icon-sm" variant="ghost" aria-label={`Delete ${c.title}`} onClick={async () => (await confirmPost(c.title)) && removeContent(c.id)}><Trash2 strokeWidth={1.5} /></Button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && (
        <button type="button" onClick={() => void onNew()} className="flex w-full items-center gap-2 px-4 py-2.5 text-left fs-12.5 text-ink-3 hover:bg-hover hover:text-ink">
          <Plus size={14} strokeWidth={1.5} /> New item
        </button>
      )}
      {!items.length && (!whole || !canEdit) && <p className="t-meta px-4 py-6 text-ink-3">{whole ? "Nothing planned for this month yet." : "No posts match these filters."}</p>}
    </div>
  );
}

/* ---------- Calendar: a month by publish date ---------- */

function ContentMonth({ items, month, setMonth, onOpen, onAdd }: { items: ContentItem[]; month: string; setMonth: (m: string) => void; onOpen: (id: string) => void; onAdd?: (day: string) => void }) {
  const today = istDay(new Date().toISOString());
  const first = new Date(`${month}-01T12:00:00Z`);
  const start = new Date(first);
  start.setUTCDate(1 - ((first.getUTCDay() + 6) % 7)); // weeks start on Monday
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getTime() + i * 86400_000).toISOString().slice(0, 10));
  const shift = (n: number) => {
    const d = new Date(first);
    d.setUTCMonth(d.getUTCMonth() + n);
    setMonth(d.toISOString().slice(0, 7));
  };
  const undated = items.filter((c) => !c.publishDate && monthOf(c) === month);
  return (
    <div className="rounded-[16px] border border-line bg-surface p-3">
      <div className="mb-3 flex items-center gap-2">
        <h3 className="t-sheet m-0 flex-1">{first.toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</h3>
        <Button size="sm" variant="ghost" onClick={() => setMonth(today.slice(0, 7))}>Today</Button>
        <Button size="icon-sm" variant="ghost" aria-label="Previous month" onClick={() => shift(-1)}><ChevronLeft strokeWidth={1.5} /></Button>
        <Button size="icon-sm" variant="ghost" aria-label="Next month" onClick={() => shift(1)}><ChevronRight strokeWidth={1.5} /></Button>
      </div>
      <div className="grid grid-cols-7 border-t border-l border-line">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="border-r border-b border-line px-2 py-1 font-mono fs-10.5 text-ink-3 uppercase">{d}</div>)}
        {days.map((d) => {
          const list = items.filter((c) => c.publishDate === d);
          return (
            <div key={d} className={cn("group flex min-h-[96px] flex-col gap-1 border-r border-b border-line p-1", !d.startsWith(month) && "bg-sunken/60")}>
              <span className="flex items-center">
                <span className={cn("grid size-6 place-items-center rounded-full font-mono fs-11", d === today ? "bg-signal text-white" : d.startsWith(month) ? "text-ink-2" : "text-ink-3")}>{Number(d.slice(8))}</span>
                {onAdd && <button aria-label={`New post on ${fmtDate(d)}`} onClick={() => onAdd(d)} className="ml-auto hidden size-5 place-items-center rounded text-ink-3 group-hover:grid hover:bg-hover hover:text-ink"><Plus size={12} strokeWidth={1.5} /></button>}
              </span>
              {list.map((c) => (
                <button key={c.id} onClick={() => onOpen(c.id)} title={`${c.title} · ${c.type} · ${CONTENT_STATUS_LABEL[c.status]}`} className={cn("flex items-center gap-1 rounded-[6px] px-1 py-0.5 text-left fs-11 font-medium", STATUS_STYLE[c.status])}>
                  <span className="shrink-0 rounded-[4px] bg-surface"><span className={cn("block rounded-[4px] px-1 fs-10", TYPE_STYLE[c.type])}>{c.type}</span></span>
                  <span className="truncate">{c.title}</span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
      {undated.length > 0 && (
        <p className="t-meta m-0 mt-3 flex flex-wrap items-center gap-1.5 text-ink-3">
          No publish date yet:
          {undated.map((c) => <button key={c.id} onClick={() => onOpen(c.id)} className={cn("rounded-full px-2 py-0.5 fs-11", STATUS_STYLE[c.status])}>{c.title}</button>)}
        </p>
      )}
    </div>
  );
}

/* ---------- Kanban: drag a post to change its status ---------- */

function ContentKanban({ items, canEdit, onOpen }: { items: ContentItem[]; canEdit: boolean; onOpen: (id: string) => void }) {
  const [over, setOver] = useState<ContentStatus>();
  return (
    <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-2 md:mx-0 md:px-0">
      {CONTENT_STATUSES.map((st) => {
        const list = items.filter((c) => c.status === st);
        return (
          <section
            key={st}
            aria-label={`${CONTENT_STATUS_LABEL[st]}: ${list.length}`}
            onDragOver={(e) => { if (!canEdit) return; e.preventDefault(); setOver(st); }}
            onDragLeave={() => setOver(undefined)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(undefined);
              const id = e.dataTransfer.getData("text/plain");
              if (id && items.find((c) => c.id === id)?.status !== st) {
                void updateContent(id, { status: st }).then((ok) => ok && toast(`Moved to ${CONTENT_STATUS_LABEL[st]}`));
              }
            }}
            className={cn("flex min-h-[320px] w-[220px] shrink-0 flex-col gap-2 rounded-[16px] bg-sunken p-2 transition-shadow md:w-auto md:flex-1", over === st && "shadow-[inset_0_0_0_1.5px_var(--signal)]")}
          >
            <header className="flex items-center gap-2 px-1.5 pt-1 pb-1">
              <span className={cn("rounded-full px-2 py-0.5 fs-11.5 font-medium", STATUS_STYLE[st])}>{CONTENT_STATUS_LABEL[st]}</span>
              <span className="font-mono fs-11 text-ink-3">{list.length}</span>
            </header>
            {list.map((c) => (
              <button
                key={c.id}
                draggable={canEdit}
                onDragStart={(e) => e.dataTransfer.setData("text/plain", c.id)}
                onClick={() => onOpen(c.id)}
                className={cn("rounded-[12px] bg-surface p-2.5 text-left shadow-rest transition-shadow hover:shadow-pop", canEdit && "cursor-grab active:cursor-grabbing")}
              >
                <span className="t-dense block font-medium">{c.title}</span>
                <span className="mt-1.5 flex flex-wrap items-center gap-1.5 fs-11 text-ink-3"><span className={cn("rounded-full px-2 py-0.5 font-medium", TYPE_STYLE[c.type])}>{c.type}</span>{[c.person, c.publishDate && fmtDate(c.publishDate)].filter(Boolean).join(" · ")}</span>
              </button>
            ))}
            {!list.length && <p className="m-0 rounded-[12px] border border-dashed border-line-2 px-2 py-4 text-center fs-11.5 text-ink-3">{canEdit ? "Drop here" : "Nothing"}</p>}
          </section>
        );
      })}
    </div>
  );
}

/* ---------- One post, every field ---------- */

function ContentForm({ item: c, columns, canEdit, canDelete, onDeleted }: { item: ContentItem; columns: { id: string; label: string; type?: ColumnType }[]; canEdit: boolean; canDelete: boolean; onDeleted: () => void }) {
  const field = "flex flex-col gap-1";
  const lab = "t-meta text-ink-3";
  return (
    <fieldset disabled={!canEdit} className="m-0 flex flex-col gap-4 border-0 p-0">
      <label className={field}><span className={lab}>Content title</span>
        <Input defaultValue={c.title} onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== c.title && updateContent(c.id, { title: e.target.value.trim() })} />
      </label>
      <div className="grid grid-cols-2 gap-3">
        <label className={field}><span className={lab}>Doctor / person</span>
          <Input defaultValue={c.person ?? ""} onBlur={(e) => e.target.value.trim() !== (c.person ?? "") && updateContent(c.id, { person: e.target.value.trim() || undefined })} />
        </label>
        <label className={field}><span className={lab}>Content type</span>
          <Select value={c.type} onChange={(e) => updateContent(c.id, { type: e.target.value })}>{CONTENT_TYPES.map((t) => <option key={t}>{t}</option>)}</Select>
        </label>
        <label className={field}><span className={lab}>Shoot date</span>
          <Input type="date" value={c.shootDate ?? ""} onChange={(e) => updateContent(c.id, { shootDate: e.target.value || undefined })} />
        </label>
        <label className={field}><span className={lab}>Publish date</span>
          <Input type="date" value={c.publishDate ?? ""} onChange={(e) => updateContent(c.id, { publishDate: e.target.value || undefined, ...(e.target.value && { month: e.target.value.slice(0, 7) }) })} />
        </label>
      </div>
      <label className={field}><span className={lab}>Status</span>
        <Select value={c.status} onChange={(e) => updateContent(c.id, { status: e.target.value as ContentStatus })}>{CONTENT_STATUSES.map((st) => <option key={st} value={st}>{CONTENT_STATUS_LABEL[st]}</option>)}</Select>
      </label>
      <label className={field}><span className={lab}>Material / Google Drive link</span>
        <span className="flex gap-2">
          <Input defaultValue={c.driveUrl ?? ""} placeholder="https://drive.google.com/…" onBlur={(e) => {
            const v = e.target.value.trim();
            if (v === (c.driveUrl ?? "")) return;
            if (v && !url.test(v)) return toast("Paste a full link, starting https://");
            updateContent(c.id, { driveUrl: v || undefined });
          }} />
          {c.driveUrl && <PreviewLink url={c.driveUrl} label={c.title} className="size-8" />}
        </span>
      </label>
      {columns.length > 0 && (
        <div className="grid grid-cols-2 gap-3">
          {columns.map((col) => (
            <label key={col.id} className={field}><span className={lab}>{col.label}</span>
              <ExtraField item={c} col={col} readOnly={!canEdit} />
            </label>
          ))}
        </div>
      )}
      <label className={field}><span className={lab}>Caption / content text</span>
        <Textarea rows={6} defaultValue={c.caption ?? ""} onBlur={(e) => e.target.value.trim() !== (c.caption ?? "") && updateContent(c.id, { caption: e.target.value.trim() || undefined })} />
      </label>
      {canDelete && (
        <Button variant="ghost" className="self-start text-risk" onClick={async () => {
          if (!(await confirmPost(c.title))) return;
          removeContent(c.id);
          onDeleted();
        }}>
          <Trash2 strokeWidth={1.5} /> Delete post
        </Button>
      )}
    </fieldset>
  );
}

/** Asks before a post leaves the content plan. */
const confirmPost = (title: string) =>
  confirmDialog({
    title: `Delete “${title}”?`,
    body: <p className="m-0">This removes the post from the content plan — its dates, status, caption and link go with it. <b className="text-risk">This can't be undone.</b></p>,
    confirm: "Delete post",
  });
