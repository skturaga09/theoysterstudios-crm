import { api } from "../lib/api";
import { useCrm } from "./store";
import { BUSINESS_SHORT, type Business, type FinanceSettings, type Pipelines, type RoutingRule, type Templates } from "@pinnacle/shared";
import type { ChannelStatus } from "./seed";
import type { Workspace } from "@pinnacle/shared/schemas";
import type { Activity, Company, Contact, Conversation, CreditNote, Deal, Expense, Invoice, Member, Project, Quote, Task } from "./types";

export type LeadAdsPageStatus = { business: Business; pageName: string; connectedAt?: string; lastEventAt?: string };
export type InstagramAccountStatus = { business: Business; username: string; lastEventAt?: string; tokenExpiresAt?: string; connectedAt?: string; refreshError?: string };
export type GoogleAccountStatus = { email: string; connectedBy: string; connectedAt: string; lastSyncAt?: string; error?: string };
export type IntegrationStatus = {
  /** One account per business (TheOysterStudios → Photography, Pinnacle → Marketing). */
  instagram: { connected: boolean; accounts: InstagramAccountStatus[] };
  razorpay: { ready: boolean; webhook: boolean };
  /** `marketing` = Pinnacle's own number is saved too. */
  whatsapp: { connected: boolean; marketing?: boolean; lastEventAt?: string };
  /** One Facebook Page per business. */
  leadads?: { connected: boolean; pages: LeadAdsPageStatus[] };
  /** `ready` = an admin has saved the Google keys, so people can connect their accounts. */
  google: { ready: boolean; accounts: GoogleAccountStatus[] };
};

/** Connected channels in the shape the sidebar and Integrations page show. */
export function channelsFrom(s: IntegrationStatus): ChannelStatus[] {
  const minsAgo = (iso?: string) => (iso ? Math.max(0, Math.round((Date.now() - +new Date(iso)) / 60_000)) : 0);
  const out: ChannelStatus[] = [];
  const accts = s.google.accounts;
  if (accts.length) {
    const broken = accts.find((a) => a.error);
    const latest = accts.map((a) => a.lastSyncAt ?? a.connectedAt).sort().at(-1);
    const account = accts.length === 1 ? accts[0]!.email : `${accts[0]!.email} +${accts.length - 1}`;
    const base = { status: broken ? ("warn" as const) : ("ok" as const), lastEventMin: minsAgo(latest), account, note: broken ? `${broken.email}: ${broken.error}` : undefined };
    out.push({ channel: "gmail", label: "Gmail", ...base }, { channel: "calendar", label: "Calendar", ...base });
  }
  const igs = s.instagram.accounts ?? [];
  if (igs.length) {
    const lapsing = (a: InstagramAccountStatus) => !!a.tokenExpiresAt && +new Date(a.tokenExpiresAt) - Date.now() < 7 * 86_400_000;
    const trouble = igs.find((a) => a.refreshError || lapsing(a));
    const latest = igs.map((a) => a.lastEventAt).filter(Boolean).sort().at(-1);
    out.push({
      channel: "instagram",
      label: "Instagram",
      status: trouble ? "warn" : "ok",
      lastEventMin: minsAgo(latest ?? igs.map((a) => a.connectedAt).sort().at(-1)),
      waiting: !latest,
      account: igs.map((a) => `@${a.username} (${BUSINESS_SHORT[a.business]})`).join(" · "),
      note: trouble
        ? `@${trouble.username}: ${trouble.tokenExpiresAt && +new Date(trouble.tokenExpiresAt) < Date.now() ? "Instagram's access has lapsed" : lapsing(trouble) ? "Instagram's access is about to lapse" : `couldn't renew Instagram's access (${trouble.refreshError})`}. Open Manage accounts and click Reconnect on it.`
        : !latest
          ? "No DMs have reached the CRM yet. In your Meta app: Configure webhooks → Verify and save with this CRM's callback URL and verify token, turn on the messages field, and switch the app to Live. In Instagram: Message controls → Connected tools → Allow access to messages. Test from a different Instagram account."
          : undefined,
    });
  }
  const pages = s.leadads?.pages ?? [];
  if (pages.length) {
    const latest = pages.map((p) => p.lastEventAt).filter(Boolean).sort().at(-1);
    out.push({
      channel: "facebook",
      label: "Lead Ads",
      status: "ok",
      lastEventMin: minsAgo(latest ?? pages.map((p) => p.connectedAt).sort().at(-1)),
      waiting: !latest,
      account: pages.map((p) => `${p.pageName} (${BUSINESS_SHORT[p.business]})`).join(" · "),
      note: latest ? undefined : "No leads have arrived yet. Check the Page webhook (leadgen field), Leads access for the CRM app, and send one with Meta's Lead Ads Testing Tool.",
    });
  }
  if (s.whatsapp.connected) {
    out.push({ channel: "whatsapp", label: "WhatsApp", status: "ok", lastEventMin: minsAgo(s.whatsapp.lastEventAt), waiting: !s.whatsapp.lastEventAt, account: s.whatsapp.marketing ? "Photography and Marketing numbers" : "WhatsApp Cloud API" });
  }
  return out;
}

/**
 * Replaces every sample with real data: workspace, team, companies, contacts, deals, invoices, tasks,
 * activity, Inbox conversations (from the connected channels) and channel status. Lead history starts empty.
 */
export async function loadCrm(role?: string) {
  // Editors work from Post production alone: the API refuses them the rest, so clear the samples and stop there.
  if (role === "editor") {
    const [workspace, members, companies] = await Promise.all([api<Workspace>("/workspace"), api<Member[]>("/members"), api<Company[]>("/companies")]);
    useCrm.setState({ workspace, members, companies, contacts: [], deals: [], invoices: [], tasks: [], activities: [], routing: [], projects: [], quotes: [], expenses: [], creditNotes: [], conversations: [], leads: [], channels: [] });
    return;
  }
  const [workspace, members, companies, contacts, deals, invoices, tasks, activities, routing, creditNotes, conversations, integrations, pipelines, projects, templates, quotes, expenses, finance] = await Promise.all([
    api<Workspace>("/workspace"),
    api<Member[]>("/members"),
    api<Company[]>("/companies"),
    api<Contact[]>("/contacts"),
    api<Deal[]>("/deals"),
    api<Invoice[]>("/invoices"),
    api<Task[]>("/tasks"),
    api<Activity[]>("/activities"),
    api<{ rules: RoutingRule[] }>("/routing"),
    api<CreditNote[]>("/credit-notes"),
    api<Conversation[]>("/conversations"),
    api<IntegrationStatus>("/integrations"),
    api<Pipelines>("/pipelines"),
    api<Project[]>("/projects"),
    api<Templates>("/project-templates"),
    api<Quote[]>("/quotes"),
    api<Expense[]>("/expenses"),
    api<FinanceSettings>("/finance-settings"),
  ]);
  useCrm.setState(() => ({
    workspace,
    members,
    companies,
    contacts,
    deals,
    invoices,
    tasks,
    activities,
    routing: routing.rules,
    pipelines,
    projects,
    templates,
    quotes,
    expenses,
    finance,
    creditNotes,
    conversations,
    leads: [],
    channels: channelsFrom(integrations),
  }));
}
