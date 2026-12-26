import { accessOf } from "@pinnacle/shared";
import { Navigate } from "react-router";
import { fmtAgo, fmtDay, fmtEyebrow, greeting, type Health } from "@pinnacle/shared";
import { Avatar, ChannelChip, Checkbox, cn, HealthDot, Ledger, MoneyText, Pill, rise, StrikeText, Table, TBody, TD, TH, THead, TR, type LedgerCell } from "@pinnacle/ui";
import { ArrowRight, Waypoints } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo } from "react";
import { Link, useNavigate } from "react-router";
import { DealStage } from "../../components/deal/deal-stage";
import { EmptyState } from "../../components/empty-state";
import { closingThisMonth, countWord, invoiceStatus, invoiceTotals, pipelineMetrics, plural, sum, taskGroup } from "../../data/derive";
import { ME_ID } from "../../data/seed";
import { memberName, useAccess, useCrm, useIsMarketer, useIsPm, useMe } from "../../data/store";
import { useContentItems } from "../../data/content";
import { PaymentsDue } from "../../components/payments-due";
import type { Conversation } from "../../data/types";
import { IS_DEMO } from "../../lib/demo";
import { useOncePerSession } from "../../lib/hooks";
import { useUi } from "../../lib/ui-store";
import { LeadFlow } from "./lead-flow";
import { NextUp, ThisWeek, TodayRail } from "./briefing";
import { tile } from "../../components/bento";
import { ClientPhoto } from "../../components/client-photo";
import { EditTask } from "../../components/edit-task";
import { NAV } from "../../shell/nav";

/** Sparkline that ends at the live value. */
const trend = (v: number, shape: number[]) => [...shape.map((k) => k * v), v];
const istTime = (d: Date | string) =>
  new Date(d).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

const INTENT_LABEL = { quote: "Quote", meeting: "Meeting", question: "Question", other: "Other" } as const;

function useSummary() {
  const convs = useCrm((s) => s.conversations);
  const deals = useCrm((s) => s.deals);
  return useMemo(() => {
    const unread = convs.filter((c) => c.unread);
    if (!unread.length) {
      const n = closingThisMonth(deals).length;
      return `Inbox is clear. ${countWord(n)} ${plural(n, "deal")} close${n === 1 ? "s" : ""} this month.`;
    }
    const earliest = new Date(Math.min(...unread.map((c) => +new Date(c.lastMessageAt))));
    const ist = new Date(earliest.toLocaleString("en-US", { timeZone: "Asia/Kolkata" }));
    const h = ist.getHours();
    const since = `${h % 12 || 12}${ist.getMinutes() >= 30 ? ":30" : ""} ${h < 12 ? "am" : "pm"}`;
    const quotes = unread.filter((c) => c.extracted?.intent === "quote").length;
    const tail = quotes
      ? ` ${countWord(quotes)} asked for a quote and ${quotes === 1 ? "is" : "are"} waiting on a reply.`
      : "";
    return `${countWord(unread.length)} unread ${plural(unread.length, "lead")} since ${since}.${tail}`;
  }, [convs, deals]);
}

export function HomeRoute() {
  const me = useMe();
  // Crew have no leads or sales numbers: their home is their work.
  const marketer = useIsMarketer();
  if (accessOf(me.role, "sales") === "none" && !marketer) return <Navigate to="/tasks" replace />;
  return <SalesHome />;
}

function SalesHome() {
  const me = useMe();
  const deals = useCrm((s) => s.deals);
  const pm = useIsPm();
  const marketer = useIsMarketer();
  const sales = useSummary();
  const summary = pm ? "This week's functions, late work, videos waiting for approval and payments due, across every project." : marketer ? "Your tasks, the posts coming up for your clients, and leads from ads." : sales;
  const firstView = useOncePerSession("pinnacle.home.countup");
  const pipelines = useCrm((s) => s.pipelines);
  const m = pipelineMetrics(deals, pipelines);
  const leads = useCrm((s) => s.leads);
  const openInvoices = useCrm((s) => s.invoices).filter((i) => ["sent", "partial", "overdue"].includes(invoiceStatus(i)));
  const openInvoicePaise = sum(openInvoices.map((i) => invoiceTotals(i).due));

  // The demo's comparisons, goal and trend lines are illustrative; the live app shows only what the data supports.
  const ledger: LedgerCell[] = IS_DEMO
    ? [
        { label: "Open pipeline", paise: m.openPaise, delta: `${m.openCount} open deals`, deltaTone: "mute", spark: trend(m.openPaise, [0.82, 0.86, 0.84, 0.9, 0.93, 0.91, 0.97]) },
        { label: "Weighted forecast", paise: m.weightedPaise, delta: "goal ₹70.0 L", deltaTone: "mute", spark: trend(m.weightedPaise, [0.78, 0.8, 0.86, 0.83, 0.9, 0.94, 0.96]) },
        { label: "Won this month", paise: m.wonPaise, delta: `${m.wonCount} ${plural(m.wonCount, "deal")} · +18% vs Sep`, deltaTone: "ok", spark: trend(m.wonPaise, [0.2, 0.32, 0.3, 0.48, 0.55, 0.7, 0.84]) },
        { label: "Median first reply", value: 38, unit: "min", delta: "+6 min vs Sep", deltaTone: "risk", spark: [52, 48, 41, 36, 33, 35, 31, 38] },
      ]
    : [
        { label: "Open pipeline", paise: m.openPaise, delta: `${m.openCount} open ${plural(m.openCount, "deal")}`, deltaTone: "mute" },
        { label: "Weighted forecast", paise: m.weightedPaise, delta: "open deals × stage likelihood", deltaTone: "mute" },
        { label: "Won this month", paise: m.wonPaise, delta: `${m.wonCount} ${plural(m.wonCount, "deal")}`, deltaTone: "mute" },
        { label: "Open invoices", paise: openInvoicePaise, delta: `${openInvoices.length} awaiting payment`, deltaTone: openInvoices.some((i) => invoiceStatus(i) === "overdue") ? "risk" : "mute" },
      ];

  let i = 0;
  const r = () => ({ variants: rise, initial: "hidden", animate: "show", custom: i++ }) as const;

  return (
    <div className="flex flex-col gap-6">
      {/* A morning briefing: the greeting and the one thing to do next, side by side. */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <motion.header
          {...r()}
          className="relative overflow-hidden rounded-[20px] px-6 py-7 md:px-8"
          style={{ background: "linear-gradient(120deg, color-mix(in srgb, var(--signal) 20%, var(--surface)), color-mix(in srgb, var(--ok) 14%, var(--surface)))" }}
        >
          <p className="t-eyebrow m-0 mb-3 text-ink-2">{fmtEyebrow(new Date())}</p>
          <h1 className="t-greeting m-0">
            {greeting()}, <em className="text-grad italic">{me.name.split(" ")[0]}</em>.
          </h1>
          <p className="t-body m-0 mt-3 max-w-[62ch] text-ink-2">{summary}</p>
        </motion.header>
        <NextUp />
      </div>

      <TodayRail />

      {!pm && !marketer && <motion.div {...r()}>
        <Ledger cells={ledger} countUp={firstView} />
      </motion.div>}

      <ThisWeek />

      {pm ? <ManagerWork /> : marketer ? <MarketerWork /> : (<>
      <motion.section {...r()} className={tile}>
        <LeadFollowUps />
      </motion.section>

      <motion.div {...r()} className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className={tile}>
          {IS_DEMO || leads.length ? (
            <LeadFlow />
          ) : (
            <EmptyState icon={Waypoints} title="Lead flow" body="Shows where leads come from and how far they get, once Instagram, Gmail and the other channels are connected." />
          )}
        </section>
        <section className={tile}><ArrivingNow /></section>
      </motion.div>

      <motion.div {...r()} className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className={tile}><ClosingThisMonth /></section>
        <section className={tile}><FollowUps /></section>
      </motion.div>
      </>)}
    </div>
  );
}

/** One line of a home list, opening where the work is. */
const WorkRow = ({ to, title, sub }: { to: string; title: string; sub: string }) => (
  <li className="border-b border-line">
    <Link to={to} className="block py-2 leading-tight hover:bg-hover">
      <span className="t-dense block truncate font-medium">{title}</span>
      <span className="block truncate fs-11.5 text-ink-3">{sub}</span>
    </Link>
  </li>
);

/** The performance marketer's home: their open tasks and their clients' posts still to go out. */
function MarketerWork() {
  const s = useCrm();
  const tasks = s.tasks.filter((t) => t.assigneeId === ME_ID && !t.done).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const posts = useContentItems().filter((c) => c.status !== "published" && c.publishDate).sort((a, b) => a.publishDate!.localeCompare(b.publishDate!));
  const client = (id?: string) => s.companies.find((c) => c.id === id)?.name;
  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <section className={tile}>
        <SectionHead title="My tasks" meta={tasks.length} to="/tasks" linkLabel="Tasks" />
        <ul className="m-0 list-none border-t border-line p-0">
          {tasks.slice(0, 8).map((t) => <WorkRow key={t.id} to={t.projectId ? `/projects/${t.projectId}` : "/tasks"} title={t.title} sub={[client(t.companyId), `due ${fmtDay(t.dueAt)}`].filter(Boolean).join(" · ")} />)}
          {!tasks.length && <li className="t-meta py-3 text-ink-3">No open tasks.</li>}
        </ul>
      </section>
      <section className={tile}>
        <SectionHead title="Posts to publish" meta={posts.length} to="/marketing" linkLabel="Marketing clients" />
        <ul className="m-0 list-none border-t border-line p-0">
          {posts.slice(0, 8).map((c) => <WorkRow key={c.id} to={`/marketing/${c.companyId}?tab=content`} title={c.title} sub={[client(c.companyId), `publish ${fmtDay(c.publishDate!)}`].filter(Boolean).join(" · ")} />)}
          {!posts.length && <li className="t-meta py-3 text-ink-3">No posts are scheduled.</li>}
        </ul>
      </section>
    </div>
  );
}

/** The project manager's home: what's late, what's waiting for approval and which payments are due (no sales figures). */
function ManagerWork() {
  const s = useCrm();
  const late = s.tasks.filter((t) => taskGroup(t) === "overdue").sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const videos = useContentItems().filter((c) => c.postNo && c.status === "approval").sort((a, b) => (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999"));
  const client = (id?: string) => s.companies.find((c) => c.id === id)?.name;
  const row = (key: string, to: string, title: string, sub: string) => <WorkRow key={key} to={to} title={title} sub={sub} />;
  return (
    <>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className={tile}>
          <SectionHead title="Late work" meta={late.length} to="/tasks" linkLabel="Tasks" />
          <ul className="m-0 list-none border-t border-line p-0">
            {late.slice(0, 8).map((t) => row(t.id, t.projectId ? `/projects/${t.projectId}` : "/tasks", t.title, [client(t.companyId), memberName(t.assigneeId), `due ${fmtDay(t.dueAt)}`].filter(Boolean).join(" · ")))}
            {!late.length && <li className="t-meta py-3 text-ink-3">Nothing is late.</li>}
          </ul>
        </section>
        <section className={tile}>
          <SectionHead title="Videos waiting for approval" meta={videos.length} to="/post" linkLabel="Post production" />
          <ul className="m-0 list-none border-t border-line p-0">
            {videos.slice(0, 8).map((c) => row(c.id, "/post", c.title, [client(c.companyId), c.editorId && memberName(c.editorId), c.deadline && `deadline ${fmtDay(c.deadline)}`].filter(Boolean).join(" · ")))}
            {!videos.length && <li className="t-meta py-3 text-ink-3">No videos are waiting.</li>}
          </ul>
        </section>
      </div>
      <section className={tile}><PaymentsDue /></section>
    </>
  );
}

/* ---------------------------------------------------------------- */

const MENU = NAV.flatMap((s) => s.items);

/** A tile's heading, with the icon and colour its screen has in the menu. */
function SectionHead({ title, meta, to, linkLabel }: { title: string; meta?: React.ReactNode; to?: string; linkLabel?: string }) {
  const screen = MENU.find((i) => i.to === to);
  return (
    <header className="mb-3 flex items-center gap-3">
      {screen && <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-control" style={{ color: screen.hue, background: `color-mix(in srgb, ${screen.hue} 14%, transparent)` }}><screen.icon size={15} strokeWidth={1.75} /></span>}
      <h2 className="t-eyebrow m-0 text-ink-2">{title}</h2>
      {meta && <span className="t-meta text-ink-3">{meta}</span>}
      {to && (
        <Link to={to} className="ml-auto inline-flex items-center gap-1 fs-12.5 text-ink-2 hover:text-ink">
          {linkLabel} <ArrowRight size={13} strokeWidth={1.5} />
        </Link>
      )}
    </header>
  );
}

function ArrivingNow() {
  const convs = useCrm((s) => s.conversations);
  const lastArrival = useCrm((s) => s.lastArrival);
  const navigate = useNavigate();
  const rows = [...convs].sort((a, b) => +new Date(b.lastMessageAt) - +new Date(a.lastMessageAt)).slice(0, 6);
  return (
    <section aria-labelledby="arriving-h" className="flex min-w-0 flex-col">
      <header className="mb-4 flex items-center gap-2.5">
        <span className="relative flex size-2">
          <span className="absolute inset-0 animate-ping rounded-full bg-signal opacity-50 motion-reduce:hidden" />
          <span className="relative size-2 rounded-full bg-signal" />
        </span>
        <h2 id="arriving-h" className="t-eyebrow m-0 text-ink-2">Arriving now</h2>
        <Link to="/inbox" className="ml-auto inline-flex items-center gap-1 fs-12.5 text-ink-2 hover:text-ink">
          Inbox <ArrowRight size={13} strokeWidth={1.5} />
        </Link>
      </header>
      <ul className="m-0 list-none border-t border-line p-0">
        <AnimatePresence initial={false}>
          {rows.map((c) => (
            <FeedRow key={c.id} c={c} fresh={lastArrival?.conversationId === c.id} onOpen={() => navigate(`/inbox/${c.id}`)} />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}

function FeedRow({ c, fresh, onOpen }: { c: Conversation; fresh: boolean; onOpen: () => void }) {
  const last = c.messages[c.messages.length - 1];
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: -28, scale: 0.94 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 380, damping: 24 }}
      style={{ originY: 0 }}
      className={cn("border-b border-line", fresh && "flash-new")}
    >
      <button onClick={onOpen} className="flex w-full items-start gap-3 px-1 py-3 text-left transition-colors duration-150 hover:bg-hover">
        <ChannelChip channel={c.channel} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {c.unread && <span aria-label="Unread" className="size-1.5 shrink-0 rounded-full bg-signal" />}
            <span className={cn("t-dense truncate", c.unread ? "font-medium" : "text-ink-2")}>{c.name}</span>
            <span className="ml-auto shrink-0 font-mono fs-11 text-ink-3">{fmtAgo(c.lastMessageAt)}</span>
          </div>
          <p className="m-0 mt-0.5 line-clamp-1 fs-12.5 text-ink-3">{last?.body}</p>
          {c.extracted && !c.dealId && (
            <div className="mt-1.5 flex items-center gap-2">
              <Pill tone={c.extracted.intent === "quote" ? "new" : "mute"}>{INTENT_LABEL[c.extracted.intent]}</Pill>
              <span className="font-mono fs-11 text-ink-3">est. <MoneyText paise={c.extracted.estValuePaise} /></span>
            </div>
          )}
        </div>
      </button>
    </motion.li>
  );
}

function ClosingThisMonth() {
  const deals = useCrm((s) => s.deals);
  const companies = useCrm((s) => s.companies);
  const members = useCrm((s) => s.members);
  const wonPulse = useUi((s) => s.wonPulse);
  const rows = closingThisMonth(deals);
  const total = rows.reduce((a, d) => a + d.valuePaise, 0);
  return (
    <section className="min-w-0">
      <SectionHead title="Closing this month" meta={<>{rows.length} deals · <MoneyText paise={total} /></>} to="/pipeline" linkLabel="Pipeline" />
      {rows.length ? (
        <Table className="border-t border-line">
          <THead>
            <tr>
              <TH>Deal</TH>
              <TH className="hidden md:table-cell">Stage</TH>
              <TH align="right">Value</TH>
              <TH>Close</TH>
              <TH className="hidden sm:table-cell">Owner</TH>
              <TH className="w-6"><span className="sr-only">Health</span></TH>
            </tr>
          </THead>
          <TBody>
            {rows.map((d) => {
              const owner = members.find((m) => m.id === d.ownerId);
              const overdue = new Date(d.closeAt) < new Date(new Date().toDateString());
              return (
                <TR key={d.id} onClick={() => useUi.getState().openDeal(d.id)} className={cn(wonPulse === d.id && "won-pulse")}>
                  <TD>
                    <div className="font-medium">{companies.find((c) => c.id === d.companyId)?.name}</div>
                    <div className="fs-11.5 text-ink-3">{d.title}</div>
                  </TD>
                  <TD className="hidden md:table-cell"><DealStage deal={d} colored /></TD>
                  <TD align="right"><MoneyText paise={d.valuePaise} /></TD>
                  <TD numeric className={overdue ? "text-risk" : "text-ink-2"}>{fmtDay(d.closeAt)}</TD>
                  <TD className="hidden sm:table-cell">{owner && <Avatar name={owner.name} me={owner.id === ME_ID} />}</TD>
                  <TD><HealthDot health={d.health as Health} /></TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      ) : (
        <p className="t-dense m-0 border-t border-line py-6 text-ink-3">Nothing closes this month. Deals with a close date before month end will show here.</p>
      )}
    </section>
  );
}

/** Leads with a follow-up date, split Overdue / Today / Upcoming (next 7 days), so no lead is forgotten. */
function LeadFollowUps() {
  const deals = useCrm((s) => s.deals);
  const companies = useCrm((s) => s.companies);
  const members = useCrm((s) => s.members);
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const today = day(new Date().toISOString());
  const weekOut = day(new Date(Date.now() + 7 * 86_400_000).toISOString());
  const due = deals.filter((d) => d.nextFollowUpAt && d.stage !== "won" && d.stage !== "lost").sort((a, b) => +new Date(a.nextFollowUpAt!) - +new Date(b.nextFollowUpAt!));
  const groups = [
    { key: "overdue", title: "Overdue", tone: "risk" as const, rows: due.filter((d) => day(d.nextFollowUpAt!) < today) },
    { key: "today", title: "Today", tone: "warn" as const, rows: due.filter((d) => day(d.nextFollowUpAt!) === today) },
    { key: "upcoming", title: "Upcoming", tone: "mute" as const, rows: due.filter((d) => day(d.nextFollowUpAt!) > today && day(d.nextFollowUpAt!) <= weekOut) },
  ];
  return (
    <section aria-labelledby="followups-h">
      <SectionHead title="Lead follow-ups" meta={`${groups[0]!.rows.length} overdue · ${groups[1]!.rows.length} today`} to="/pipeline" linkLabel="Pipeline" />
      <div className="grid grid-cols-1 gap-6 border-t border-line pt-3 md:grid-cols-3">
        {groups.map((g) => (
          <div key={g.key} className="min-w-0">
            <h3 className="t-eyebrow m-0 mb-2 flex items-center gap-2 text-ink-3">
              {g.title} <Pill tone={g.tone}>{g.rows.length}</Pill>
            </h3>
            <ul className="m-0 list-none p-0">
              {g.rows.slice(0, 6).map((d) => {
                const owner = members.find((m) => m.id === d.ownerId);
                return (
                  <li key={d.id}>
                    <button onClick={() => useUi.getState().openDeal(d.id)} className="flex w-full items-center gap-2.5 border-b border-line py-2 text-left hover:bg-hover">
                      <ClientPhoto company={companies.find((c) => c.id === d.companyId)} size="sm" />
                      <span className="min-w-0 flex-1 leading-tight">
                        <span className="t-dense block truncate font-medium">{companies.find((c) => c.id === d.companyId)?.name ?? d.title}</span>
                        <span className="block truncate fs-11.5 text-ink-3">{d.title}{g.key !== "today" ? ` · ${fmtDay(d.nextFollowUpAt!)}` : ""}</span>
                      </span>
                      {owner && <Avatar name={owner.name} me={owner.id === ME_ID} size="sm" />}
                    </button>
                  </li>
                );
              })}
              {g.rows.length > 6 && <li className="t-meta py-2 text-ink-3">+{g.rows.length - 6} more</li>}
              {!g.rows.length && <li className="t-meta py-2 text-ink-3">{g.key === "overdue" ? "None — nice." : "Nothing scheduled."}</li>}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

function FollowUps() {
  const tasks = useCrm((s) => s.tasks);
  const toggle = useCrm((s) => s.toggleTask);
  const runsTasks = useAccess("projects") === "edit";
  const companies = useCrm((s) => s.companies);
  const rows = tasks
    .filter((t) => t.assigneeId === ME_ID || ["overdue", "today"].includes(taskGroup(t)))
    .filter((t) => taskGroup(t) !== "upcoming" && (taskGroup(t) !== "done" || (t.doneAt && Date.now() - +new Date(t.doneAt) < 6 * 3600_000)))
    .sort((a, b) => +new Date(a.dueAt) - +new Date(b.dueAt))
    .slice(0, 7);
  const open = rows.filter((t) => !t.done).length;
  return (
    <section className="min-w-0">
      <SectionHead title="Tasks due" meta={`${open} due`} to="/tasks" linkLabel="All tasks" />
      <ul className="m-0 list-none border-t border-line p-0">
        {rows.map((t) => {
          const g = taskGroup(t);
          return (
            <li key={t.id} className="flex min-h-11 items-center gap-3 border-b border-line py-2">
              <Checkbox checked={t.done} label={t.title} disabled={!runsTasks && t.assigneeId !== ME_ID} onCheckedChange={() => toggle(t.id)} />
              <ClientPhoto company={companies.find((c) => c.id === t.companyId)} size="sm" />
              <div className="min-w-0 flex-1 leading-tight">
                <StrikeText done={t.done} className="t-dense">{t.title}</StrikeText>
                <div className="fs-11.5 text-ink-3">{companies.find((c) => c.id === t.companyId)?.name ?? "Internal"}</div>
              </div>
              <Pill tone={t.done ? "mute" : g === "overdue" ? "risk" : "warn"}>
                {t.done ? "Done" : g === "overdue" ? `Overdue · ${fmtDay(t.dueAt)}` : istTime(t.dueAt)}
              </Pill>
              <EditTask t={t} />
            </li>
          );
        })}
        {!rows.length && <li className="t-dense py-6 text-ink-3">Nothing due. Tasks you add to deals show up here on their due date.</li>}
      </ul>
    </section>
  );
}
