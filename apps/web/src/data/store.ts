/**
 * Client-side store the screens read from. Signed in, it holds the database's team, companies, contacts,
 * deals, invoices, tasks and activity (see sync.ts); mutations update the screen first, then save to the API
 * and roll back if that fails. The inbox is still local-only until the channels are connected.
 */
import { roleOf, SCRIPT_APPROVERS, SCRIPT_ROLES, DEFAULT_FINANCE, type FinanceSettings, accessOf, type Area, DEFAULT_TEMPLATES, projectFromDeal, leastBusy, type Templates, formatCompact, type Business, type BusinessView, type RoutingRule, type Stage, DEFAULT_PIPELINES, stageIn, type Pipelines } from "@pinnacle/shared";
import { create } from "zustand";
import {
  ACTIVITIES,
  COMPANIES,
  CONTACTS,
  CONVERSATIONS,
  DEALS,
  INVOICES,
  LEADS,
  CHANNEL_STATUS,
  ME_ID,
  MEMBERS,
  SAMPLE_ROUTING,
  SAMPLE_WORKSPACE,
  EXPENSES,
  PROJECTS,
  TASKS,
  type ChannelStatus,
} from "./seed";
import { toast } from "@pinnacle/ui";
import { api, save, type Confirmed } from "../lib/api";
import { changesBetween, confirmChange } from "../lib/confirm-change";
import { IS_DEMO } from "../lib/demo";
import { useSession } from "../lib/session";
import type { Activity, Company, Contact, Conversation, CreditNote, Deal, Expense, Invoice, Lead, Member, Project, Quote, Task } from "./types";
import type { Workspace } from "@pinnacle/shared/schemas";

const uid = (p: string) => `${p}-${Math.random().toString(36).slice(2, 8)}`;
const now = () => new Date().toISOString();

export type ConvertInput = {
  service: string;
  valuePaise: number;
  city: string;
  ownerId: string;
  business: Business;
};

interface CrmState {
  /** Which business the screens show: one of them, or both. Remembered on this device. */
  businessView: BusinessView;
  workspace: Workspace;
  /** Each business's stages (Settings → Pipelines & stages). */
  pipelines: Pipelines;
  /** Connected lead channels and their health. Sample statuses in the demo; none until integrations exist. */
  channels: ChannelStatus[];
  /** Lead routing rules, in priority order. */
  routing: RoutingRule[];
  setRouting: (rules: RoutingRule[], asked?: boolean) => Promise<boolean>;
  members: Member[];
  companies: Company[];
  contacts: Contact[];
  deals: Deal[];
  /** Lost leads, kept out of `deals` and every list; only for win/loss numbers in Reports and the dashboard. */
  lostDeals: Deal[];
  conversations: Conversation[];
  activities: Activity[];
  tasks: Task[];
  projects: Project[];
  quotes: Quote[];
  expenses: Expense[];
  /** Packages, payment plans and standard terms (Settings → Packages & payments). */
  finance: FinanceSettings;
  /** The checklists new projects start with (Settings → Project templates). */
  templates: Templates;
  invoices: Invoice[];
  creditNotes: CreditNote[];
  leads: Lead[];
  /** Id of the most recent live arrival (drives the flash + Lead Flow burst). */
  lastArrival?: { conversationId: string; channel: Lead["channel"]; at: number };

  /* deals */
  /** Doesn't ask: confirm it first (changeStage does). Returns Undo. */
  moveDeal: (id: string, stage: Stage, index?: number) => () => void;
  /** null clears a field (sent as null, so the server removes it). */
  updateDeal: (id: string, patch: { [K in keyof Deal]?: Deal[K] | null }, asked?: boolean) => Promise<boolean>;
  /** Deletes a service/lead with its tasks and history; resolves false if the server refuses (e.g. it's invoiced). */
  removeDeal: (id: string) => Promise<boolean>;
  /* inbox */
  markRead: (id: string) => void;
  assign: (id: string, memberId: string) => Promise<boolean>;
  reply: (id: string, body: string) => void;
  convert: (id: string, input: ConvertInput) => Promise<{ deal: Deal; undo: () => void }>;
  receive: (c: Conversation) => void;
  /* tasks */
  /** Changes resolve false if the person cancels the warning. Pass `asked` when it was already shown. */
  toggleTask: (id: string, asked?: boolean) => Promise<boolean>;
  addTask: (t: Omit<Task, "id" | "done">) => void;
  updateTask: (id: string, patch: Partial<Task>, asked?: boolean) => Promise<boolean>;
  /** Admins only (the server checks). */
  removeTask: (id: string) => void;
  commentOnTask: (id: string, body: string) => void;
  /* projects */
  updateProject: (id: string, patch: Partial<Project>, asked?: boolean) => Promise<boolean>;
  /* activity: notes, calls… */
  addNote: (dealId: string, body: string) => void;
  addActivity: (entry: ActivityEntry) => void;
  /* team & access */
  /* bulk */
  reassignCompanies: (ids: string[], ownerId: string) => Promise<boolean>;
  tagCompanies: (ids: string[], tag: string) => Promise<boolean>;
}

const log = (a: Omit<Activity, "id" | "at" | "actorId"> & { actorId?: string }): Activity => ({
  id: uid("a"),
  at: now(),
  actorId: a.actorId ?? ME_ID,
  ...a,
});

type ActivityEntry = Omit<Activity, "id" | "at" | "actorId">;

/**
 * Builds an activity for the screen and saves it. When the save lands, the saved copy (with its real id)
 * replaces the temporary one; `remove` deletes it again (for Undo).
 */
const record = (entry: ActivityEntry) => {
  const activity = log(entry);
  const saved = api<Activity>("/activities", { method: "POST", body: entry }).then(
    (a) => {
      useCrm.setState((s) => ({ activities: s.activities.map((x) => (x.id === activity.id ? a : x)) }));
      return a;
    },
    (e: Error) => {
      useCrm.setState((s) => ({ activities: s.activities.filter((x) => x.id !== activity.id) }));
      toast(`Couldn't save to the timeline — ${e.message}`);
      return undefined;
    },
  );
  const remove = () => void saved.then((a) => a && api(`/activities/${a.id}`, { method: "DELETE", confirmed: "undo" }).catch(() => {}));
  return { activity, remove };
};

const patch = (path: string, body: object, confirmed: Confirmed = "asked") => api(path, { method: "PATCH", body, confirmed });
const del = (path: string, confirmed: Confirmed = "asked") => api(path, { method: "DELETE", confirmed });
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** PATCHes the board fields that differ between two versions of the deal list. */
const saveDealChanges = (from: Deal[], to: Deal[], confirmed?: Confirmed) =>
  Promise.all(
    to.flatMap((d) => {
      const was = from.find((x) => x.id === d.id);
      if (!was) return [];
      const changed = Object.fromEntries((["stage", "position", "health", "wonAt"] as const).filter((k) => d[k] !== was[k] && d[k] !== undefined).map((k) => [k, d[k]]));
      return Object.keys(changed).length ? [patch(`/deals/${d.id}`, changed, confirmed)] : [];
    }),
  );

/** Fetches the project (and its checklist) the API started for a confirmed deal. */
async function pullProject(dealId: string) {
  const [project] = await api<Project[]>(`/projects?dealId=${dealId}`);
  if (!project) return;
  const tasks = await api<Task[]>(`/tasks?projectId=${project.id}`);
  useCrm.setState((s) => ({
    projects: [project, ...s.projects.filter((p) => p.id !== project.id)],
    tasks: [...tasks, ...s.tasks.filter((t) => t.projectId !== project.id)],
  }));
  toast(`Project started · ${tasks.length} tasks from the ${project.business === "marketing" ? "marketing" : "photography"} checklist`);
}
/** The project of a confirmed deal, built here: what the demo has instead of the API. */
function demoProject(deal: Deal) {
  const { projects, tasks: all, members, templates } = useCrm.getState();
  const { project, tasks } = projectFromDeal(deal, templates, undefined, (role) => leastBusy(members, all.filter((t) => !t.done), role));
  const projectId = uid("p");
  useCrm.setState({ projects: [{ ...project, id: projectId }, ...projects], tasks: [...tasks.map((t) => ({ ...t, id: uid("t"), projectId })), ...all] });
  toast(`Project started · ${tasks.length} tasks from the checklist`);
}
/** Starts the project of a confirmed service that never got one. */
export async function startProjectOf(deal: Deal) {
  if (IS_DEMO) return demoProject({ ...deal, wonAt: now() });
  await api(`/deals/${deal.id}/project`, { method: "POST" });
  await pullProject(deal.id);
}
/** A client added straight to the list has no booking to put services on: this makes one worth ₹0, already confirmed, with its project. */
export async function startBooking(c: Company) {
  const at = new Date().toISOString();
  const body = { title: "Marketing services", companyId: c.id, stage: "won" as const, valuePaise: 0, closeAt: at, ownerId: c.ownerId, channel: "referral" as const, business: "marketing" as const, health: "ok" as const };
  const deal: Deal = IS_DEMO ? { ...body, id: uid("d"), createdAt: at, wonAt: at, position: 0 } : await api<Deal>("/deals", { method: "POST", body });
  useCrm.setState((s) => ({ deals: [deal, ...s.deals.filter((d) => d.id !== deal.id)] }));
  if (IS_DEMO) demoProject(deal);
  else await pullProject(deal.id);
}


const raw = create<CrmState>((set, get) => ({
  // shortcut: always "all" since the top-bar switch was removed (each business has its own pages); the per-business
  // filtering in scoped() stays dormant. Delete it with businessView if the switch isn't coming back.
  businessView: "all",
  workspace: SAMPLE_WORKSPACE,
  pipelines: DEFAULT_PIPELINES,
  channels: CHANNEL_STATUS,
  routing: SAMPLE_ROUTING,
  setRouting: async (rules, asked) => {
    if (!asked && !(await confirmChange("Lead routing", [{ label: "Order of the rules" }], "New leads go to the first rule that matches."))) return false;
    const prev = get().routing;
    set({ routing: rules });
    save(api("/routing", { method: "PUT", body: { rules }, confirmed: "asked" }), () => set({ routing: prev }));
    return true;
  },
  members: MEMBERS,
  companies: COMPANIES,
  contacts: CONTACTS,
  deals: DEALS,
  lostDeals: [],
  conversations: CONVERSATIONS,
  activities: ACTIVITIES,
  tasks: TASKS,
  projects: PROJECTS,
  quotes: [],
  expenses: EXPENSES,
  finance: DEFAULT_FINANCE,
  templates: DEFAULT_TEMPLATES,
  invoices: INVOICES,
  creditNotes: [],
  leads: LEADS,

  moveDeal: (id, stage, index) => {
    const prev = get().deals;
    const prevActs = get().activities;
    const deal = prev.find((d) => d.id === id);
    if (!deal) return () => {};
    const others = prev.filter((d) => d.id !== id);
    const column = others.filter((d) => d.stage === stage).sort((a, b) => a.position - b.position);
    const at = index === undefined ? column.length : Math.max(0, Math.min(index, column.length));
    const moved: Deal = {
      ...deal,
      stage,
      wonAt: stage === "won" ? deal.wonAt ?? now() : deal.wonAt,
      health: stage === "won" && deal.stage !== "won" ? "ok" : deal.health,
    };
    column.splice(at, 0, moved);
    const reindexed = new Map(column.map((d, i) => [d.id, i]));
    const deals = [...others.map((d) => (reindexed.has(d.id) ? { ...d, position: reindexed.get(d.id)! } : d)), { ...moved, position: reindexed.get(id)! }];
    const entry =
      deal.stage !== stage
        ? record({
            type: stage === "won" ? "won" : "stage",
            dealId: id,
            companyId: deal.companyId,
            text: stage === "won" ? `confirmed ${deal.title} · ${formatCompact(deal.valuePaise)}` : `moved ${deal.title} to ${stageIn(get().pipelines, deal.business, stage).label}`,
          })
        : undefined;
    // Confirmed: the company (or couple) becomes a client — the API records it too.
    const becameClient = stage === "won" && get().companies.find((c) => c.id === deal.companyId && !c.clientSince);
    set({
      deals,
      activities: entry ? [entry.activity, ...prevActs] : prevActs,
      ...(becameClient && { companies: get().companies.map((c) => (c.id === deal.companyId ? { ...c, clientSince: now() } : c)) }),
    });
    if (becameClient) toast(`${becameClient.name} is now a client`);
    const rollback = () => {
      set({ deals: prev, activities: get().activities.filter((a) => a.id !== entry?.activity.id) });
      entry?.remove();
    };
    const request = saveDealChanges(prev, deals);
    save(request, rollback);
    // Confirmed: the API starts the project and its checklist; show them (the demo builds them here).
    if (stage === "won" && !get().projects.some((p) => p.dealId === id)) {
      if (IS_DEMO) demoProject(moved);
      else void request.then(() => pullProject(id), () => {});
    }
    return () => {
      rollback();
      save(saveDealChanges(deals, prev, "undo"), () => {});
    };
  },

  updateDeal: async (id, changes, asked) => {
    const was = get().deals.find((d) => d.id === id);
    if (!asked && !(await confirmChange(was?.title ?? "this lead", changesBetween(was, changes)))) return false;
    const prev = get().deals;
    const local = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v === null && k !== "nextFollowUpAt" && k !== "quoteUrl" ? undefined : v]));
    set({ deals: prev.map((d) => (d.id === id ? { ...d, ...local } : d)) });
    save(patch(`/deals/${id}`, changes), () => set({ deals: prev }));
    return true;
  },

  removeDeal: async (id) => {
    const { deals, tasks, activities } = get();
    set({ deals: deals.filter((d) => d.id !== id), tasks: tasks.filter((t) => t.dealId !== id), activities: activities.filter((a) => a.dealId !== id) });
    if (IS_DEMO) return true;
    try {
      await del(`/deals/${id}`);
      return true;
    } catch (e) {
      set({ deals, tasks, activities });
      toast(`Couldn't delete it — ${(e as Error).message}`);
      return false;
    }
  },

  markRead: (id) => {
    const prev = get().conversations;
    if (!prev.find((c) => c.id === id)?.unread) return;
    set({ conversations: prev.map((c) => (c.id === id ? { ...c, unread: false } : c)) });
    save(patch(`/conversations/${id}`, { unread: false }, "automatic"), () => set({ conversations: prev }));
  },
  assign: async (id, memberId) => {
    const was = get().conversations.find((c) => c.id === id);
    if (!(await confirmChange(was?.name ?? "this chat", changesBetween(was, { assigneeId: memberId })))) return false;
    const prev = get().conversations;
    set({ conversations: prev.map((c) => (c.id === id ? { ...c, assigneeId: memberId } : c)) });
    save(patch(`/conversations/${id}`, { assigneeId: memberId }), () => set({ conversations: prev }));
    return true;
  },
  reply: (id, body) =>
    set({
      conversations: get().conversations.map((c) =>
        c.id === id
          ? { ...c, unread: false, lastMessageAt: now(), messages: [...c.messages, { id: uid("m"), direction: "out", body, at: now(), authorId: ME_ID }] }
          : c,
      ),
    }),

  convert: async (id, input) => {
    const s = get();
    const conv = s.conversations.find((c) => c.id === id)!;
    const snapshot = { companies: s.companies, contacts: s.contacts, deals: s.deals, conversations: s.conversations, activities: s.activities };
    // Records this conversion creates, deleted again on undo or if a later step fails.
    const created: string[] = [];
    const removeCreated = () => Promise.all(created.reverse().map((path) => del(path, "undo")));
    try {
      let company = s.companies.find((c) => c.name === conv.company);
      if (!company) {
        company = await api<Company>("/companies", {
          method: "POST",
          body: {
            ...(conv.photo && { photo: conv.photo }),
            name: conv.company ?? conv.name,
            domain: conv.handle.includes("@") && !conv.handle.startsWith("@") ? conv.handle.split("@")[1]! : "—",
            industry: "—",
            city: input.city,
            ownerId: input.ownerId,
            tags: ["New"],
            business: input.business,
          },
        });
        created.push(`/companies/${company.id}`);
      }
      // How to reach them, from the handle: a phone, an Instagram @, an email — or nothing (a profile Instagram
      // wouldn't share), which used to send email: "" and fail as "Invalid input".
      const h = conv.handle.trim();
      const reach: { phone?: string; handle?: string; email?: string } =
        /^\+?[\d\s-]{7,}$/.test(h) ? { phone: h } : h.startsWith("@") ? { handle: h } : /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(h) ? { email: h.toLowerCase() } : {};
      // Emails are unique, so a returning sender reuses their contact.
      let contact = reach.email ? s.contacts.find((c) => c.email === reach.email) : undefined;
      if (!contact) {
        contact = await api<Contact>("/contacts", {
          method: "POST",
          body: { name: conv.name, companyId: company.id, title: "—", city: input.city, ownerId: input.ownerId, source: conv.channel, business: input.business, ...reach },
        });
        created.push(`/contacts/${contact.id}`);
      }
      const close = new Date();
      close.setDate(close.getDate() + 30);
      const deal = await api<Deal>("/deals", {
        method: "POST",
        body: {
          title: input.service,
          business: input.business,
          companyId: company.id,
          contactId: contact.id,
          stage: "new",
          valuePaise: input.valuePaise,
          closeAt: close.toISOString(),
          ownerId: input.ownerId,
          channel: conv.channel,
          health: "ok",
          position: s.deals.filter((d) => d.stage === "new").length,
          nextStep: `Reply to ${conv.name.split(" ")[0]} on ${conv.channel === "gmail" ? "email" : conv.channel === "web" ? "email" : conv.channel}.`,
        },
      });
      created.push(`/deals/${deal.id}`);
      const [co, ct, latest] = [company, contact, get()];
      const entry = record({ type: "lead", dealId: deal.id, companyId: co.id, text: `created ${deal.title} from ${conv.name}'s message` });
      set({
        companies: latest.companies.some((c) => c.id === co.id) ? latest.companies : [co, ...latest.companies],
        contacts: latest.contacts.some((c) => c.id === ct.id) ? latest.contacts : [ct, ...latest.contacts],
        deals: [...latest.deals, deal],
        conversations: latest.conversations.map((c) =>
          c.id === id ? { ...c, dealId: deal.id, contactId: ct.id, assigneeId: input.ownerId, unread: false, business: input.business } : c,
        ),
        activities: [entry.activity, ...latest.activities],
      });
      // Link the conversation to what was created (saved; the sample inbox in the demo just keeps it on screen).
      save(patch(`/conversations/${id}`, { dealId: deal.id, contactId: ct.id, assigneeId: input.ownerId, unread: false, business: input.business }, "adds"), () => {});
      return {
        deal,
        undo: () => {
          set(snapshot);
          entry.remove();
          save(Promise.all([removeCreated(), patch(`/conversations/${id}`, { dealId: null, contactId: null, assigneeId: conv.assigneeId ?? null }, "undo")]), () => {});
        },
      };
    } catch (e) {
      await removeCreated().catch(() => {});
      throw e;
    }
  },

  receive: (c) => {
    const s = get();
    set({
      conversations: [c, ...s.conversations],
      leads: [{ id: uid("l"), channel: c.channel, stage: "new", at: now() }, ...s.leads],
      lastArrival: { conversationId: c.id, channel: c.channel, at: Date.now() },
    });
  },

  toggleTask: async (id, asked) => {
    const t = get().tasks.find((x) => x.id === id);
    return !!t && get().updateTask(id, { done: !t.done, doneAt: !t.done ? now() : undefined, ...(t.status && { status: t.done ? "todo" : "done" }) }, asked);
  },
  addTask: (t) => {
    const temp: Task = { ...t, id: uid("t"), done: false };
    set({ tasks: [temp, ...get().tasks] });
    api<Task>("/tasks", { method: "POST", body: t }).then(
      (saved) => set({ tasks: get().tasks.map((x) => (x.id === temp.id ? saved : x)) }),
      (e: Error) => {
        set({ tasks: get().tasks.filter((x) => x.id !== temp.id) });
        toast(`Couldn't save the task — ${e.message}`);
      },
    );
  },
  commentOnTask: (id, body) => {
    const comment = { id: uid("c"), authorId: ME_ID, body, at: now() };
    const prev = get().tasks;
    set({ tasks: prev.map((t) => (t.id === id ? { ...t, comments: [...(t.comments ?? []), comment] } : t)) });
    save(api(`/tasks/${id}/comments`, { method: "POST", body: { body } }), () => set({ tasks: prev }));
  },
  updateProject: async (id, changes, asked) => {
    const was = get().projects.find((p) => p.id === id);
    if (!asked && !(await confirmChange(was?.name ?? "this project", changesBetween(was, changes)))) return false;
    const prev = get().projects;
    set({ projects: prev.map((p) => (p.id === id ? { ...p, ...changes } : p)) });
    // `undefined` means "clear it", which JSON can only say as null.
    const body = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v ?? null]));
    save(patch(`/projects/${id}`, body), () => set({ projects: prev }));
    return true;
  },
  updateTask: async (id, changes, asked) => {
    const task = get().tasks.find((t) => t.id === id);
    if (!asked && !(await confirmChange(task?.title ?? "this task", changesBetween(task && { ...task, priority: task.priority ?? "normal", status: task.status ?? "todo" }, changes)))) return false;
    const prev = get().tasks;
    // Show who finished it straight away; the server records the same (with its own clock).
    const was = prev.find((t) => t.id === id);
    const local = changes.done === true && !was?.done ? { doneAt: now(), doneBy: ME_ID } : changes.done === false ? { doneAt: undefined, doneBy: undefined } : {};
    set({ tasks: prev.map((t) => (t.id === id ? { ...t, ...changes, ...local } : t)) });
    // `undefined` means "clear it", which JSON can only say as null.
    const body = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v ?? null]));
    save(patch(`/tasks/${id}`, body), () => set({ tasks: prev }));
    return true;
  },
  removeTask: (id) => {
    const prev = get().tasks;
    set({ tasks: prev.filter((t) => t.id !== id) });
    save(del(`/tasks/${id}`), () => set({ tasks: prev }));
  },

  addNote: (dealId, body) => {
    const deal = get().deals.find((d) => d.id === dealId);
    get().addActivity({ type: "note", dealId, companyId: deal?.companyId, text: "added a note", body });
  },
  addActivity: (entry) => set({ activities: [record(entry).activity, ...get().activities] }),


  reassignCompanies: async (ids, ownerId) => {
    if (!(await confirmChange(count(ids.length, "client", "clients"), [{ label: "Owner", to: memberName(ownerId) }]))) return false;
    const prev = get().companies;
    set({ companies: prev.map((c) => (ids.includes(c.id) ? { ...c, ownerId } : c)) });
    save(Promise.all(ids.map((id) => patch(`/companies/${id}`, { ownerId }))), () => set({ companies: prev }));
    return true;
  },
  tagCompanies: async (ids, tag) => {
    if (!(await confirmChange(count(ids.length, "client", "clients"), [{ label: "Tag added", to: tag }]))) return false;
    const prev = get().companies;
    const next = prev.map((c) => (ids.includes(c.id) && !c.tags.includes(tag) ? { ...c, tags: [...c.tags, tag] } : c));
    set({ companies: next });
    save(Promise.all(next.filter((c, i) => c !== prev[i]).map((c) => patch(`/companies/${c.id}`, { tags: c.tags }))), () => set({ companies: prev }));
    return true;
  },
}));

/**
 * What the screens see: the store narrowed to the chosen business. A record with no business yet (e.g. a new
 * Instagram DM) shows in every view so nothing is missed. Memoised per state, so selectors stay stable.
 * Writes (getState / setState) always work on the whole store.
 */
let memo: { st?: CrmState; out?: CrmState } = {};
function scoped(st: CrmState): CrmState {
  if (memo.st === st) return memo.out!;
  const v = st.businessView;
  let out = st;
  if (v !== "all") {
    const fits = (b?: Business) => !b || b === v;
    const deals = st.deals.filter((d) => fits(d.business));
    const dealIds = new Set(deals.map((d) => d.id));
    const dealOf = (id?: string) => (id ? st.deals.find((d) => d.id === id) : undefined);
    const companies = st.companies.filter((c) => fits(c.business));
    const companyIds = new Set(companies.map((c) => c.id));
    const invoices = st.invoices.filter((i) => fits(i.business ?? dealOf(i.dealId)?.business));
    const invoiceIds = new Set(invoices.map((i) => i.id));
    out = {
      ...st,
      deals,
      companies,
      contacts: st.contacts.filter((c) => fits(c.business)),
      invoices,
      creditNotes: st.creditNotes.filter((c) => invoiceIds.has(c.invoiceId)),
      tasks: st.tasks.filter((t) => fits(t.business ?? dealOf(t.dealId)?.business)),
      projects: st.projects.filter((p) => fits(p.business)),
      quotes: st.quotes.filter((q) => fits(q.business)),
      expenses: st.expenses.filter((e) => fits(e.business)),
      conversations: st.conversations.filter((c) => fits(c.business)),
      // A meeting is on someone's day whichever business it's for, so the switch doesn't hide it.
      activities: st.activities.filter((a) => a.type === "meeting" || (a.dealId ? dealIds.has(a.dealId) : a.companyId ? companyIds.has(a.companyId) : true)),
    };
  }
  // Lost leads leave the CRM's screens (they stay in the database for later marketing): the leads, clients whose
  // every lead was lost (and who have no project), those clients' people, and the tasks, notes, quotations and
  // chats that belong to them. A chat with an unread message stays, so a lost client writing again isn't missed.
  // Invoices and expenses stay: they're the books. Decided across both businesses.
  const lost = new Set(st.deals.filter((d) => d.stage === "lost").map((d) => d.id));
  if (lost.size) {
    const live = new Set(st.deals.filter((d) => !lost.has(d.id)).map((d) => d.companyId));
    const withProject = new Set(st.projects.map((p) => p.companyId));
    const goneCos = new Set(st.deals.filter((d) => lost.has(d.id) && !live.has(d.companyId) && !withProject.has(d.companyId)).map((d) => d.companyId));
    const liveContacts = new Set(st.deals.filter((d) => !lost.has(d.id)).map((d) => d.contactId));
    const goneContacts = new Set(
      out.contacts.filter((c) => (c.companyId ? goneCos.has(c.companyId) : st.deals.some((d) => d.contactId === c.id && lost.has(d.id)) && !liveContacts.has(c.id))).map((c) => c.id),
    );
    const gone = (x: { dealId?: string; companyId?: string; projectId?: string }) => (x.dealId ? lost.has(x.dealId) : !x.projectId && !!x.companyId && goneCos.has(x.companyId));
    out = {
      ...out,
      deals: out.deals.filter((d) => !lost.has(d.id)),
      lostDeals: out.deals.filter((d) => lost.has(d.id)),
      companies: out.companies.filter((c) => !goneCos.has(c.id)),
      contacts: out.contacts.filter((c) => !goneContacts.has(c.id)),
      tasks: out.tasks.filter((t) => !gone(t)),
      activities: out.activities.filter((a) => !gone(a)),
      quotes: out.quotes.filter((q) => !gone(q)),
      conversations: out.conversations.filter((c) => c.unread || !((c.dealId && lost.has(c.dealId)) || (c.contactId && goneContacts.has(c.contactId)))),
    };
  }
  // Open tasks of a closed project aren't work any more (done ones stay as history).
  const closed = new Set(st.projects.filter((p) => p.status === "closed").map((p) => p.id));
  if (closed.size) {
    const tasks = out.tasks.filter((t) => t.done || !(t.projectId && closed.has(t.projectId)));
    if (tasks.length !== out.tasks.length) out = { ...out, tasks };
  }
  memo = { st, out };
  return out;
}

type CrmHook = {
  (): CrmState;
  <T>(selector: (s: CrmState) => T): T;
} & Pick<typeof raw, "getState" | "setState" | "subscribe" | "getInitialState">;
/** The unfiltered store: lost clients and their people included. Only the admins' Lost archive reads it. */
export const useAllCrm = raw;
export const useCrm: CrmHook = Object.assign(
  <T,>(selector?: (s: CrmState) => T) => raw((st) => (selector ? selector(scoped(st)) : scoped(st)) as T),
  { getState: raw.getState, setState: raw.setState, subscribe: raw.subscribe, getInitialState: raw.getInitialState },
) as CrmHook;
/** The business new records should get: the one being viewed, else photography. */
export const defaultBusiness = (): Business => {
  const v = raw.getState().businessView;
  return v === "all" ? "photography" : v;
};

/* ---------- lookups (non-reactive helpers for render) ---------- */
export const useWorkspace = () => useCrm((s) => s.workspace);
export const useMember = (id?: string) => useCrm((s) => s.members.find((m) => m.id === id));
export const memberName = (id?: string) => useCrm.getState().members.find((m) => m.id === id)?.name ?? "Unassigned";
/** Me as a team member — or, for the hidden support login (not on the team), the session's "Support" profile. */
export const useMe = () => {
  const member = useCrm((s) => s.members.find((m) => m.id === ME_ID));
  const session = useSession((s) => s.me);
  return (member ?? session)!;
};
export const useIsEditor = () => roleOf(useMe().role) === "editor";
export const useIsAdmin = () => roleOf(useMe().role) === "admin";
export const useIsPm = () => roleOf(useMe().role) === "pm";
export const useIsMarketer = () => roleOf(useMe().role) === "marketer";
/** Performance marketers and content strategists: clients' content, without contacts, amounts or integrations (as in the API). */
export const useWorksOnContent = () => ["marketer", "strategist"].includes(roleOf(useMe().role));
export const useWritesScripts = () => SCRIPT_ROLES.includes(roleOf(useMe().role));
export const useApprovesScripts = () => SCRIPT_APPROVERS.includes(roleOf(useMe().role));
/** What my role may do in an area (the API enforces the same table). */
export const useAccess = (area: Area) => accessOf(useMe().role, area);
/** Only roles with full access to leads and clients hand them to someone else. */
export const useCanAssign = () => useAccess("sales") === "edit";
/** Leads and clients: full access, or Sales on their own records. */
export const useCanEdit = (ownerId?: string) => {
  const me = useMe();
  const a = accessOf(me.role, "sales");
  return a === "edit" || (a === "own" && ownerId === me.id);
};
/** Same check outside React (e.g. a drag on the board). */
export const canEditNow = (ownerId?: string) => {
  const me = useCrm.getState().members.find((m) => m.id === ME_ID) ?? useSession.getState().me;
  const a = me && accessOf(me.role, "sales");
  return a === "edit" || (a === "own" && ownerId === me!.id);
};
/** Default owner for new work: me, unless I'm the support login — then the first teammate. */
/** Who tasks and projects can be given to: everyone but editors, who see only Post production. Keeps whoever holds it now. */
export const assignable = (members: Member[], current?: string) => members.filter((m) => roleOf(m.role) !== "editor" || m.id === current);
/** Who leads, clients and chats can be given to: only people whose role sees them, or they would be lost from view. */
export const leadOwners = (members: Member[], current?: string) => members.filter((m) => accessOf(m.role, "sales") !== "none" || m.id === current);
export const defaultOwnerId = () => {
  const { members } = useCrm.getState();
  return members.some((m) => m.id === ME_ID) ? ME_ID : (members[0]?.id ?? ME_ID);
};
