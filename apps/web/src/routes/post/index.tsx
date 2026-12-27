import { istDay, POST_STATUS_LABEL, POST_STATUSES, roleOf, type ContentStatus } from "@pinnacle/shared";
import { Button, cn, confirmDialog, Input, Select, Sheet, textDialog, toast } from "@pinnacle/ui";
import { Clapperboard, Pencil, Plus, Search, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Navigate } from "react-router";
import { EmptyState } from "../../components/empty-state";
import { PageHeader } from "../../components/page-header";
import { ScriptLink } from "../../components/script-link";
import { PreviewLink } from "../../components/task-links";
import { addContent, refreshContent, scriptWarning, updateContent, useContentItems, type ContentItem } from "../../data/content";
import { useAccess, useCrm, useIsEditor } from "../../data/store";
import { useCreateAction } from "../../lib/hooks";
import { FullText, noTipOnFocus } from "../marketing/columns";
import { STATUS_STYLE } from "../marketing/content";
import { confirmChange } from "../../lib/confirm-change";

type LinkKey = "rawUrl" | "scriptUrl" | "referenceUrl" | "driveUrl";
const LINKS: { key: LinkKey; label: string }[] = [
  { key: "rawUrl", label: "Raw file" },
  { key: "scriptUrl", label: "Script" },
  { key: "referenceUrl", label: "Reference" },
  { key: "driveUrl", label: "Output" },
];
const isUrl = (v: string) => /^https?:\/\/\S+$/.test(v);
const shortDay = (d: string) => new Date(`${d}T12:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
/** "Shooting" is the content calendar's word; to the editing team that video is simply assigned. */
const postStatus = (s: ContentStatus): ContentStatus => (s === "shooting" ? "planning" : s);

/**
 * Post production: the editing team's list, in place of their Excel sheet. The videos are the same posts as on each
 * client's content calendar; one joins this list when it's given to an editor. Admins and project managers run it;
 * an editor sees only their own videos (the API sends nothing else) and changes only the status and the output.
 */
export function PostProductionRoute() {
  const editor = useIsEditor();
  const canRun = useAccess("projects") === "edit";
  const { companies, members } = useCrm();
  const videos = useContentItems().filter((c) => c.postNo);
  const [query, setQuery] = useState("");
  const [client, setClient] = useState("");
  const [who, setWho] = useState("");
  const [status, setStatus] = useState<ContentStatus | "">("");
  const [adding, setAdding] = useState(false);
  useCreateAction(canRun ? () => setAdding(true) : undefined);
  useEffect(() => {
    const read = () => !document.hidden && refreshContent();
    read();
    const every = window.setInterval(read, 60_000);
    window.addEventListener("focus", read);
    return () => { window.clearInterval(every); window.removeEventListener("focus", read); };
  }, []);
  if (!editor && !canRun) return <Navigate to="/" replace />;

  const today = istDay(new Date().toISOString());
  const open = (c: ContentItem) => c.status !== "published";
  const late = (c: ContentItem) => open(c) && !!c.deadline && c.deadline < today;
  const clientName = (c: ContentItem) => companies.find((x) => x.id === c.companyId)?.name ?? "Client";
  const editors = members.filter((m) => roleOf(m.role) === "editor");
  const editorName = (id?: string) => (id ? (members.find((m) => m.id === id)?.name ?? "Former teammate") : "No editor");
  /** "Ravi · 4 open, 1 late": how much each editor already has, to share work evenly. */
  const withLoad = (id: string) => {
    const mine = videos.filter((c) => c.editorId === id && open(c));
    const n = mine.filter(late).length;
    return `${editorName(id)} · ${mine.length} open${n ? `, ${n} late` : ""}`;
  };
  const q = query.trim().toLowerCase();
  // Open work first, the nearest deadline on top; uploaded videos last, newest first.
  const rows = videos
    .filter((c) => (!client || c.companyId === client) && (!who || (c.editorId ?? "none") === who) && (!status || postStatus(c.status) === status))
    .filter((c) => !q || [c.postNo, c.title, clientName(c), canRun ? editorName(c.editorId) : ""].some((x) => x?.toLowerCase().includes(q)))
    .sort((a, b) => Number(!open(a)) - Number(!open(b)) || (open(a) ? (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999") || a.postNo!.localeCompare(b.postNo!) : b.postNo!.localeCompare(a.postNo!)));

  const head = "px-1.5 py-2 text-left font-mono fs-10.5 font-normal tracking-wide text-ink-3 uppercase whitespace-nowrap";
  const cell = "h-8 rounded-control border border-transparent bg-transparent px-2 fs-12.5 hover:border-line focus:border-line-2 focus:bg-surface focus:outline-none";
  return (
    <>
      <PageHeader
        title="Post production"
        stats={[
          { label: "Total", value: videos.length },
          { label: "Active", value: videos.filter(open).length },
          { label: "Due today", value: videos.filter((c) => open(c) && c.deadline === today).length, tone: "signal" },
          { label: "Overdue", value: videos.filter(late).length, tone: videos.some(late) ? "risk" : undefined },
          { label: "For approval", value: videos.filter((c) => c.status === "approval").length },
          { label: "Uploaded", value: videos.filter((c) => !open(c)).length, tone: "ok" },
        ]}
        actions={canRun && <Button variant="ink" onClick={() => setAdding(true)}><Plus strokeWidth={1.5} /> Add video</Button>}
      />
      {!videos.length ? (
        <EmptyState
          icon={Clapperboard}
          title={editor ? "No videos given to you yet" : "No videos in post production yet"}
          body={editor ? "A video shows here as soon as an admin or project manager gives it to you." : "Add a video and choose its editor. It also shows on the client's content calendar."}
          action={canRun && <Button onClick={() => setAdding(true)}><Plus strokeWidth={1.5} /> Add video</Button>}
        />
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <label className="relative w-full max-w-[240px]">
              <Search size={14} strokeWidth={1.5} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
              <Input aria-label="Search videos" placeholder="Search videos" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8" />
            </label>
            <Select aria-label="Client" value={client} onChange={(e) => setClient(e.target.value)} className="w-[190px]">
              <option value="">All clients</option>
              {[...new Set(videos.map((c) => c.companyId))].map((id) => ({ id, name: companies.find((x) => x.id === id)?.name ?? "Client" })).sort((a, b) => a.name.localeCompare(b.name)).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            {canRun && (
              <Select aria-label="Editor" value={who} onChange={(e) => setWho(e.target.value)} className="w-[170px]">
                <option value="">All editors</option>
                {[...new Set([...editors.map((m) => m.id), ...videos.map((c) => c.editorId ?? "none")])].map((id) => <option key={id} value={id}>{id === "none" ? "No editor" : withLoad(id)}</option>)}
              </Select>
            )}
            <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value as ContentStatus | "")} className="w-[170px]">
              <option value="">Any status</option>
              {POST_STATUSES.map((s) => <option key={s} value={s}>{POST_STATUS_LABEL[s]}</option>)}
            </Select>
            <span className="t-meta text-ink-3">{rows.length} {rows.length === 1 ? "video" : "videos"}</span>
          </div>
          <div className="relative overflow-x-auto rounded-[16px] border border-line bg-surface">
            <table className="w-full min-w-[1060px] border-collapse">
              <thead className="border-b border-line bg-sunken/50">
                <tr>
                  {["ID", "Client", "Content title", ...(canRun ? ["Editor"] : []), "Assigned", "Deadline", "Status", ...LINKS.map((l) => l.label)].map((h) => <th key={h} className={cn(head, h === "Content title" && "min-w-[160px]")}>{h}</th>)}
                  {canRun && <th className={head}><span className="sr-only">Take off the list</span></th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id} className="border-b border-line last:border-0 hover:bg-hover/50">
                    <td className="px-1.5 py-1.5 font-mono fs-12 whitespace-nowrap text-ink-3">{c.postNo}</td>
                    <td className="max-w-[130px] truncate px-1.5 py-1.5 fs-12.5" title={clientName(c)}>{clientName(c)}</td>
                    <td className="px-1 py-1">
                      {canRun ? (
                        <FullText text={c.title}><input key={c.title} onFocus={noTipOnFocus} aria-label={`Title of ${c.postNo}`} defaultValue={c.title} className={cn(cell, "w-full font-medium")} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} onBlur={(e) => {
                          const v = e.target.value.trim();
                          if (!v) return void (e.target.value = c.title);
                          if (v !== c.title) updateContent(c.id, { title: v });
                        }} /></FullText>
                      ) : <span className="px-1 fs-13 font-medium">{c.title}</span>}
                    </td>
                    {canRun && (
                      <td className="px-1 py-1">
                        <select aria-label={`Editor of ${c.title}`} value={c.editorId ?? ""} onChange={(e) => updateContent(c.id, { editorId: e.target.value || undefined })} className={cn(cell, "w-[104px]", !c.editorId && "text-warn")}>
                          <option value="">No editor</option>
                          {c.editorId && !editors.some((m) => m.id === c.editorId) && <option value={c.editorId}>{editorName(c.editorId)}</option>}
                          {/* The closed cell shows the chosen option, so the current editor stays a plain name. */}
                          {editors.map((m) => <option key={m.id} value={m.id}>{m.id === c.editorId ? m.name : withLoad(m.id)}</option>)}
                        </select>
                      </td>
                    )}
                    <td className="px-1.5 py-1.5 font-mono fs-12 whitespace-nowrap text-ink-2">{c.assignedAt ? shortDay(c.assignedAt) : "—"}</td>
                    <td className="px-1 py-1">
                      {canRun
                        ? <Input type="date" aria-label={`Deadline of ${c.title}`} value={c.deadline ?? ""} onChange={(e) => updateContent(c.id, { deadline: e.target.value || undefined })} className={cn(cell, "w-[138px] font-mono", late(c) && "text-risk")} />
                        : <span className={cn("px-1 font-mono fs-12 whitespace-nowrap", late(c) ? "font-medium text-risk" : "text-ink-2")}>{c.deadline ? `${shortDay(c.deadline)}${late(c) ? " · late" : ""}` : "—"}</span>}
                    </td>
                    <td className="px-1 py-1">
                      <select aria-label={`Status of ${c.title}`} value={postStatus(c.status)} onChange={async (e) => { const status = e.target.value as ContentStatus; if (await confirmChange(c.title, [{ label: "Status", from: POST_STATUS_LABEL[c.status], to: POST_STATUS_LABEL[status] }], scriptWarning(c, { status }))) void updateContent(c.id, { status }, true); }} className={cn("h-7 w-[150px] cursor-pointer rounded-full border-0 px-3 fs-12 font-medium", STATUS_STYLE[postStatus(c.status)])}>
                        {POST_STATUSES.map((s) => <option key={s} value={s}>{POST_STATUS_LABEL[s]}</option>)}
                      </select>
                    </td>
                    {LINKS.map((l) => (
                      <td key={l.key} className="px-1 py-1">
                        {/* The script written in the CRM, else a link to one kept elsewhere. */}
                        {l.key === "scriptUrl" && (canRun ? c.scriptStatus : c.scriptOk) ? <ScriptLink item={c} /> : <LinkCell item={c} field={l.key} label={l.label} canEdit={canRun || l.key === "driveUrl"} />}
                      </td>
                    ))}
                    {canRun && (
                      <td className="px-1 py-1">
                        <Button size="icon-sm" variant="ghost" aria-label={`Take ${c.title} off this list`} title="Take off this list" onClick={async () => {
                          const sure = await confirmDialog({ title: `Take “${c.title}” off Post production?`, body: "Its PP number, editor and deadline are cleared and the editor stops seeing it. The post itself stays on the client's content calendar.", confirm: "Take off the list" });
                          if (sure) void updateContent(c.id, { postNo: undefined, editorId: undefined, deadline: undefined }, true);
                        }}><X strokeWidth={1.5} /></Button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && <p className="t-meta px-4 py-6 text-ink-3">No videos match these filters.</p>}
          </div>
        </>
      )}
      {canRun && (
        <Sheet
          open={adding}
          onOpenChange={setAdding}
          title="Add a video"
          footer={<div className="flex justify-end gap-2"><Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button><Button type="submit" form="post-form" variant="ink" disabled={!editors.length}>Add video</Button></div>}
        >
          {adding && <AddVideo editors={editors.map((m) => ({ id: m.id, label: withLoad(m.id) }))} onDone={() => setAdding(false)} />}
        </Sheet>
      )}
    </>
  );
}

/** A link in the table: preview it here (the viewer also opens it in a new tab) and, if it's theirs to change, add or replace it. */
function LinkCell({ item: c, field, label, canEdit }: { item: ContentItem; field: LinkKey; label: string; canEdit: boolean }) {
  const url = c[field];
  const change = async () => {
    const v = (await textDialog({ title: `${label} link`, label: "Link", value: url ?? "", placeholder: "https://drive.google.com/…", maxLength: 2000, hint: url ? "Clear it to remove the link." : `For “${c.title}”.`, confirm: "Save" }))?.trim();
    if (v === undefined || v === (url ?? "")) return;
    if (v && !isUrl(v)) return void toast("Paste a full link, starting https://");
    if (!v && !(await confirmDialog({ title: `Remove the ${label.toLowerCase()} link?`, body: `It comes off “${c.title}”. The file itself isn't touched.`, confirm: "Remove link" }))) return;
    void updateContent(c.id, { [field]: v || undefined }, !v); // removing it has asked already
  };
  if (!url) return canEdit ? <Button size="icon-sm" variant="ghost" className="text-ink-3" aria-label={`Add ${label.toLowerCase()} link to ${c.title}`} title="Add link" onClick={() => void change()}><Plus strokeWidth={1.5} /></Button> : <span className="px-1.5 text-ink-3">—</span>;
  return (
    <span className="flex items-center">
      <PreviewLink url={url} label={`${label} · ${c.title}`} />
      {canEdit && <button type="button" onClick={() => void change()} aria-label={`Change ${label.toLowerCase()} link of ${c.title}`} title="Change" className="grid size-7 place-items-center rounded-control text-ink-3 hover:bg-hover hover:text-ink"><Pencil size={13} strokeWidth={1.5} /></button>}
    </span>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="flex flex-col gap-1.5"><span className="fs-12.5 font-medium">{label}</span>{children}</label>;

/** Give a video to an editor: one already planned on the client's content calendar, or a new one. */
function AddVideo({ editors, onDone }: { editors: { id: string; label: string }[]; onDone: () => void }) {
  const companies = useCrm((s) => s.companies);
  const all = useContentItems();
  const [companyId, setCompanyId] = useState("");
  const [postId, setPostId] = useState("");
  const [title, setTitle] = useState("");
  const [editorId, setEditorId] = useState(editors.length === 1 ? editors[0]!.id : "");
  const [deadline, setDeadline] = useState("");
  const [links, setLinks] = useState({ rawUrl: "", scriptUrl: "", referenceUrl: "" });
  const [error, setError] = useState("");
  const planned = all.filter((c) => c.companyId === companyId && !c.postNo && c.status !== "published").sort((a, b) => a.title.localeCompare(b.title));
  const byName = [...companies].sort((a, b) => a.name.localeCompare(b.name));
  if (!editors.length) return <p className="t-body m-0 text-ink-2">Nobody has the Editor role yet. Add them in Settings → Team &amp; access, then give them videos here.</p>;
  return (
    <form
      id="post-form"
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!companyId) return setError("Choose the client");
        if (!postId && !title.trim()) return setError("Give the video a title");
        if (!editorId) return setError("Choose the editor");
        const given = Object.fromEntries(Object.entries(links).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
        if (Object.values(given).some((v) => !isUrl(v as string))) return setError("Paste full links, starting https://");
        const patch = { editorId, ...(deadline && { deadline }), ...given };
        if (postId) { if (!(await updateContent(postId, patch))) return; }
        else void addContent({ companyId, title: title.trim(), type: "Reel", status: "planning", month: istDay(new Date().toISOString()).slice(0, 7), ...patch });
        onDone();
      }}
    >
      <Field label="Client">
        <Select value={companyId} onChange={(e) => { setCompanyId(e.target.value); setPostId(""); }}>
          <option value="">Choose a client</option>
          <optgroup label="Marketing">{byName.filter((c) => c.business === "marketing").map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
          <optgroup label="Photography">{byName.filter((c) => c.business !== "marketing").map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</optgroup>
        </Select>
      </Field>
      {planned.length > 0 && (
        <Field label="Video">
          <Select value={postId} onChange={(e) => setPostId(e.target.value)}>
            <option value="">A new video</option>
            <optgroup label="Already on the content calendar">{planned.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</optgroup>
          </Select>
        </Field>
      )}
      {!postId && <Field label="Content title"><Input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. One symptom, three possibilities" /></Field>}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Editor">
          <Select value={editorId} onChange={(e) => setEditorId(e.target.value)}>
            <option value="">Choose an editor</option>
            {editors.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </Select>
        </Field>
        <Field label="Deadline"><Input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} className="font-mono" /></Field>
      </div>
      {LINKS.filter((l) => l.key !== "driveUrl").map((l) => (
        <Field key={l.key} label={`${l.label} link (optional)`}>
          <Input value={links[l.key as keyof typeof links]} onChange={(e) => setLinks({ ...links, [l.key]: e.target.value })} placeholder="https://drive.google.com/…" />
        </Field>
      ))}
      {error && <p role="alert" className="t-meta m-0 text-risk">{error}</p>}
    </form>
  );
}
