import { BUSINESS_SHORT, fmtDay, istDay, ROLE_LABEL, roleOf, PRIORITIES, PRIORITY_LABEL, TASK_STATUSES, TASK_STATUS_LABEL, type Priority, type TaskStatus } from "@pinnacle/shared";
import { Avatar, Button, Checkbox, cn, confirmDialog, Input, Pill, Segmented, Select, StrikeText, toast, Tooltip } from "@pinnacle/ui";
import { Bell, BellOff, CheckSquare, Columns3, Link2, List, Plus, Trash2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { ClientPhoto } from "../../components/client-photo";
import { PageHeader } from "../../components/page-header";
import { DoneBy } from "../../components/done-by";
import { TaskLinks } from "../../components/task-links";
import { taskGroup, type TaskGroup } from "../../data/derive";
import { ME_ID } from "../../data/seed";
import { assignable, useAccess, useCrm, useMe } from "../../data/store";
import type { Task } from "../../data/types";
import { IS_DEMO } from "../../lib/demo";
import { DUE_TINT, PRIORITY_TINT, TASK_STATUS_TINT, TINTED_SELECT } from "../../lib/colors";
import { useCreateAction, usePref } from "../../lib/hooks";
import { useUi } from "../../lib/ui-store";
import { Link } from "react-router";
import { dueOnDay, EditTask, useCanEditTask } from "../../components/edit-task";
import { confirmChange } from "../../lib/confirm-change";

const statusOf = (t: Task): TaskStatus => (t.done ? "done" : (t.status ?? "todo"));

const GROUPS: { id: TaskGroup; label: string }[] = [
  { id: "overdue", label: "Overdue" },
  { id: "today", label: "Today" },
  { id: "upcoming", label: "Upcoming" },
  { id: "done", label: "Done" },
];

function dueLabel(t: Task) {
  const g = taskGroup(t);
  const time = new Date(t.dueAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  if (g === "today") return time;
  return `${fmtDay(t.dueAt)} · ${time}`;
}

/** A task's client: set on the task, or through its project or deal (checklist tasks only know their project). */
function useClientOf() {
  const s = useCrm();
  return (t: Task) => t.companyId ?? s.projects.find((p) => p.id === t.projectId)?.companyId ?? s.deals.find((d) => d.id === t.dealId)?.companyId;
}

const GROUP_TINT: Record<string, string> = { ...TASK_STATUS_TINT, ...PRIORITY_TINT, ...DUE_TINT };
const chip = "inline-flex h-5 items-center rounded-chip px-2 fs-11.5 font-medium whitespace-nowrap";

type ClientGroup = { id: string; name: string; business?: string; open: Task[]; doneTasks: Task[]; done: number; overdue: number };

export function TasksRoute() {
  const s = useCrm();
  const tasks = s.tasks;
  const clientOf = useClientOf();
  const [view, setView] = usePref<"list" | "board">("tasks.view", "list");
  // "all", "me" or a team member's id.
  const [who, setWho] = usePref<string>("tasks.who", "all");
  const [by, setBy] = usePref<"due" | "status" | "priority" | "client">("tasks.group", "due");
  const [priority, setPriority] = usePref<"any" | Priority>("tasks.priority", "any");
  const [showDone, setShowDone] = usePref<"yes" | "no">("tasks.showDone", "no");
  useCreateAction(() => useUi.getState().openComposer("task"));

  // Lost leads' tasks are already gone (the store hides lost clients everywhere).
  const visible = tasks
    .filter((t) => who === "all" || (who.startsWith("role:") ? roleOf(s.members.find((m) => m.id === t.assigneeId)?.role ?? "") === who.slice(5) : t.assigneeId === (who === "me" ? ME_ID : who)))
    .filter((t) => priority === "any" || (t.priority ?? "normal") === priority)
    .sort((a, b) => +new Date(a.dueAt) - +new Date(b.dueAt));
  // Done: most recently completed first.
  const grouped = GROUPS.map((g) => ({ ...g, items: visible.filter((t) => taskGroup(t) === g.id).sort((a, b) => (g.id === "done" ? (b.doneAt ?? "").localeCompare(a.doneAt ?? "") : 0)) }));
  // The same tasks by status or by priority (open work only unless completed is shown), each column in due order.
  const open = visible.filter((t) => showDone === "yes" || !t.done);
  const sections =
    by === "status"
      ? TASK_STATUSES.map((st) => ({ id: st, label: TASK_STATUS_LABEL[st], items: open.filter((t) => statusOf(t) === st) }))
      : by === "priority"
        ? [...PRIORITIES].reverse().map((pr) => ({ id: pr, label: PRIORITY_LABEL[pr], items: open.filter((t) => (t.priority ?? "normal") === pr) }))
        : grouped.filter((g) => g.id !== "done" || showDone === "yes");
  // By client: each client's open work in due order; clients with the most pressing task first, "Internal" last.
  const clients: ClientGroup[] = [...new Set(visible.map((t) => clientOf(t) ?? ""))]
    .map((id) => {
      const mine = visible.filter((t) => (clientOf(t) ?? "") === id);
      const c = s.companies.find((x) => x.id === id);
      const doneTasks = mine.filter((t) => t.done).sort((a, b) => (b.doneAt ?? "").localeCompare(a.doneAt ?? ""));
      return { id, name: id ? (c?.name ?? "Client") : "Internal (no client)", business: c?.business, open: mine.filter((t) => !t.done), doneTasks, done: doneTasks.length, overdue: mine.filter((t) => taskGroup(t) === "overdue").length };
    })
    .filter((g) => g.open.length || (showDone === "yes" && g.done))
    .sort((a, b) => (a.id ? 0 : 1) - (b.id ? 0 : 1) || b.overdue - a.overdue || (a.open[0]?.dueAt ?? "9999").localeCompare(b.open[0]?.dueAt ?? "9999")); // clients with only finished work go last
  const overdue = grouped[0]!.items.length;
  const today = grouped[1]!.items.length;

  return (
    <>
      <PageHeader
        title="Tasks"
        stats={[
          { label: "Overdue", value: overdue, tone: overdue ? "risk" : undefined },
          { label: "Due today", value: today, tone: "signal" },
          { label: "Done today", value: visible.filter((t) => t.done && t.doneAt && istDay(t.doneAt) === istDay(new Date().toISOString())).length, tone: "ok" },
        ]}
        actions={
          <>
            <Segmented
              label="Layout"
              value={view}
              onChange={setView}
              options={[
                { value: "list", label: <><List strokeWidth={1.5} />List</> },
                { value: "board", label: <><Columns3 strokeWidth={1.5} />Board</> },
              ]}
            />
            <Button variant="ink" onClick={() => useUi.getState().openComposer("task")}><Plus strokeWidth={1.5} /> Add task</Button>
          </>
        }
      />
      {/* Who, how urgent, and how to group it. */}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Select aria-label="Whose tasks" value={who} onChange={(e) => setWho(e.target.value)} className="w-[170px]">
          <option value="all">Everyone</option>
          <option value="me">My work</option>
          <optgroup label="By role">
            {[...new Set(s.members.map((m) => roleOf(m.role)))].map((r) => <option key={r} value={`role:${r}`}>All {ROLE_LABEL[r].toLowerCase()}s</option>)}
          </optgroup>
          <optgroup label="Person">
            {s.members.filter((m) => m.id !== ME_ID).map((m) => <option key={m.id} value={m.id}>{m.name} · {ROLE_LABEL[roleOf(m.role)]}</option>)}
          </optgroup>
        </Select>
        <Select aria-label="Priority" value={priority} onChange={(e) => setPriority(e.target.value as "any" | Priority)} className="w-[10.5em]">
          <option value="any">Any priority</option>
          {[...PRIORITIES].reverse().map((x) => <option key={x} value={x}>{PRIORITY_LABEL[x]}</option>)}
        </Select>
        <Segmented label="Group by" value={by} onChange={setBy} options={[{ value: "due", label: "Due date" }, { value: "status", label: "Status" }, { value: "priority", label: "Priority" }, { value: "client", label: "Client" }]} />
        <label className="t-meta ml-1 flex items-center gap-1.5 text-ink-2">
          <input type="checkbox" checked={showDone === "yes"} onChange={(e) => setShowDone(e.target.checked ? "yes" : "no")} className="size-4 accent-[var(--ink)]" />
          Show completed
        </label>
      </div>
      {!visible.length ? (
        <div className="flex flex-col items-start gap-3 border-t border-line py-10">
          <CheckSquare size={20} strokeWidth={1.5} className="text-ink-3" />
          <h2 className="t-sheet m-0">No tasks yet</h2>
          <p className="t-body m-0 max-w-[52ch] text-ink-2">Follow-ups you add to deals land here, grouped by when they're due. Press C to add one.</p>
        </div>
      ) : by === "client" ? (
        !clients.length ? (
          <p className="t-dense border-t border-line py-6 text-ink-3">Everything is done. Tick "Show completed" to see who finished what, and when.</p>
        ) : view === "list" ? (
          <div className="flex flex-col gap-8">
            {clients.map((g) => (
              <section key={g.id || "internal"}>
                <ClientHeader g={g} />
                <ColumnHeads />
                <ul className="m-0 list-none border-t border-line p-0">
                  <AnimatePresence initial={false}>
                    {g.open.map((t) => <TaskRow key={t.id} t={t} />)}
                    {showDone === "yes" && g.doneTasks.map((t) => <TaskRow key={t.id} t={t} />)}
                  </AnimatePresence>
                </ul>
              </section>
            ))}
          </div>
        ) : (
          <div className="-mx-4 overflow-x-auto px-4 pb-4 md:-mx-8 md:px-8">
            <div className="flex min-w-max items-start gap-3">
              {clients.map((g) => (
                <section key={g.id || "internal"} className="w-[280px] rounded-panel bg-sunken p-2">
                  <div className="px-1.5 pt-1 pb-2.5"><ClientHeader g={g} compact /></div>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0"><AnimatePresence initial={false}>{g.open.map((t) => <TaskCard key={t.id} t={t} />)}{showDone === "yes" && g.doneTasks.map((t) => <TaskCard key={t.id} t={t} />)}</AnimatePresence></ul>
                </section>
              ))}
            </div>
          </div>
        )
      ) : view === "list" ? (
        <div className="flex flex-col gap-8">
          {sections.map((g) =>
            g.items.length ? (
              <section key={g.id}>
                <h2 className="m-0 mb-2 flex items-center gap-2">
                  <span className={cn(chip, GROUP_TINT[g.id])}>{g.label}</span> <span className="font-mono fs-11 font-normal text-ink-3">{g.items.length}</span>
                </h2>
                <ColumnHeads />
                <ul className="m-0 list-none border-t border-line p-0">
                  <AnimatePresence initial={false}>
                    {g.items.map((t) => <TaskRow key={t.id} t={t} />)}
                  </AnimatePresence>
                </ul>
              </section>
            ) : null,
          )}
        </div>
      ) : (
        <div className="-mx-4 overflow-x-auto px-4 pb-4 md:-mx-8 md:px-8">
          <div className="flex min-w-max items-start gap-3">
            {sections.map((g) => (
              <section key={g.id} className="w-[280px] rounded-panel bg-sunken p-2">
                <h2 className="m-0 flex items-center gap-2 px-1.5 pt-1 pb-2.5">
                  <span className={cn(chip, GROUP_TINT[g.id])}>{g.label}</span> <span className="font-mono fs-11 font-normal text-ink-3">{g.items.length}</span>
                </h2>
                <ul className="m-0 flex list-none flex-col gap-2 p-0">
                  <AnimatePresence initial={false}>{g.items.map((t) => <TaskCard key={t.id} t={t} />)}</AnimatePresence>
                  {!g.items.length && <li className="rounded-card border border-dashed border-line-2 px-3 py-5 text-center fs-12 text-ink-3">Nothing here</li>}
                </ul>
              </section>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/** A client's heading on the Tasks page: name (to their page), business, and how much is open, late and done. */
function ClientHeader({ g, compact }: { g: ClientGroup; compact?: boolean }) {
  const company = useCrm((s) => s.companies.find((c) => c.id === g.id));
  return (
    <h2 className={cn("m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5", compact ? "fs-12.5 font-medium" : "t-dense mb-2 font-medium")}>
      <ClientPhoto company={company} size={compact ? "sm" : "md"} />
      {g.id ? <Link to={`/clients/${g.id}`} className="hover:underline">{g.name}</Link> : <span className="text-ink-2">{g.name}</span>}
      {g.business && <span className="fs-11 font-normal text-ink-3">{BUSINESS_SHORT[g.business as keyof typeof BUSINESS_SHORT]}</span>}
      <span className="font-mono fs-11 font-normal text-ink-3">{g.open.length} open</span>
      {g.overdue > 0 && <span className="font-mono fs-11 font-normal text-risk">{g.overdue} overdue</span>}
      {g.done > 0 && <span className="font-mono fs-11 font-normal text-ink-3">{g.done} done</span>}
    </h2>
  );
}

function useTaskBits(t: Task) {
  const s = useCrm();
  const clientOf = useClientOf();
  // Ticking a task: the line strikes through and the row glows for a moment, then it moves to Done.
  const [finishing, setFinishing] = useState(false);
  return {
    finishing,
    done: t.done || finishing,
    toggle: async () => {
      if (t.done) return void s.toggleTask(t.id);
      if (finishing || !(await confirmChange(t.title, [{ label: "Status", from: TASK_STATUS_LABEL[statusOf(t)], to: TASK_STATUS_LABEL.done }]))) return;
      setFinishing(true);
      window.setTimeout(() => void s.toggleTask(t.id, true), 650);
    },
    assignee: s.members.find((m) => m.id === t.assigneeId),
    company: s.companies.find((c) => c.id === clientOf(t)),
    deal: s.deals.find((d) => d.id === t.dealId),
    project: s.projects.find((p) => p.id === t.projectId),
  };
}

function RemindToggle({ t }: { t: Task }) {
  return (
    <Tooltip content={t.remind ? "Calendar reminder on" : "Add a Calendar reminder"}>
      <button
        aria-pressed={!!t.remind}
        aria-label="Calendar reminder"
        onClick={async (e) => {
          e.stopPropagation();
          if (await useCrm.getState().updateTask(t.id, { remind: !t.remind })) toast(t.remind ? "Reminder removed" : IS_DEMO ? `Reminder set in Google Calendar · ${dueLabel(t)}` : "Reminder saved · it goes to Google Calendar once Calendar is connected");
        }}
        className={cn("grid size-7 place-items-center rounded-control hover:bg-hover", t.remind ? "text-ink" : "text-ink-3")}
      >
        {t.remind ? <Bell size={14} strokeWidth={1.5} /> : <BellOff size={14} strokeWidth={1.5} />}
      </button>
    </Tooltip>
  );
}

/** Labels over the task columns (wide screens). */
function ColumnHeads() {
  const head = "font-mono fs-10.5 tracking-wide text-ink-3 uppercase";
  return (
    <div className="hidden items-center gap-3 px-1 pb-1.5 md:flex">
      <span className="w-5" />
      <span className={cn("flex-1", head)}>Task</span>
      <span className="w-[8em]"><span className={head}>Priority</span></span>
      <span className="w-[9.5em]"><span className={head}>Status</span></span>
      <span className="w-[10.5em]"><span className={head}>Due</span></span>
      <span className="w-[10.5em]"><span className={head}>Assigned to</span></span>
      <span className="w-7" />
    </div>
  );
}

function TaskRow({ t }: { t: Task }) {
  const { toggle, finishing, done, company, deal, project } = useTaskBits(t);
  const [linksOpen, setLinksOpen] = useState(false);
  const n = t.links?.length ?? 0;
  const members = useCrm((s) => s.members);
  const canAssign = useAccess("projects") === "edit";
  const canEdit = useCanEditTask(t);
  const g = taskGroup(t);
  const upd = (patch: Partial<Task>) => useCrm.getState().updateTask(t.id, patch);
  const small = "";
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, x: 40, height: 0, paddingTop: 0, paddingBottom: 0 }}
      transition={{ duration: 0.3, ease: [0.2, 0.8, 0.2, 1] }}
      className={cn("flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 overflow-hidden border-b border-line px-1 py-2 transition-colors duration-300", finishing && "bg-ok-wash")}
    >
      <Checkbox checked={done} label={t.title} disabled={!canEdit} onCheckedChange={toggle} />
      <div className="flex min-w-0 flex-1 basis-[220px] items-center gap-2.5 leading-tight">
        {company ? <ClientPhoto company={company} size="sm" /> : <span aria-hidden className="size-6 shrink-0 rounded-full bg-sunken" />}
        <div className="min-w-0 flex-1">
        <StrikeText done={done} className="t-dense">{t.title}</StrikeText>
        <div className="fs-11.5 text-ink-3">
          {project ? (
            <Link to={`/projects/${project.id}`} className="hover:text-ink hover:underline">{company?.name ? `${company.name} · ` : ""}{project.name}</Link>
          ) : deal ? (
            <button className="hover:text-ink hover:underline" onClick={() => useUi.getState().openDeal(deal.id)}>{company?.name} · {deal.title}</button>
          ) : (
            company?.name ?? "Internal"
          )}
          {t.done && <> · <DoneBy t={t} short /></>}
        </div>
        </div>
      </div>
      <Select aria-label={`Priority of ${t.title}`} disabled={!canEdit} value={t.priority ?? "normal"} onChange={(e) => upd({ priority: e.target.value as Priority })} className={cn("w-[8em]", small, TINTED_SELECT, PRIORITY_TINT[t.priority ?? "normal"])}>
        {[...PRIORITIES].reverse().map((x) => <option key={x} value={x}>{PRIORITY_LABEL[x]}</option>)}
      </Select>
      <Select aria-label={`Status of ${t.title}`} disabled={!canEdit} value={statusOf(t)} onChange={(e) => upd({ status: e.target.value as TaskStatus, done: e.target.value === "done" })} className={cn("w-[9.5em]", small, TINTED_SELECT, TASK_STATUS_TINT[statusOf(t)])}>
        {TASK_STATUSES.map((x) => <option key={x} value={x}>{TASK_STATUS_LABEL[x]}</option>)}
      </Select>
      {t.done ? (
        <span className="w-[10.5em] font-mono fs-11.5 text-ink-3">{fmtDay(t.dueAt)}</span>
      ) : (
        <Input type="date" aria-label={`${t.title} due`} disabled={!canEdit} value={istDay(t.dueAt)} onChange={(e) => e.target.value && upd({ dueAt: dueOnDay(t, e.target.value) })} className={cn("w-[10.5em] font-mono", small, g === "overdue" ? "text-risk" : g === "today" ? "text-warn" : "text-ink-2")} />
      )}
      <Select aria-label={`Who does ${t.title}`} disabled={!canAssign} value={t.assigneeId} onChange={(e) => upd({ assigneeId: e.target.value })} className={cn("w-[10.5em]", small)}>
        {assignable(members, t.assigneeId).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </Select>
      <button
        type="button"
        onClick={() => setLinksOpen((o) => !o)}
        aria-expanded={linksOpen}
        aria-label={`Work links for ${t.title}`}
        title="Work links: paste a draft or final, preview it here"
        className={cn("inline-flex h-7 items-center gap-1 rounded-control px-1.5 fs-11.5 hover:bg-hover", n ? "text-signal" : "text-ink-3")}
      >
        <Link2 size={14} strokeWidth={1.5} />{n > 0 && n}
      </button>
      {canEdit && <RemindToggle t={t} />}
      <EditTask t={t} />
      <DeleteTask t={t} />
      {linksOpen && (
        <div className="mt-1 mb-1 basis-full rounded-card bg-sunken p-2.5 pl-9">
          <TaskLinks t={t} canEdit={canEdit} compact />
        </div>
      )}
    </motion.li>
  );
}

/** Admins can delete a task, after a warning. Everyone else marks it done. */
function DeleteTask({ t }: { t: Task }) {
  const me = useMe();
  if (roleOf(me.role) !== "admin") return null;
  return (
    <Button size="icon-sm" variant="ghost" aria-label={`Delete ${t.title}`} title="Delete task" onClick={async () => {
      const sure = await confirmDialog({ title: `Delete “${t.title}”?`, body: "The task, its comments and work links are removed for everyone. This can't be undone. To keep a record, mark it done instead.", confirm: "Delete task" });
      if (!sure) return;
      useCrm.getState().removeTask(t.id);
      toast("Task deleted");
    }}><Trash2 strokeWidth={1.5} /></Button>
  );
}

function TaskCard({ t }: { t: Task }) {
  const { toggle, finishing, done, assignee, company } = useTaskBits(t);
  const g = taskGroup(t);
  const members = useCrm((s) => s.members);
  const canEdit = useCanEditTask(t);
  const canAssign = useAccess("projects") === "edit"; // admins and managers hand tasks to someone else, as in the list
  return (
    <motion.li
      layout
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.9 }}
      transition={{ duration: 0.3 }}
      className={cn("rounded-card p-3 shadow-rest transition-colors duration-300", finishing ? "bg-ok-wash" : "bg-surface")}
    >
      <div className="flex items-start gap-2.5">
        <Checkbox checked={done} label={t.title} disabled={!canEdit} onCheckedChange={toggle} className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <StrikeText done={done} className="t-dense">{t.title}</StrikeText>
          <div className="mt-1 flex items-center gap-1.5 fs-11.5 text-ink-3"><ClientPhoto company={company} size="sm" /> {company?.name ?? "Internal"}</div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 pl-6.5">
        {t.done ? <DoneBy t={t} short /> : <Pill tone={g === "overdue" ? "risk" : g === "today" ? "warn" : "mute"}>{dueLabel(t)}</Pill>}
        {!t.done && statusOf(t) !== "todo" && <span className={cn(chip, TASK_STATUS_TINT[statusOf(t)])}>{TASK_STATUS_LABEL[statusOf(t)]}</span>}
        {t.priority && t.priority !== "normal" && <span className={cn(chip, PRIORITY_TINT[t.priority])}>{PRIORITY_LABEL[t.priority]}</span>}
        <span aria-hidden className="basis-full" />
        {canAssign && !t.done ? (
          <Select aria-label={`Who does ${t.title}`} value={t.assigneeId} onChange={(e) => useCrm.getState().updateTask(t.id, { assigneeId: e.target.value })} className="ml-auto h-7 w-auto min-w-[9em] max-w-full fs-12">
            {assignable(members, t.assigneeId).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        ) : (
          assignee && <Avatar name={assignee.name} me={assignee.id === ME_ID} size="sm" className="ml-auto" />
        )}
        <EditTask t={t} />
        <DeleteTask t={t} />
      </div>
    </motion.li>
  );
}
