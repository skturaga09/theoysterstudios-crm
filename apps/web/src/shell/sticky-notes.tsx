import { fmtAgo, NOTE_COLORS, type NoteColor } from "@pinnacle/shared";
import { Button, cn, confirmDialog, Sheet, Textarea, toast } from "@pinnacle/ui";
import { Pencil, Pin, PinOff, StickyNote, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../lib/api";
import { changesBetween, confirmChange } from "../lib/confirm-change";
import { IS_DEMO } from "../lib/demo";

type Note = { id: string; text: string; color: NoteColor; pinned: boolean; createdAt: string };
type Draft = Pick<Note, "text" | "color">;

const HUE: Record<NoteColor, string> = { yellow: "#facc15", pink: "#f472b6", blue: "#38bdf8", green: "#4ade80", purple: "#a78bfa" };
const paper = (c: NoteColor) => ({ backgroundColor: `color-mix(in srgb, ${HUE[c]} 32%, var(--surface))` });

/** A person's own sticky notes, on every screen. Nobody else sees them, admins included. */
export function StickyNotes() {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<Note[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [draft, setDraft] = useState<Draft>({ text: "", color: "yellow" });
  const [editing, setEditing] = useState<{ id: string } & Draft>();
  const [busy, setBusy] = useState(false);

  const load = () => (IS_DEMO ? setState("ready") : void api<Note[]>("/notes").then((n) => { setNotes(n); setState("ready"); }, () => setState("failed")));
  /** Runs one save at a time; what was typed stays if it fails. */
  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    await work().catch((e: Error) => toast(`Couldn't save the note — ${e.message}`));
    setBusy(false);
  };
  const add = () => run(async () => {
    const text = draft.text.trim();
    if (!text) return void toast("Write something first");
    const note = IS_DEMO ? { ...draft, text, id: `n-${Date.now()}`, pinned: false, createdAt: new Date().toISOString() } : await api<Note>("/notes", { method: "POST", body: { ...draft, text } });
    setNotes((all) => [note, ...all]);
    setDraft({ text: "", color: draft.color });
  });
  const change = (n: Note, patch: Partial<Note>) => run(async () => {
    if (!(await confirmChange(n.text.length > 40 ? `${n.text.slice(0, 40)}…` : n.text, changesBetween(n, patch)))) return;
    if (!IS_DEMO) await api(`/notes/${n.id}`, { method: "PATCH", body: patch, confirmed: "asked" });
    setNotes((all) => all.map((x) => (x.id === n.id ? { ...x, ...patch } : x)));
    setEditing(undefined);
  });
  const remove = (n: Note) => run(async () => {
    if (!(await confirmDialog({ title: "Delete this note?", body: `“${n.text.length > 120 ? `${n.text.slice(0, 120)}…` : n.text}” is deleted for good.`, confirm: "Delete note" }))) return;
    if (!IS_DEMO) await api(`/notes/${n.id}`, { method: "DELETE", confirmed: "asked" });
    setNotes((all) => all.filter((x) => x.id !== n.id));
  });

  return (
    <>
      <Button variant="ghost" size="icon-sm" aria-label="My sticky notes" title="My sticky notes" onClick={() => { load(); setOpen(true); }}><StickyNote strokeWidth={1.5} /></Button>
      <Sheet open={open} onOpenChange={setOpen} eyebrow="Only you can see these" title="My notes">
        <form className="flex flex-col gap-2 rounded-card p-3" style={paper(draft.color)} onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <Textarea aria-label="New note" rows={3} maxLength={2000} placeholder="Write a note…" value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} className="bg-surface/60" />
          <span className="flex items-center gap-2">
            <Colors value={draft.color} onChange={(color) => setDraft({ ...draft, color })} />
            <Button type="submit" size="sm" variant="ink" className="ml-auto" disabled={busy || !draft.text.trim()}>Add note</Button>
          </span>
        </form>
        {state === "failed" && <p className="t-dense mt-4 text-risk">Couldn't load your notes. <button className="underline" onClick={load}>Try again</button></p>}
        {state === "ready" && !notes.length && <p className="t-dense mt-4 text-ink-3">No notes yet. Anything you add here stays with your login.</p>}
        <ul className="m-0 mt-4 grid list-none grid-cols-1 gap-3 p-0 sm:grid-cols-2">
          {[...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned)).map((n) => {
            const e = editing?.id === n.id ? editing : undefined;
            return (
              <li key={n.id} className={cn("flex flex-col gap-2 rounded-card p-3 shadow-rest", e && "sm:col-span-2")} style={paper(e?.color ?? n.color)}>
                {e ? (
                  <>
                    <Textarea autoFocus aria-label="Edit note" rows={5} maxLength={2000} value={e.text} onChange={(x) => setEditing({ ...e, text: x.target.value })} className="bg-surface/60" />
                    <span className="flex flex-wrap items-center gap-2">
                      <Colors value={e.color} onChange={(color) => setEditing({ ...e, color })} />
                      <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setEditing(undefined)}>Cancel</Button>
                      <Button size="sm" variant="ink" disabled={busy || !e.text.trim()} onClick={() => (e.text.trim() === n.text && e.color === n.color ? setEditing(undefined) : void change(n, { text: e.text.trim(), color: e.color }))}>Save</Button>
                    </span>
                  </>
                ) : (
                  <>
                    <p className="t-dense m-0 flex-1 break-words whitespace-pre-wrap text-ink">{n.text}</p>
                    <span className="flex items-center">
                      <span className="flex-1 fs-11 text-ink-2">{n.pinned && "Pinned · "}{fmtAgo(n.createdAt)}</span>
                      <Button size="icon-sm" variant="ghost" aria-label={n.pinned ? "Unpin note" : "Pin note to the top"} title={n.pinned ? "Unpin" : "Pin to the top"} onClick={() => void change(n, { pinned: !n.pinned })}>{n.pinned ? <PinOff strokeWidth={1.5} /> : <Pin strokeWidth={1.5} />}</Button>
                      <Button size="icon-sm" variant="ghost" aria-label="Edit note" title="Edit" onClick={() => setEditing({ id: n.id, text: n.text, color: n.color })}><Pencil strokeWidth={1.5} /></Button>
                      <Button size="icon-sm" variant="ghost" aria-label="Delete note" title="Delete" onClick={() => void remove(n)}><Trash2 strokeWidth={1.5} /></Button>
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </Sheet>
    </>
  );
}

function Colors({ value, onChange }: { value: NoteColor; onChange: (c: NoteColor) => void }) {
  return (
    <span className="flex gap-1.5" role="group" aria-label="Note colour">
      {NOTE_COLORS.map((c) => (
        <button key={c} type="button" aria-label={c} aria-pressed={c === value} title={c} onClick={() => onChange(c)} style={{ backgroundColor: HUE[c] }} className={cn("size-5 rounded-full border border-ink/15", c === value && "ring-2 ring-ink ring-offset-1 ring-offset-transparent")} />
      ))}
    </span>
  );
}
