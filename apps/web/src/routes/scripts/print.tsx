import { fmtDate, istDay } from "@pinnacle/shared";
import { Button } from "@pinnacle/ui";
import { ArrowLeft, Pencil, Printer, ScrollText } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { EmptyState } from "../../components/empty-state";
import { monthOf, useContentItems, type ContentItem } from "../../data/content";
import { approvedVersion, type Script } from "../../data/scripts";
import { useCrm, useWritesScripts } from "../../data/store";
import { api } from "../../lib/api";
import { PRINT_CSS } from "../invoices/print";

const written = (s: Script) => s.parts.some((p) => p.text);

/** One script on a clean page. The client's input and the discussion never print. */
function ScriptPage({ script: s, post }: { script: Script; post: ContentItem }) {
  const client = useCrm((x) => x.companies.find((c) => c.id === s.companyId)?.name);
  const ok = s.status === "approved" ? approvedVersion(s) : undefined;
  const last = s.versions.at(-1);
  const facts = [["Type", post.type], ["On camera", post.person], ["Shoot", post.shootDate && fmtDate(post.shootDate)], ["Publish", post.publishDate && fmtDate(post.publishDate)]].filter((x): x is [string, string] => !!x[1]);
  return (
    <article className="inv mx-auto mb-6 w-[210mm] max-w-full p-[14mm] shadow-pop break-after-page last:break-after-auto print:mb-0" aria-label={`Script: ${post.title}`}>
      <header className="bl flex items-start gap-6 border-b pb-5">
        <img src="/logo.png" alt="" className="h-20 w-auto object-contain" />
        <div className="ml-auto text-right">
          <p className="m-0 fs-16 font-semibold tracking-wide">SCRIPT</p>
          <p className="i3 m-0 mt-1 font-mono fs-11">{ok ? `Version ${ok.n}` : last ? `After version ${last.n}` : "First draft"}</p>
          {!ok && <p className="m-0 mt-1.5 inline-block rounded border border-current px-2 py-0.5 fs-11 font-semibold tracking-wider text-[#b42318]">DRAFT · NOT APPROVED</p>}
        </div>
      </header>
      <p className="i3 m-0 mt-6 fs-12">{client}</p>
      <h1 className="m-0 mt-1 fs-22 font-semibold break-words">{post.title}</h1>
      <dl className="m-0 mt-3 flex flex-wrap gap-x-8 gap-y-2 fs-11.5">
        {facts.map(([k, v]) => <div key={k}><dt className="i3">{k}</dt><dd className="m-0">{v}</dd></div>)}
      </dl>
      {s.parts.filter((p) => p.text).map((p) => (
        <section key={p.id} className="mt-7">
          <h2 className="i3 bl m-0 mb-2 border-b pb-1 fs-11 font-medium tracking-wider break-after-avoid uppercase">{p.label}</h2>
          <p className="m-0 fs-14 leading-relaxed break-words whitespace-pre-wrap">{p.text}</p>
        </section>
      ))}
      <footer className="bl i3 mt-10 border-t pt-3 fs-11">{ok?.decided ? `Approved by ${ok.decided.byName} on ${fmtDate(ok.decided.at)}` : `Draft as of ${fmtDate(istDay(new Date()))}`}</footer>
    </article>
  );
}

/** The page around it: Back, Print and, on paper, nothing. `title` becomes the PDF's file name. */
function PrintShell({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  const navigate = useNavigate();
  useEffect(() => {
    const before = document.title;
    document.title = title;
    return () => void (document.title = before);
  }, [title]);
  return (
    <div className="min-h-dvh bg-sunken py-6 print:bg-white print:py-0">
      <style>{PRINT_CSS}</style>
      <div className="mx-auto mb-4 flex w-[210mm] max-w-full flex-wrap items-center gap-2 px-4 print:hidden">
        <Button variant="ghost" size="sm" onClick={() => navigate(-1)}><ArrowLeft strokeWidth={1.5} /> Back</Button>
        <span className="t-meta text-ink-3">In the print dialog choose “Save as PDF”.</span>
        <span className="ml-auto flex gap-2">
          {actions}
          <Button variant="ink" size="sm" onClick={() => window.print()}><Printer strokeWidth={1.5} /> Print / Save as PDF</Button>
        </span>
      </div>
      {children}
    </div>
  );
}

/** Loads `path` once; undefined until it's here. */
function useLoaded<T>(path: string) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>();
  useEffect(() => {
    let live = true;
    api<T>(path).then((data) => live && setState({ path, data }), (e: Error) => live && setState({ path, error: e.message }));
    return () => void (live = false);
  }, [path]);
  return state?.path === path ? state : undefined;
}
const Nothing = ({ title, body }: { title: string; body: string }) => <div className="p-8"><EmptyState icon={ScrollText} title={title} body={body} action={<Button asChild><Link to="/">Go back</Link></Button>} /></div>;

export function ScriptPrintRoute() {
  const { id } = useParams();
  const writes = useWritesScripts();
  const post = useContentItems().find((c) => c.id === id);
  const client = useCrm((x) => x.companies.find((c) => c.id === post?.companyId)?.name);
  const loaded = useLoaded<Script>(`/scripts/${id}`);
  if (loaded?.error) return <Nothing title="No script to show" body={loaded.error} />;
  if (!loaded?.data || !post) return null;
  const s = loaded.data;
  return (
    <PrintShell title={`Script ${client ?? ""} ${post.title}`} actions={writes && <Button asChild size="sm"><Link to={`/scripts/${id}`}><Pencil strokeWidth={1.5} /> Edit script</Link></Button>}>
      {s.changing && <p role="status" className="t-dense mx-auto mb-4 w-[210mm] max-w-full rounded-control bg-warn-wash px-4 py-2 text-warn print:hidden">This is the approved script, but a new version is being written. Check with your project manager before you go further.</p>}
      {written(s) ? <ScriptPage script={s} post={post} /> : <Nothing title="Nothing written yet" body="Write the script first, then open the PDF." />}
    </PrintShell>
  );
}

/** Every script of one client's month, one after the other. */
export function MonthScriptsPrintRoute() {
  const [params] = useSearchParams();
  const companyId = params.get("client") ?? "", month = params.get("month") ?? "";
  const client = useCrm((x) => x.companies.find((c) => c.id === companyId)?.name);
  const posts = useContentItems().filter((c) => c.companyId === companyId && monthOf(c) === month).sort((a, b) => (a.publishDate ?? "9999").localeCompare(b.publishDate ?? "9999"));
  const loaded = useLoaded<Script[]>(`/scripts?companyId=${encodeURIComponent(companyId)}`);
  if (loaded?.error) return <Nothing title="Couldn't open the scripts" body={loaded.error} />;
  if (!loaded?.data) return null;
  const pages = posts.flatMap((post) => loaded.data!.filter((s) => s.id === post.id && written(s)).map((script) => ({ post, script })));
  if (!pages.length) return <Nothing title="No scripts this month" body="None of this month's posts has a script yet." />;
  return <PrintShell title={`Scripts ${client ?? ""} ${month}`}>{pages.map((p) => <ScriptPage key={p.post.id} {...p} />)}</PrintShell>;
}
