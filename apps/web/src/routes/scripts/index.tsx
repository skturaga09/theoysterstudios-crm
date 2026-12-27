import { fmtDate, fmtTime, istDay, roleOf, SCRIPT_APPROVERS, SCRIPT_PREFS, SCRIPT_ROLES, type ScriptPart, type ScriptPrefs } from "@pinnacle/shared";
import { Button, Checkbox, cn, confirmDialog, Input, Textarea, toast } from "@pinnacle/ui";
import { ArrowLeft, Check, FileDown, MessageSquareWarning, Plus, Save, ScrollText, Send, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, Navigate, useBlocker, useParams } from "react-router";
import { tile } from "../../components/bento";
import { EmptyState } from "../../components/empty-state";
import { ScriptPill } from "../../components/script-link";
import { useContent, useContentItems } from "../../data/content";
import { showOnCalendar, type AiDraft, type Script } from "../../data/scripts";
import { ME_ID } from "../../data/seed";
import { useApprovesScripts, useCrm, useWritesScripts } from "../../data/store";
import { api, ApiError } from "../../lib/api";
import { confirmChange, type Change } from "../../lib/confirm-change";

const clean = (parts: ScriptPart[]) => parts.map((p) => ({ id: p.id, label: p.label.trim(), text: p.text.trim() }));
const same = (a: ScriptPart[], b: ScriptPart[]) => JSON.stringify(clean(a)) === JSON.stringify(clean(b));
const when = (at: string) => `${fmtDate(at)}, ${fmtTime(at)}`;
const isUrl = (v: string) => /^https?:\/\/\S+$/i.test(v);

/** One post's script: the client's input and what they always want beside the text, and its way to approval. */
export function ScriptRoute() {
  const { id = "" } = useParams();
  const writes = useWritesScripts();
  const post = useContentItems().find((c) => c.id === id);
  const ready = useContent((s) => s.loaded);
  const [script, setScript] = useState<Script>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!writes) return;
    setScript(undefined);
    api<Script>(`/scripts/${id}`).then(setScript, (e: Error) => setError(e.message));
  }, [id, writes]);
  if (!writes) return <Navigate to={`/scripts/${id}/print`} replace />;
  if (error || (ready && !post)) return <EmptyState icon={ScrollText} title="Script not found" body={error && error !== "Not found" ? error : "Its post may have been deleted, or it's a client you don't work on."} action={<Button asChild><Link to="/marketing">Marketing clients</Link></Button>} />;
  if (!script || !post) return null;
  return <ScriptDesk key={id} first={script} title={post.title} />;
}

function ScriptDesk({ first, title }: { first: Script; title: string }) {
  const id = first.id;
  const approves = useApprovesScripts();
  const post = useContentItems().find((c) => c.id === id);
  const client = useCrm((s) => s.companies.find((c) => c.id === first.companyId));
  const [script, setScript] = useState(first);
  const [parts, setParts] = useState(first.parts);
  /** A newer copy someone else saved while I was writing. */
  const [newer, setNewer] = useState<Script>();
  const [panel, setPanel] = useState<"send" | "changes" | "ai">();
  const [busy, setBusy] = useState(false);
  const dirty = !same(parts, script.parts);
  const { status } = script;

  /** Shows what the server has, but never replaces text I haven't saved. */
  const merge = (s: Script) => {
    if (s.rev < script.rev) return; // an older answer arriving late
    const next = { ...s, prefs: s.prefs ?? script.prefs, canDraft: s.canDraft ?? script.canDraft };
    if (s.rev !== script.rev) showOnCalendar(s);
    if (dirty && !same(s.parts, script.parts)) return setNewer(next);
    setNewer(undefined);
    setScript(next);
    if (!dirty) setParts(s.parts);
  };
  const take = (s: Script) => {
    setNewer(undefined);
    setScript((was) => ({ ...s, prefs: s.prefs ?? was.prefs, canDraft: s.canDraft ?? was.canDraft }));
    setParts(s.parts);
    showOnCalendar(s);
  };
  const latest = useRef(merge);
  useEffect(() => void (latest.current = merge));
  const refresh = () => api<Script>(`/scripts/${id}`).then((s) => latest.current(s));
  useEffect(() => {
    const read = () => { if (!document.hidden) refresh().catch(() => {}); };
    const every = window.setInterval(read, 20_000);
    window.addEventListener("focus", read);
    return () => { window.clearInterval(every); window.removeEventListener("focus", read); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Leaving with unsaved text asks first, inside the CRM and when closing the tab.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    void confirmDialog({ title: "Leave without saving?", body: "What you wrote since the last save will be lost.", confirm: "Leave" }).then((ok) => (ok ? blocker.proceed() : blocker.reset()));
  }, [blocker]);
  useEffect(() => {
    if (!dirty) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [dirty]);

  /** Runs a step on the server; if someone saved meanwhile, brings in their copy and says so. */
  const step = async (path: string, body: object, method: "POST" | "PUT" = "POST") => {
    setBusy(true);
    try {
      return await (method === "PUT" ? api<Script>(`/scripts/${id}${path}`, { method, body, confirmed: "asked" }) : api<Script>(`/scripts/${id}${path}`, { method, body }));
    } catch (e) {
      toast((e as Error).message);
      if (e instanceof ApiError && e.status === 409) await refresh().catch(() => {});
    } finally {
      setBusy(false);
    }
  };
  /** Saves what's on screen; undefined if cancelled or refused. */
  const save = async () => {
    if (newer) return void toast("Someone else changed this script. Choose which text to keep first.");
    if (!dirty) return script;
    const next = clean(parts);
    if (next.some((p) => !p.label)) return void toast("Name every part of the script");
    const changes: Change[] = [
      ...script.parts.filter((p) => p.text && !next.some((x) => x.id === p.id)).map((p) => ({ label: p.label, from: "Written", to: "Removed" })),
      ...next.flatMap((p) => {
        const was = script.parts.find((x) => x.id === p.id);
        if (was?.label !== p.label && was) return [{ label: "Part name", from: was.label, to: p.label }];
        return was?.text === p.text ? [] : [{ label: p.label }];
      }),
    ];
    // Writing into empty parts only adds; changing text that was there, or an approved script, asks.
    const adds = status !== "approved" && script.parts.every((p) => next.some((x) => x.id === p.id && x.label === p.label && (!p.text || x.text === p.text)));
    if (!adds && !(await confirmChange(title, changes, status === "approved" ? "This script is approved. Once changed it goes back to Draft and needs approving again. The editor keeps the approved version until then." : undefined))) return;
    const saved = await step("", { rev: script.rev, parts: next }, "PUT");
    if (saved) take(saved);
    return saved;
  };
  const approve = async () => {
    const s = await save();
    if (!s || !(await confirmDialog({ tone: "change", title: `Approve the script of “${title}”?`, body: <>This exact text becomes the approved version. The editor sees it, and changing it later needs a new approval.{script.ai && " Gemini drafted some of it, so make sure every fact is right."}{s.parts.some((p) => p.text.includes("[check:")) && <b className="text-risk"> It still has [check: …] notes to fill in.</b>}</>, confirm: "Approve script" }))) return;
    const done = await step("/decide", { rev: s.rev, decision: "approved" });
    if (done) { take(done); toast("Script approved"); }
  };
  const has = parts.some((p) => p.text.trim());

  return (
    <div className="flex flex-col gap-5">
      <Link to={`/marketing/${first.companyId}?tab=content`} className="t-meta inline-flex items-center gap-1 self-start text-ink-3 hover:text-ink-2"><ArrowLeft size={13} strokeWidth={1.5} /> {client?.name ?? "Client"} · Content calendar</Link>
      <header className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1 basis-[300px]">
          <div className="flex flex-wrap items-center gap-3"><h1 className="t-title m-0 font-semibold break-words">{title}</h1><ScriptPill status={status} /></div>
          <p className="t-meta m-0 mt-1.5 text-ink-2">{[post?.type, post?.person, post?.shootDate && `Shoot ${fmtDate(post.shootDate)}`, post?.publishDate && `Publish ${fmtDate(post.publishDate)}`].filter(Boolean).join(" · ")}</p>
        </div>
        <Button asChild><Link to={`/scripts/${id}/print`}><FileDown strokeWidth={1.5} /> View PDF</Link></Button>
      </header>

      {newer && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-[16px] bg-warn-wash px-4 py-3">
          <p className="t-dense m-0 flex-1 basis-[260px] text-ink"><b className="font-medium">{newer.edited?.byName ?? "Someone"} changed this script while you were writing.</b> Your text is still here and isn't saved.</p>
          <Button size="sm" onClick={async () => (await confirmDialog({ title: "Use their text?", body: "Your unsaved text is replaced by what they saved.", confirm: "Use theirs" })) && take(newer)}>Use theirs</Button>
          <Button size="sm" onClick={() => { setScript(newer); setNewer(undefined); showOnCalendar(newer); }}>Keep mine</Button>
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
        <section className={cn(tile, "flex flex-col gap-5")} aria-label="Script">
          {script.canDraft && panel !== "ai" && <Button size="sm" className="self-start" disabled={busy} onClick={() => setPanel("ai")}><Sparkles strokeWidth={1.5} /> {has ? "Improve with AI" : "Draft with AI"}</Button>}
          {script.canDraft && panel === "ai" && (
            <AiPanel id={id} parts={parts} onClose={() => setPanel(undefined)} onUse={(d) => {
              setParts((now) => now.map((p) => ({ ...p, text: d.parts.find((x) => x.id === p.id)?.text ?? p.text })));
              setScript((s) => ({ ...s, ai: d.ai }));
              setPanel(undefined);
              toast("Placed in the script. Check it, then save.");
            }} />
          )}
          {parts.map((p) => (
            <div key={p.id} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2">
                <Input aria-label="Part name" value={p.label} maxLength={60} onChange={(e) => setParts(parts.map((x) => (x.id === p.id ? { ...x, label: e.target.value } : x)))} className="h-7 max-w-[260px] border-transparent bg-transparent px-1.5 font-medium hover:border-line" />
                {parts.length > 1 && <Button size="icon-sm" variant="ghost" className="ml-auto text-ink-3" aria-label={`Remove ${p.label || "this part"}`} onClick={async () => {
                  if (p.text.trim() && !(await confirmDialog({ title: `Remove “${p.label}”?`, body: "Its text goes when you save the script.", confirm: "Remove part" }))) return;
                  setParts((all) => all.filter((x) => x.id !== p.id));
                }}><Trash2 strokeWidth={1.5} /></Button>}
              </div>
              <Textarea aria-label={p.label || "Part"} value={p.text} maxLength={10_000} onChange={(e) => setParts(parts.map((x) => (x.id === p.id ? { ...x, text: e.target.value } : x)))} className={cn("[field-sizing:content] fs-14 leading-relaxed", p.id === "body" && "min-h-[180px]")} />
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2">
            {parts.length < 15 && <Button size="sm" variant="ghost" onClick={() => setParts([...parts, { id: crypto.randomUUID(), label: "New part", text: "" }])}><Plus strokeWidth={1.5} /> Add part</Button>}
            <span className="t-meta ml-auto text-ink-3">{dirty ? "Not saved yet" : script.edited ? `Saved by ${script.edited.byName}, ${when(script.edited.at)}` : ""}{script.ai && ` · AI draft asked for by ${script.ai.byName}, ${when(script.ai.at)}`}</span>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <Button disabled={!dirty || busy} onClick={() => void save().then((s) => s && toast("Script saved"))}><Save strokeWidth={1.5} /> Save</Button>
            {status !== "approved" && <Button disabled={!has || busy} aria-expanded={panel === "send"} onClick={() => setPanel(panel === "send" ? undefined : "send")}><Send strokeWidth={1.5} /> Send for review</Button>}
            {approves && status === "review" && <Button disabled={busy} aria-expanded={panel === "changes"} onClick={() => setPanel(panel === "changes" ? undefined : "changes")}><MessageSquareWarning strokeWidth={1.5} /> Ask for changes</Button>}
            {approves && status !== "approved" && <Button variant="ink" disabled={!has || busy} onClick={() => void approve()}><Check strokeWidth={1.5} /> Approve</Button>}
          </div>
          {panel === "send" && status !== "approved" && (
            <SendPanel reviewers={script.reviewers ?? []} busy={busy} onSend={async (to) => {
              const s = await save();
              const done = s && (await step("/send", { rev: s.rev, to }));
              if (done) { take(done); setPanel(undefined); toast("Sent for review"); }
            }} />
          )}
          {panel === "changes" && status === "review" && (
            <form className="flex flex-col gap-2 rounded-[14px] bg-sunken p-3" onSubmit={async (e) => {
              e.preventDefault();
              const note = String(new FormData(e.currentTarget).get("note") ?? "").trim();
              if (!note) return toast("Say what should change");
              const s = await save();
              const done = s && (await step("/decide", { rev: s.rev, decision: "changes", note }));
              if (done) { take(done); setPanel(undefined); toast("Sent back for changes"); }
            }}>
              <label className="flex flex-col gap-1.5"><span className="fs-12.5 font-medium">What should change?</span><Textarea name="note" maxLength={2000} className="bg-surface" /></label>
              <Button type="submit" size="sm" variant="ink" disabled={busy} className="self-end">Send back</Button>
            </form>
          )}
        </section>

        <div className="flex flex-col gap-4">
          <Card title="Client's input"><Inputs script={script} approves={approves} onDone={merge} /></Card>
          <Card title={`What ${client?.name ?? "this client"} always wants`}><Prefs companyId={first.companyId} name={client?.name ?? "this client"} prefs={script.prefs ?? {}} onSaved={(prefs) => setScript((s) => ({ ...s, prefs }))} /></Card>
          <Card title={`Comments · ${script.comments?.length ?? 0}`}><Comments script={script} onDone={merge} /></Card>
          {script.versions.length > 0 && (
            <Card title="Versions">
              {script.versions.toReversed().map((v) => (
                <details key={v.n} className="border-b border-line py-2 last:border-0">
                  <summary className="t-dense cursor-pointer">
                    <b className="font-medium">Version {v.n}</b> <span className="text-ink-3">· {v.sent.byName}, {when(v.sent.at)}</span>
                    {v.decided && <span className={cn("block fs-12", v.decision === "approved" ? "text-ok" : "text-warn")}>{v.decision === "approved" ? "Approved" : "Changes asked"} by {v.decided.byName}, {when(v.decided.at)}</span>}
                  </summary>
                  {v.parts.filter((p) => p.text).map((p) => <div key={p.id} className="mt-2"><p className="m-0 fs-11.5 text-ink-3">{p.label}</p><p className="t-dense m-0 break-words whitespace-pre-wrap">{p.text}</p></div>)}
                </details>
              ))}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}

const Card = ({ title, children }: { title: string; children: ReactNode }) => <section className={tile}><h2 className="t-eyebrow m-0 mb-3 text-ink-3">{title}</h2>{children}</section>;

const ASKS = ["Make it shorter", "Use simpler words", "Make it warmer", "Give it a stronger hook"];
/** Asks Gemini for a draft and shows it beside the script. Nothing in the script changes until "Use this draft". */
function AiPanel({ id, parts, onUse, onClose }: { id: string; parts: ScriptPart[]; onUse: (d: AiDraft) => void; onClose: () => void }) {
  const [ask, setAsk] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<AiDraft>();
  const [hook, setHook] = useState(0);
  const has = parts.some((p) => p.text.trim());
  const hooks = draft ? [draft.parts.find((p) => p.id === "hook")?.text ?? "", ...draft.hooks].filter(Boolean) : [];
  const write = async () => {
    if (clean(parts).some((p) => !p.label)) return toast("Name every part of the script");
    setBusy(true);
    try {
      setDraft(await api<AiDraft>(`/scripts/${id}/draft`, { method: "POST", body: { parts: clean(parts), ask } }));
      setHook(0);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const use = async () => {
    const chosen = { ...draft!, parts: draft!.parts.map((p) => (p.id === "hook" ? { ...p, text: hooks[hook] ?? p.text } : p)) };
    const replaced = clean(parts).filter((p) => p.text && chosen.parts.some((x) => x.id === p.id && x.text !== p.text)).map((p) => p.label);
    if (replaced.length && !(await confirmDialog({ tone: "change", title: "Replace the text on screen?", body: `The draft replaces ${replaced.join(", ")}. Nothing is saved until you press Save.`, confirm: "Use this draft" }))) return;
    onUse(chosen);
  };
  return (
    <div className="flex flex-col gap-3 rounded-[14px] bg-sunken p-3">
      <label className="flex flex-col gap-1.5"><span className="fs-12.5 font-medium">{has ? "What should change?" : "Anything to add?"} <span className="font-normal text-ink-3">Optional</span></span>
        <Textarea value={ask} maxLength={500} onChange={(e) => setAsk(e.target.value)} placeholder={has ? "e.g. Make it shorter, and mention the free check-up" : "e.g. About 30 seconds, in Telugu with English words"} className="min-h-[56px] bg-surface" />
      </label>
      {has && <div className="flex flex-wrap gap-1.5">{ASKS.map((a) => <Button key={a} size="sm" aria-pressed={ask === a} onClick={() => setAsk(a)}>{a}</Button>)}</div>}
      <p className="t-meta m-0 text-ink-3">Sent to Google Gemini: this post, the text on screen, the client's name, input and preferences, and up to three of their approved scripts. Phone numbers and emails are taken out.</p>
      {draft && (
        <div aria-live="polite" className="flex flex-col gap-3 rounded-[12px] bg-surface p-3">
          {draft.parts.map((p) => (
            <div key={p.id}>
              <p className="m-0 fs-11.5 text-ink-3">{p.label}{p.id === "hook" && hooks.length > 1 && " · choose one"}</p>
              {p.id === "hook" && hooks.length > 1
                ? hooks.map((h, i) => <label key={i} className="t-dense mt-1 flex items-start gap-2"><input type="radio" name="hook" className="mt-1" checked={hook === i} onChange={() => setHook(i)} /><span className="break-words whitespace-pre-wrap">{h}</span></label>)
                : <p className="t-dense m-0 break-words whitespace-pre-wrap">{p.text}</p>}
            </div>
          ))}
          <p className="t-meta m-0 text-warn">Check every fact, above all health claims. [check: …] marks what's missing.</p>
        </div>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>{draft ? "Discard" : "Cancel"}</Button>
        <Button size="sm" variant={draft ? "outline" : "ink"} disabled={busy} onClick={() => void write()}>{busy ? "Writing…" : draft ? "Try again" : "Write a draft"}</Button>
        {draft && <Button size="sm" variant="ink" disabled={busy} onClick={() => void use()}>Use this draft</Button>}
      </div>
    </div>
  );
}

/** Who gets it: everyone who works on scripts, last time's reviewers ticked; else those who can approve. */
function SendPanel({ reviewers, busy, onSend }: { reviewers: string[]; busy: boolean; onSend: (to: string[]) => Promise<void> }) {
  const people = useCrm((s) => s.members).filter((m) => m.id !== ME_ID && SCRIPT_ROLES.includes(roleOf(m.role)));
  const canApprove = (id: string) => SCRIPT_APPROVERS.includes(roleOf(people.find((m) => m.id === id)?.role ?? "crew"));
  const [to, setTo] = useState(() => { const again = people.filter((m) => reviewers.includes(m.id)); return (again.length ? again : people.filter((m) => canApprove(m.id))).map((m) => m.id); });
  if (!people.length) return <p className="t-dense m-0 rounded-[14px] bg-sunken p-3 text-ink-2">Nobody else works on scripts yet. An admin can add a project manager or content strategist in Settings → Team &amp; access.</p>;
  return (
    <div className="flex flex-col gap-2 rounded-[14px] bg-sunken p-3">
      <span className="fs-12.5 font-medium">Who should review it?</span>
      {people.map((m) => (
        <label key={m.id} className="t-dense flex items-center gap-2">
          <Checkbox label={m.name} checked={to.includes(m.id)} onCheckedChange={(on) => setTo(on ? [...to, m.id] : to.filter((x) => x !== m.id))} />
          {m.name} <span className="text-ink-3">{canApprove(m.id) ? "can approve" : "can comment"}</span>
        </label>
      ))}
      <Button size="sm" variant="ink" className="self-end" disabled={!to.length || busy} onClick={() => void onSend(to)}>Send</Button>
    </div>
  );
}

/** Posts something new to the script, clears the form and shows the result. */
function useAdd(script: Script, onDone: (s: Script) => void) {
  const [busy, setBusy] = useState(false);
  const add = async (path: string, body: object) => {
    setBusy(true);
    try {
      onDone(await api<Script>(`/scripts/${script.id}${path}`, { method: "POST", body }));
      return true;
    } catch (e) {
      toast(`Couldn't save it — ${(e as Error).message}`);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, add };
}

function Inputs({ script, approves, onDone }: { script: Script; approves: boolean; onDone: (s: Script) => void }) {
  const { busy, add } = useAdd(script, onDone);
  const [adding, setAdding] = useState(false);
  const [givenOn, setGivenOn] = useState(istDay(new Date()));
  const inputs = (script.inputs ?? []).toSorted((a, b) => b.givenOn.localeCompare(a.givenOn) || b.at.localeCompare(a.at));
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const get = (k: string) => String(f.get(k) ?? "").trim();
    const links = get("links").split(/\s+/).filter(Boolean);
    if (!get("text")) return toast("Write what the client asked for");
    if (links.some((l) => !isUrl(l))) return toast("Paste full links, starting https://");
    if (await add("/inputs", { text: get("text"), links, givenBy: get("givenBy"), givenOn: givenOn || istDay(new Date()) })) setAdding(false);
  };
  return (
    <div className="flex flex-col gap-3">
      {!inputs.length && !adding && <p className="t-meta m-0 text-ink-3">Nothing noted yet. Add what the client said they want, so whoever writes the script has it here. It never prints.</p>}
      {inputs.map((n) => (
        <article key={n.id} className="border-b border-line pb-3 last:border-0 last:pb-0">
          <p className="m-0 flex items-center gap-2 fs-11.5 text-ink-3">
            <span className="flex-1">{n.givenBy || "The client"} · {fmtDate(n.givenOn)}<span> · noted by {n.byName}</span></span>
            {(approves || n.by === ME_ID) && <Button size="icon-sm" variant="ghost" aria-label="Delete this note" onClick={async () => {
              if (!(await confirmDialog({ title: "Delete this input?", body: <>What {n.givenBy || "the client"} asked for on {fmtDate(n.givenOn)} is removed from this script. <b className="text-risk">This can't be undone.</b></>, confirm: "Delete" }))) return;
              api<Script>(`/scripts/${script.id}/inputs/${n.id}`, { method: "DELETE", confirmed: "asked" }).then(onDone, (e: Error) => toast(`Couldn't delete — ${e.message}`));
            }}><Trash2 strokeWidth={1.5} /></Button>}
          </p>
          <p className="t-dense m-0 mt-1 break-words whitespace-pre-wrap">{n.text}</p>
          {n.links.map((l) => <a key={l} href={l} target="_blank" rel="noreferrer" className="t-dense block truncate text-signal hover:underline">{l}</a>)}
        </article>
      ))}
      {adding ? (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
          <Textarea name="text" aria-label="What the client wants" autoFocus maxLength={5000} placeholder="The story, the key message, who appears, what to say or avoid…" className="min-h-[110px]" />
          <Textarea name="links" aria-label="Reference links" placeholder="Reference links, one per line (optional)" className="min-h-[56px]" />
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1"><span className="fs-11.5 text-ink-3">Who said it</span><Input name="givenBy" maxLength={80} placeholder="e.g. Dr. Rao" /></label>
            <label className="flex flex-col gap-1"><span className="fs-11.5 text-ink-3">When</span><Input type="date" value={givenOn} onChange={(e) => setGivenOn(e.target.value)} className="font-mono" /></label>
          </div>
          <div className="flex justify-end gap-2"><Button type="button" size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button><Button type="submit" size="sm" variant="ink" disabled={busy}>Add input</Button></div>
        </form>
      ) : <Button size="sm" className="self-start" onClick={() => setAdding(true)}><Plus strokeWidth={1.5} /> Add input</Button>}
    </div>
  );
}

const PREF_HINT: Record<keyof typeof SCRIPT_PREFS, string> = { tone: "e.g. Warm and simple", language: "e.g. Telugu with English words", avoid: "e.g. No “guaranteed cure”", naming: "e.g. Dr. S. Rao, never Doctor Rao" };
/** Asked once per client, shown beside every one of their scripts. */
function Prefs({ companyId, name, prefs, onSaved }: { companyId: string; name: string; prefs: ScriptPrefs; onSaved: (p: ScriptPrefs) => void }) {
  const keys = Object.keys(SCRIPT_PREFS) as (keyof typeof SCRIPT_PREFS)[];
  const [draft, setDraft] = useState<ScriptPrefs>({});
  const changes = keys.filter((k) => draft[k] !== undefined && draft[k]!.trim() !== (prefs[k] ?? "")).map((k) => ({ label: SCRIPT_PREFS[k], from: prefs[k] || "empty", to: draft[k]!.trim() || "empty" }));
  return (
    <form className="flex flex-col gap-2.5" onSubmit={async (e) => {
      e.preventDefault();
      if (!(await confirmChange(name, changes, "It shows on every script of this client."))) return;
      try {
        onSaved(await api<ScriptPrefs>(`/script-prefs/${companyId}`, { method: "PUT", body: { ...prefs, ...draft }, confirmed: "asked" }));
        setDraft({});
        toast("Saved");
      } catch (err) {
        toast(`Couldn't save — ${(err as Error).message}`);
      }
    }}>
      {keys.map((k) => (
        <label key={k} className="grid grid-cols-[120px_minmax(0,1fr)] items-center gap-2 fs-12.5"><span className="text-ink-3">{SCRIPT_PREFS[k]}</span>
          <Input value={draft[k] ?? prefs[k] ?? ""} maxLength={500} placeholder={PREF_HINT[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} className="h-8" />
        </label>
      ))}
      {changes.length > 0 && <Button type="submit" size="sm" variant="ink" className="self-end">Save</Button>}
    </form>
  );
}

function Comments({ script, onDone }: { script: Script; onDone: (s: Script) => void }) {
  const { busy, add } = useAdd(script, onDone);
  const [text, setText] = useState("");
  return (
    <div className="flex flex-col gap-3">
      {(script.comments ?? []).map((c) => <div key={c.id}><p className="m-0 fs-11.5 text-ink-3"><b className="font-medium text-ink">{c.byName}</b> · {when(c.at)}</p><p className="t-dense m-0 break-words whitespace-pre-wrap">{c.text}</p></div>)}
      <form className="flex items-end gap-2" onSubmit={async (e) => { e.preventDefault(); if (text.trim() && (await add("/comments", { text }))) setText(""); }}>
        <Textarea aria-label="Comment" value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} placeholder="Write a comment" className="min-h-[40px] [field-sizing:content]" />
        <Button type="submit" size="sm" disabled={!text.trim() || busy}>Send</Button>
      </form>
    </div>
  );
}
