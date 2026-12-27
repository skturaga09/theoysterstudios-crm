/**
 * Meta Lead Ads on the studio's own Meta app and Facebook Page: each form someone submits from an ad becomes an
 * Inbox lead (channel "facebook"), routed like every other lead, with all their answers. Read-only.
 *
 * Setup: a system-user token (Business settings, never expires) with leads_retrieval, pages_manage_metadata,
 * pages_show_list and pages_read_engagement, assigned the Page. The CRM swaps it for the Page's own token and
 * subscribes the Page to the app's "leadgen" webhook; Meta then posts each new lead's id, and the CRM fetches it.
 */
import type { Db } from "mongodb";
import { routeLead, type Business, type RoutingRule } from "@pinnacle/shared";
import { storeMessage, type Doc } from "./db";
import type { Fetch } from "./instagram";
import { activeAdmins, notify } from "./notifications";

export const GRAPH = "https://graph.facebook.com/v23.0";

/** One Facebook Page per business: the Oyster Studios Page for Photography (the original doc), Pinnacle's for Marketing. */
export const LEADADS_DOC: Record<Business, string> = { photography: "leadads", marketing: "leadads:marketing" };

/** Unset `business` on the original doc = Photography; its leads become that business's. */
export type LeadAdsIntegration = { _id: string; business?: Business; pageId: string; pageName: string; pageToken: string; connectedAt: string; connectedBy: string; lastEventAt?: string };

async function graph<T>(f: Fetch, path: string, params: Record<string, string>, init?: RequestInit): Promise<T> {
  const res = await f(`${GRAPH}/${path}?${new URLSearchParams(params)}`, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number; error_subcode?: number } };
  if (!res.ok || body.error) throw new Error(body.error?.message ? `${body.error.message}${body.error.code ? ` (Meta code ${[body.error.code, body.error.error_subcode].filter(Boolean).join("/")})` : ""}` : `Meta returned ${res.status}`);
  return body;
}

/** Checks the token can reach the Page, gets the Page's own token, and turns on lead notifications for it. */
export async function connectPage(f: Fetch, pageId: string, token: string) {
  const page = await graph<{ id: string; name: string; access_token?: string }>(f, pageId, { fields: "name,access_token", access_token: token });
  // A Page token answers without access_token; a system-user or user token returns the Page's own.
  const pageToken = page.access_token ?? token;
  await graph(f, `${pageId}/subscribed_apps`, { subscribed_fields: "leadgen", access_token: pageToken }, { method: "POST" });
  return { pageId: page.id, pageName: page.name, pageToken };
}

type Field = { name: string; values?: string[] };
type Lead = { id: string; created_time?: string; field_data?: Field[]; ad_name?: string; campaign_name?: string; form_id?: string };

/** "full_name" → "Full name"; Meta's standard keys get their plain names. */
const LABEL: Record<string, string> = { full_name: "Name", first_name: "First name", last_name: "Last name", email: "Email", phone_number: "Phone", city: "City", company_name: "Company", job_title: "Job title" };
const labelOf = (k: string) => LABEL[k] ?? k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());

/** Name, email, phone, city and every other answer from a lead's form. */
export function readLead(lead: Lead) {
  const get = (k: string) => lead.field_data?.find((x) => x.name === k)?.values?.[0]?.trim() || undefined;
  const name = get("full_name") ?? ([get("first_name"), get("last_name")].filter(Boolean).join(" ") || undefined);
  const answers = (lead.field_data ?? []).filter((x) => x.values?.[0]?.trim()).map((x) => `${labelOf(x.name)}: ${x.values!.join(", ")}`);
  const from = [lead.campaign_name && `campaign ${lead.campaign_name}`, lead.ad_name && `ad ${lead.ad_name}`].filter(Boolean).join(", ");
  return { name, email: get("email")?.toLowerCase(), phone: get("phone_number"), city: get("city") ?? "", company: get("company_name"), body: `Lead form${from ? ` (${from})` : ""}\n\n${answers.join("\n")}` };
}

type Payload = { object?: string; entry?: { id?: string; changes?: { field?: string; value?: { leadgen_id?: string; form_id?: string; page_id?: string; created_time?: number } }[] }[] };

/**
 * Each new lead once (Meta may send it twice): fetch it with the Page token and file it in Inbox. Someone who
 * fills a form again joins their earlier conversation (matched by email or phone). When Meta won't give a lead's
 * answers, the admins are told once, the other leads still go in, and the error makes Meta send that one again.
 */
export async function handleLeadgen(db: Db, f: Fetch, payload: Payload) {
  if (payload.object !== "page") return { stored: 0 };
  const integrations = db.collection<LeadAdsIntegration>("integrations");
  const pages = await integrations.find({ _id: { $in: Object.values(LEADADS_DOC) } }).toArray();
  const seen = db.collection<{ _id: string }>("seenMessages");
  const heard = new Set<string>();
  let stored = 0;
  let failed: Error | undefined;
  for (const entry of payload.entry ?? []) {
    const la = pages.find((p) => p.pageId === entry.id); // only connected Pages
    if (!la) continue;
    const business = la.business ?? "photography";
    for (const ch of entry.changes ?? []) {
      const id = ch.field === "leadgen" ? ch.value?.leadgen_id : undefined;
      if (!id || (await seen.findOne({ _id: `leadads:${id}` }))) continue; // Meta sends some twice
      let lead: Lead;
      try {
        lead = await graph<Lead>(f, id, { fields: "created_time,field_data,ad_name,campaign_name,form_id", access_token: la.pageToken });
      } catch (e) {
        failed = new Error(`Facebook lead ${id} (form ${ch.value?.form_id ?? "unknown"}): ${(e as Error).message}`);
        const { upsertedCount } = await seen.updateOne({ _id: `leadads-missed:${id}` }, { $setOnInsert: { at: new Date().toISOString() } as never }, { upsert: true });
        if (upsertedCount) await notify(db, await activeAdmins(db), { kind: "lead", text: `Facebook hasn't shared the details of a new lead from ${la.pageName}. The CRM keeps trying for a day; if it isn't in Inbox soon, look in Meta's Leads Centre (lead ${id})` });
        continue;
      }
      const l = readLead(lead);
      const at = lead.created_time ? new Date(lead.created_time).toISOString() : new Date().toISOString();
      const message = { id, direction: "in", body: l.body, at };
      const key = l.email ?? l.phone?.replace(/\D/g, "") ?? id;
      // Someone who fills in forms for both businesses gets a lead for each; Photography keeps the plain key (older leads).
      const externalId = business === "marketing" ? `marketing:${key}` : key;
      const fresh = await storeMessage(db, `leadads:${id}`, { channel: "facebook", externalId }, message, { lastMessageAt: at, unread: true }, async () => {
        const rules = (await db.collection<{ _id: string; rules: RoutingRule[] }>("routing").findOne({ _id: "rules" }))?.rules ?? [];
        const active = new Set((await db.collection<Doc>("members").find({ status: { $ne: "removed" } }, { projection: { _id: 1 } }).toArray()).map((x) => x._id));
        const contact = l.email ? await db.collection<Doc>("contacts").findOne({ email: l.email }) : null;
        return {
          name: l.name ?? l.email ?? l.phone ?? "Lead Ads enquiry",
          handle: l.phone ?? l.email ?? "",
          city: l.city,
          ...(l.company && { company: l.company }),
          ...(contact && { contactId: contact._id }),
          unread: true,
          lastMessageAt: at,
          createdAt: at,
          business,
          page: la.pageName,
          assigneeId: routeLead(rules, { channel: "facebook", city: l.city }, (m) => active.has(m)),
        };
      });
      if (!fresh) continue;
      heard.add(la._id);
      stored++;
    }
  }
  if (heard.size) await integrations.updateMany({ _id: { $in: [...heard] } }, { $set: { lastEventAt: new Date().toISOString() } });
  if (failed) throw failed;
  return { stored };
}
