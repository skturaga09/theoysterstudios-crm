import { saveStaffFile } from "./staff";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { buildApp } from "./app";
import { leadAlerts, morningSummary } from "./notifications";
import { ensureAdmin, type Verify } from "./auth";
import { syncGoogle } from "./google";
import { invoiceTotals, istDay } from "@pinnacle/shared";
import { billSubscriptions } from "./subscriptions";
import { refreshToken } from "./instagram";
import { connect } from "./db";
import { financialYear } from "./invoices";

const ADMIN = "owner@theoysterstudios.in";
const SUPPORT = "dev@gmail.com";
/** Stand-in for Google: "ok:<email>" is a verified sign-in, "unverified:<email>" isn't, anything else is a bad token. */
/** Stand-in for Instagram's servers: records calls and answers like the real endpoints. */
const igCalls: string[] = [];
const sent: { url: string; body: Record<string, unknown> }[] = [];
const igAuth: string[] = []; // which account's token each Instagram reply used
const fakeInstagram: typeof fetch = async (input, init) => {
  const url = String(input);
  igCalls.push(`${init?.method ?? "GET"} ${url.split("?")[0]}`);
  const ok = (body: object) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  // Sign-in code "pin" is Pinnacle (the Marketing account); any other code is TheOysterStudios.
  if (url.startsWith("https://api.instagram.com/oauth/access_token")) return String(init?.body).includes("code=pin") ? ok({ access_token: "short-pin", user_id: 1 }) : ok({ access_token: "short-token", user_id: 17841400000000001 });
  if (url.startsWith("https://graph.instagram.com/access_token")) return ok({ access_token: url.includes("short-pin") ? "LONG-PIN" : "LONG-SECRET-TOKEN", token_type: "bearer", expires_in: 5184000 });
  if (url.startsWith("https://graph.instagram.com/refresh_access_token")) return ok({ access_token: "RENEWED-TOKEN", token_type: "bearer", expires_in: 5184000 });
  if (url.startsWith("https://graph.instagram.com/me/subscribed_apps")) return ok({ success: true });
  if (url.startsWith("https://graph.instagram.com/me?")) return ok(url.includes("LONG-PIN") ? { user_id: "17841400000000002", username: "pinnacle" } : { user_id: "17841400000000001", username: "theoysterstudios" });
  if (url.startsWith("https://graph.instagram.com/v21.0/me/messages")) igAuth.push(String((init?.headers as Record<string, string>).authorization));
  if (url.startsWith("https://graph.instagram.com/v21.0/me/messages")) return ok({ recipient_id: "x", message_id: `ig-out-${igCalls.length}` });
  if (url.startsWith("https://graph.instagram.com/")) return ok({ name: "Riya Mehta", username: "riya.m" }); // a DM sender's profile
  // Meta Lead Ads: the Page, its lead subscription, and one lead's answers.
  if (url.startsWith("https://graph.facebook.com/v23.0/1234567890123?")) return ok({ id: "1234567890123", name: "The Oyster Studios", access_token: "PAGE-SECRET-TOKEN" });
  if (url.startsWith("https://graph.facebook.com/v23.0/1234567890123/subscribed_apps")) return ok({ success: true });
  if (url.startsWith("https://graph.facebook.com/v23.0/5550001112223?")) return ok({ id: "5550001112223", name: "Pinnacle", access_token: "PIN-PAGE-TOKEN" });
  if (url.startsWith("https://graph.facebook.com/v23.0/5550001112223/subscribed_apps")) return ok({ success: true });
  if (url === "https://generativelanguage.googleapis.com/v1beta/interactions") {
    sent.push({ url, body: JSON.parse(String(init?.body)) });
    if ((init?.headers as Record<string, string>)["x-goog-api-key"]?.startsWith("bad")) return new Response(JSON.stringify([{ error: { code: 400, details: [{ reason: "API_KEY_INVALID" }] } }]), { status: 400 });
    const text = JSON.stringify({ parts: [{ id: "hook", text: " Knees hurt? " }, { id: "sneaky", text: "x" }], hooks: ["Stairs hard?", 7] });
    return ok({ status: "completed", steps: [{ type: "thought", content: [{ type: "text", text: "hmm" }] }, { type: "model_output", content: [{ type: "text", text }] }] });
  }
  if (url.startsWith("https://graph.facebook.com/v23.0/LEADGONE")) return new Response(JSON.stringify({ error: { message: "Unsupported request - method type: get", code: 100 } }), { status: 400 });
  if (url.startsWith("https://graph.facebook.com/v23.0/LEAD")) return ok({ id: "LEAD1", created_time: "2026-11-22T10:00:00+0000", campaign_name: "Wedding season", field_data: [{ name: "full_name", values: ["Ananya Rao"] }, { name: "email", values: ["Ananya@Example.com"] }, { name: "phone_number", values: ["+919800011122"] }, { name: "city", values: ["Mysuru"] }, { name: "wedding_date", values: ["Feb 2027"] }] });
  // Razorpay and WhatsApp Cloud API stand-ins: record the request bodies too.
  if (url === "https://api.razorpay.com/v1/payment_links") {
    sent.push({ url, body: JSON.parse(String(init?.body)) });
    return ok({ id: `plink_${sent.length}`, short_url: `https://rzp.io/i/test${sent.length}` });
  }
  if (url.startsWith("https://graph.facebook.com/v23.0/") && url.endsWith("/messages")) {
    const body = JSON.parse(String(init?.body));
    sent.push({ url, body });
    if (body.to === "910000000000") return new Response(JSON.stringify({ error: { code: 131047, message: "Re-engagement message" } }), { status: 400 });
    return ok({ messages: [{ id: `wamid.${sent.length}` }] });
  }
  return new Response("{}", { status: 404 });
};

/** Stand-in for Google: one mailbox's history and messages, a calendar, and the token endpoints. */
const g = {
  calls: [] as string[],
  scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.file",
  history: [] as { id: string; labelIds: string[] }[],
  messages: {} as Record<string, object>,
  events: [] as object[],
};
const b64 = (s: string) => Buffer.from(s).toString("base64url");
const gmailMsg = (id: string, from: string, opts: { to?: string; label?: string; subject?: string; body?: string; mid?: string; extra?: { name: string; value: string }[] } = {}) => ({
  id, threadId: `t-${id}`, labelIds: [opts.label ?? "INBOX"], internalDate: String(Date.parse("2026-10-14T10:00:00Z")), snippet: "snippet",
  payload: { mimeType: "multipart/alternative", headers: [{ name: "From", value: from }, { name: "To", value: opts.to ?? "studio@theoysterstudios.com" }, { name: "Subject", value: opts.subject ?? "Enquiry" }, { name: "Message-ID", value: opts.mid ?? `<${id}@mail>` }, ...(opts.extra ?? [])],
    parts: [{ mimeType: "text/plain", body: { data: b64(opts.body ?? "Hello") } }, { mimeType: "text/html", body: { data: b64("<p>Hello</p>") } }] },
});
const fakeGoogle: typeof fetch = async (input, init) => {
  const url = String(input);
  g.calls.push(`${init?.method ?? "GET"} ${url.split("?")[0]}`);
  const ok = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const form = new URLSearchParams(String(init?.body ?? ""));
  if (url === "https://oauth2.googleapis.com/token" && form.get("grant_type") === "authorization_code") return ok({ access_token: "G-ACCESS", refresh_token: "G-REFRESH-SECRET", expires_in: 3599, scope: g.scope });
  if (url === "https://oauth2.googleapis.com/token" && form.get("grant_type") === "refresh_token") return ok({ access_token: "G-ACCESS-2", expires_in: 3599 });
  if (url.startsWith("https://oauth2.googleapis.com/revoke")) return ok({});
  if (url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/profile")) return ok({ emailAddress: "studio@theoysterstudios.com", historyId: "100" });
  if (url.startsWith("https://gmail.googleapis.com/gmail/v1/users/me/history")) return ok({ historyId: "200", history: g.history.map((m) => ({ messagesAdded: [{ message: m }] })) });
  const msg = url.match(/users\/me\/messages\/([^?]+)/);
  if (msg) return g.messages[msg[1]!] ? ok(g.messages[msg[1]!]!) : ok({}, 404);
  if (url.startsWith("https://www.googleapis.com/calendar/v3/calendars/primary/events") && init?.method === "POST") {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return ok({ id: "ev-meet-1", htmlLink: "https://calendar.google.com/event?eid=1", hangoutLink: "https://meet.google.com/abc-defg-hij" });
  }
  if (url.startsWith("https://www.googleapis.com/calendar/v3/calendars/primary/events")) return ok({ items: g.events, nextSyncToken: "sync-2" });
  if (url.startsWith("https://www.googleapis.com/drive/v3/files")) return ok({ id: "drive-folder-1", webViewLink: "https://drive.google.com/drive/folders/drive-folder-1" });
  return fakeInstagram(input, init);
};

const verify: Verify = async (t) => {
  const [kind, email] = t.split(":");
  if (kind === "ok") return { email, email_verified: true, name: "Name From Google", picture: "https://p/x.png" };
  if (kind === "unverified") return { email, email_verified: false };
  throw new Error("bad token");
};
let rs: MongoMemoryReplSet | undefined;
let app: ReturnType<typeof buildApp>;
let close: () => Promise<void>;
let deps: Omit<Parameters<typeof buildApp>[0], "verify">;

beforeAll(async () => {
  // TEST_MONGODB_URI runs the suite against a real (throwaway!) Firestore database; it writes test data.
  const uri = process.env.TEST_MONGODB_URI ?? (rs = await MongoMemoryReplSet.create({ replSet: { count: 1 } })).getUri();
  const { client, db } = await connect(uri);
  if (process.env.TEST_MONGODB_URI) await Promise.all(["companies", "contacts", "deals", "invoices", "counters", "members", "workspace", "tasks", "activities", "routing", "creditNotes", "setup", "integrations", "conversations", "seenMessages", "googleAccounts", "pipelines", "projects", "templates", "quotes", "expenses", "financeSettings", "notifications", "notificationPreferences", "calendarFeeds", "portalLinks", "signLinks", "photos", "freelancers", "salaries", "content", "staffDetails", "staffFiles", "staffFileChunks"].map((c) => db.collection(c).deleteMany({})));
  await ensureAdmin(db, ADMIN);
  deps = { db, client, supportEmails: [SUPPORT] };
  app = buildApp({ ...deps, verify, fetch: fakeGoogle });
  close = async () => { await app.close(); await client.close(); await rs?.stop(); };
}, 600_000); // first run against Firestore builds indexes (~75s each, in parallel)
afterAll(() => close?.());

const call = (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object, token = `ok:${ADMIN}`) =>
  app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });

describe("auth", () => {
  it("needs a verified Google sign-in on the team list; healthz is open", async () => {
    expect((await app.inject({ url: "/healthz" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/deals" })).statusCode).toBe(401);
    expect((await call("GET", "/deals", undefined, "garbage")).statusCode).toBe(401);
    expect((await call("GET", "/deals", undefined, `unverified:${ADMIN}`)).statusCode).toBe(401);
    expect((await call("GET", "/deals", undefined, "ok:stranger@gmail.com")).json()).toMatchObject({ error: "not_on_team" });
    expect((await call("GET", "/api/deals")).statusCode).toBe(200); // /api prefix used by the web app
  });

  it("first sign-in activates the admin and takes name + photo from Google", async () => {
    const me = (await call("GET", "/api/me")).json();
    expect(me).toMatchObject({ email: ADMIN, role: "admin", status: "active", name: "Name From Google", photoURL: "https://p/x.png" });
  });

  it("admins manage the team; removal cuts access immediately", async () => {
    const riya = "riya@gmail.com";
    const added = await call("POST", "/members", { email: " Riya@Gmail.com ", role: "sales" });
    expect(added.statusCode).toBe(201);
    const id = added.json().id;
    expect(added.json()).toMatchObject({ email: riya, name: "Riya", status: "invited" });
    expect((await call("POST", "/members", { email: riya })).statusCode).toBe(409);
    expect((await call("GET", "/me", undefined, `ok:${riya}`)).json().status).toBe("active");
    // Only admins manage the team.
    expect((await call("POST", "/members", { email: "x@gmail.com" }, `ok:${riya}`)).statusCode).toBe(403);
    expect((await call("PATCH", `/members/${id}`, { role: "pm" })).json().role).toBe("pm");
    expect((await call("DELETE", `/members/${id}`)).statusCode).toBe(204);
    expect((await call("GET", "/deals", undefined, `ok:${riya}`)).statusCode).toBe(403);
    expect((await call("GET", "/members")).json().map((m: { email: string }) => m.email)).toEqual([ADMIN]);
    // Re-adding restores the same record.
    expect((await call("POST", "/members", { email: riya })).json().id).toBe(id);
  });

  it("support signs in as a hidden admin that is never stored or listed", async () => {
    const me = (await call("GET", "/me", undefined, `ok:${SUPPORT}`)).json();
    expect(me).toMatchObject({ id: "support", name: "Support", role: "admin", email: "" });
    expect(JSON.stringify((await call("GET", "/members", undefined, `ok:${SUPPORT}`)).json())).not.toContain(SUPPORT);
    expect((await call("POST", "/members", { email: "new@gmail.com" }, `ok:${SUPPORT}`)).statusCode).toBe(201);
    expect((await call("DELETE", "/members/support")).statusCode).toBe(404);
  });

  it("saves lead routing rules; admins only; owners must be on the team", async () => {
    expect((await call("GET", "/routing")).json()).toEqual({ rules: [] });
    const meId = (await call("GET", "/me")).json().id;
    const rules = [{ id: "r1", channel: "instagram", ownerId: meId }, { id: "r2", city: "Goa", minPaise: 100000000, ownerId: meId }];
    expect((await call("PUT", "/routing", { rules })).json().rules).toHaveLength(2);
    expect((await call("GET", "/routing")).json().rules[1]).toMatchObject({ city: "Goa", minPaise: 100000000 });
    expect((await call("PUT", "/routing", { rules: [{ id: "x", ownerId: meId }] })).statusCode).toBe(400); // no condition
    expect((await call("PUT", "/routing", { rules: [{ id: "x", channel: "web", ownerId: "ghost" }] })).statusCode).toBe(422);
    await call("POST", "/members", { email: "seller@gmail.com" });
    expect((await call("PUT", "/routing", { rules }, "ok:seller@gmail.com")).statusCode).toBe(403);
  });

  it("imports companies and contacts, skipping bad rows and duplicates with a reason", async () => {
    const co = await call("POST", "/import/companies", {
      rows: [
        { name: "Halcyon Hotels", city: "Goa", ownerId: "sr", tags: ["Retainer"] },
        { name: "halcyon hotels", ownerId: "sr" }, // same name, other case
        { name: "", ownerId: "sr" },
        { name: "Marrow & Co", gstin: "not-a-gstin", ownerId: "sr" },
      ],
    });
    expect(co.json().created).toBe(1);
    expect(co.json().skipped.map((s: { row: number }) => s.row)).toEqual([2, 3, 4]);
    const ct = await call("POST", "/import/contacts", {
      rows: [
        { name: "Riya Mehta", email: "Riya@Halcyon.in", companyName: "HALCYON HOTELS", ownerId: "sr", source: "instagram" },
        { name: "Arjun", email: "riya@halcyon.in", ownerId: "sr", source: "web" }, // duplicate email
        { name: "Neha", companyName: "Brand New Co", ownerId: "sr", source: "referral" },
        { name: "Bad", email: "nope", ownerId: "sr", source: "web" },
      ],
    });
    expect(ct.json()).toMatchObject({ created: 2, companiesCreated: 1 });
    expect(ct.json().skipped.map((s: { row: number }) => s.row)).toEqual([2, 4]);
    const contacts = (await call("GET", "/contacts")).json();
    const halcyon = (await call("GET", "/companies")).json().find((c: { name: string }) => c.name === "Halcyon Hotels");
    expect(contacts.find((c: { name: string }) => c.name === "Riya Mehta").companyId).toBe(halcyon.id); // matched existing company
    await call("POST", "/members", { email: "importer@gmail.com" });
    expect((await call("POST", "/import/companies", { rows: [{ name: "X", ownerId: "sr" }] }, "ok:importer@gmail.com")).statusCode).toBe(403);
  });

  it("enforces roles: Sales work on their own records; invoices are view-only for them", async () => {
    const add = async (email: string, role: string) => (await call("POST", "/members", { email, role })).json().id as string;
    const meera = await add("meera@gmail.com", "sales");
    const kabir = await add("kabir@gmail.com", "sales");
    const as = (who: string) => `ok:${who}@gmail.com`;
    const deal = (ownerId: string) => ({ title: "Shoot", companyId: "c1", valuePaise: 100, closeAt: "2026-12-01T00:00:00+05:30", ownerId, channel: "instagram" });

    const mine = (await call("POST", "/deals", deal(meera), as("meera"))).json();
    expect((await call("POST", "/deals", deal(kabir), as("meera"))).statusCode).toBe(403); // can't create for someone else
    const kabirs = (await call("POST", "/deals", deal(kabir), as("kabir"))).json();
    expect((await call("PATCH", `/deals/${mine.id}`, { stage: "proposal" }, as("meera"))).statusCode).toBe(200);
    expect((await call("PATCH", `/deals/${kabirs.id}`, { stage: "proposal" }, as("meera"))).statusCode).toBe(403); // not hers
    expect((await call("PATCH", `/deals/${mine.id}`, { ownerId: kabir }, as("meera"))).statusCode).toBe(403); // can't reassign
    expect((await call("PATCH", `/deals/${mine.id}`, { ownerId: kabir })).statusCode).toBe(200); // admins can
    expect((await call("DELETE", `/deals/${kabirs.id}`, undefined, as("meera"))).statusCode).toBe(403);

    // Invoices: Sales may look, not touch.
    expect((await call("GET", "/invoices", undefined, as("meera"))).statusCode).toBe(200);
    expect((await call("POST", "/invoices", { companyId: "c1", dueAt: "2026-12-01T00:00:00+05:30", supply: "intra", lines: [{ desc: "x", sac: "998391", qty: 1, ratePaise: 1 }] }, as("meera"))).statusCode).toBe(403);

    // With "Sales see everyone's leads" off, Meera sees only her own deals and their tasks.
    expect((await call("GET", "/deals", undefined, as("meera"))).json().some((d: { id: string }) => d.id === kabirs.id)).toBe(true);
    const ws = (await call("GET", "/workspace")).json();
    await call("PUT", "/workspace", { ...ws, membersSeeAllDeals: false });
    await call("POST", "/tasks", { title: "Kabir's follow-up", dueAt: "2026-12-01T00:00:00+05:30", assigneeId: kabir, dealId: kabirs.id }, as("kabir"));
    const seen = (await call("GET", "/deals", undefined, as("meera"))).json().map((d: { id: string }) => d.id);
    expect(seen).not.toContain(kabirs.id);
    expect((await call("GET", `/deals/${kabirs.id}`, undefined, as("meera"))).statusCode).toBe(404);
    expect((await call("GET", "/tasks", undefined, as("meera"))).json().some((t: { title: string }) => t.title === "Kabir's follow-up")).toBe(false);
    expect((await call("GET", "/deals")).json().map((d: { id: string }) => d.id)).toContain(kabirs.id); // admins see all
    await call("PUT", "/workspace", { ...ws, membersSeeAllDeals: true });
  });

  it("gives each of the five roles its own access; old role names become Sales", async () => {
    const add = async (email: string, role: string) => (await call("POST", "/members", { email, role })).json().id as string;
    const as = (who: string) => `ok:${who}@gmail.com`;
    const seller = await add("seema@gmail.com", "sales");
    await add("pm@gmail.com", "pm");
    await add("accounts@gmail.com", "finance");
    const raj = await add("raj@gmail.com", "crew");
    expect((await call("POST", "/members", { email: "fresh@gmail.com" })).json().role).toBe("crew"); // least access by default

    const co = (await call("POST", "/companies", { name: "Isha & Dev", ownerId: seller, business: "photography" })).json();
    const other = (await call("POST", "/companies", { name: "Someone else", ownerId: seller })).json();
    const d = (await call("POST", "/deals", { title: "Isha & Dev wedding", companyId: co.id, valuePaise: 1, closeAt: "2027-01-10T00:00:00+05:30", ownerId: seller, channel: "instagram", business: "photography", stage: "won", eventDate: "2027-01-10" })).json();
    const p = (await call("GET", `/projects?dealId=${d.id}`)).json()[0];
    const tasks = (await call("GET", `/tasks?projectId=${p.id}`)).json() as { id: string; title: string }[];

    // Crew: nothing until they're on a project; then that project, its client and its tasks — no leads, no money.
    expect((await call("GET", "/projects", undefined, as("raj"))).json()).toEqual([]);
    for (const path of ["/deals", "/invoices", "/credit-notes", "/conversations", "/activities"]) expect((await call("GET", path, undefined, as("raj"))).json()).toEqual([]);
    await call("PATCH", `/projects/${p.id}`, { crew: [{ memberId: raj, role: "Candid photographer" }] });
    expect((await call("GET", "/projects", undefined, as("raj"))).json().map((x: { id: string }) => x.id)).toEqual([p.id]);
    const theirClients = (await call("GET", "/companies", undefined, as("raj"))).json().map((x: { id: string }) => x.id);
    expect(theirClients).toContain(co.id);
    expect(theirClients).not.toContain(other.id);
    expect((await call("GET", `/tasks?projectId=${p.id}`, undefined, as("raj"))).json()).toHaveLength(tasks.length);
    const t = tasks[0]!;
    expect((await call("PATCH", `/tasks/${t.id}`, { status: "in_progress" }, as("raj"))).statusCode).toBe(403); // not given to him
    await call("PATCH", `/tasks/${t.id}`, { assigneeId: raj });
    expect((await call("PATCH", `/tasks/${t.id}`, { status: "done" }, as("raj"))).json().done).toBe(true);
    expect((await call("PATCH", `/tasks/${t.id}`, { assigneeId: seller }, as("raj"))).statusCode).toBe(403);
    expect((await call("POST", `/tasks/${t.id}/comments`, { body: "Done, uploaded" }, as("raj"))).statusCode).toBe(201);
    expect((await call("PATCH", `/projects/${p.id}`, { status: "delivered" }, as("raj"))).statusCode).toBe(403);
    expect((await call("POST", "/deals", { title: "x", companyId: co.id, valuePaise: 1, closeAt: "2027-01-10T00:00:00+05:30", ownerId: raj, channel: "web" }, as("raj"))).statusCode).toBe(403);
    // Crew can't comment on tasks they can't see.
    const hidden = (await call("POST", "/tasks", { title: "Internal", dueAt: "2027-01-01T10:00:00+05:30", assigneeId: seller })).json();
    expect((await call("POST", `/tasks/${hidden.id}/comments`, { body: "hi" }, as("raj"))).statusCode).toBe(404);

    // Project manager: runs projects and templates; sees leads but doesn't change them; no invoices.
    expect((await call("PATCH", `/projects/${p.id}`, { status: "delivered" }, as("pm"))).statusCode).toBe(200);
    expect((await call("PATCH", `/tasks/${t.id}`, { assigneeId: seller }, as("pm"))).statusCode).toBe(200);
    // Every detail of a task can be edited later; null takes it off its client, its start date or its lead.
    const loose = (await call("POST", "/tasks", { title: "Cal lsheet", dueAt: "2027-01-01T11:00:00+05:30", assigneeId: raj, companyId: p.companyId, startAt: "2026-12-30T09:00:00+05:30" })).json();
    const edited = (await call("PATCH", `/tasks/${loose.id}`, { title: "Call sheet", dueAt: "2027-01-02T09:30:00+05:30", priority: "high", companyId: null, startAt: null }, as("pm"))).json();
    expect(edited).toMatchObject({ title: "Call sheet", dueAt: "2027-01-02T09:30:00+05:30", priority: "high" });
    expect(edited.companyId ?? edited.startAt).toBeUndefined();
    expect((await call("PATCH", `/tasks/${loose.id}`, { title: "Call sheet v2" }, as("raj"))).statusCode).toBe(200); // his own task
    expect((await call("PUT", "/project-templates", (await call("GET", "/project-templates")).json(), as("pm"))).statusCode).toBe(200);
    expect((await call("GET", "/deals", undefined, as("pm"))).json().length).toBeGreaterThan(0);
    expect((await call("PATCH", `/deals/${d.id}`, { title: "x" }, as("pm"))).statusCode).toBe(403);
    expect((await call("GET", "/invoices", undefined, as("pm"))).json()).toEqual([]);
    expect((await call("POST", "/invoices", {}, as("pm"))).statusCode).toBe(403);

    // Finance: invoices yes (the body is checked next), projects and leads view-only.
    expect((await call("POST", "/invoices", {}, as("accounts"))).statusCode).toBe(400);
    expect((await call("PATCH", `/projects/${p.id}`, { status: "closed" }, as("accounts"))).statusCode).toBe(403);
    expect((await call("PATCH", `/deals/${d.id}`, { title: "x" }, as("accounts"))).statusCode).toBe(403);
    expect((await call("POST", "/activities", { type: "note", dealId: d.id, text: "added a note" }, as("accounts"))).statusCode).toBe(403);

    // Sales: own leads; projects view-only; templates admins and PMs only.
    expect((await call("PATCH", `/deals/${d.id}`, { title: "Isha & Dev — wedding" }, as("seema"))).statusCode).toBe(200);
    expect((await call("PATCH", `/projects/${p.id}`, { status: "closed" }, as("seema"))).statusCode).toBe(403);
    expect((await call("PUT", "/project-templates", (await call("GET", "/project-templates")).json(), as("seema"))).statusCode).toBe(403);

    // Someone saved under the old "manager" role signs in as Sales.
    await deps.db.collection("members").insertOne({ _id: "legacy", email: "old@gmail.com", name: "Old", role: "manager", title: "—", status: "active", addedAt: "2026-01-01T00:00:00Z" } as never);
    expect((await call("GET", "/me", undefined, as("old"))).json().role).toBe("sales");
  }, 60_000);

  it("saves setup progress and keeps integration secrets write-only, admins only", async () => {
    expect((await call("PUT", "/setup/progress", { done: ["g-project", "g-project", "m-business"] })).json().done).toEqual(["g-project", "m-business"]);
    expect((await call("GET", "/setup/progress")).json().done).toHaveLength(2);
    const secret = "GOCSPX-abcdefghijklmnopqrstuvwx";
    const saved = (await call("PUT", "/setup/keys", { googleClientId: "123-abc.apps.googleusercontent.com", googleClientSecret: secret })).json();
    expect(saved).toMatchObject({ googleClientId: "123-abc.apps.googleusercontent.com", googleClientSecretSaved: true, instagramAppId: "", instagramAppSecretSaved: false, metaAppSecretSaved: false });
    expect(JSON.stringify((await call("GET", "/setup/keys")).json())).not.toContain(secret); // never read back
    expect((await call("PUT", "/setup/keys", { googleClientId: "" })).json().googleClientId).toBe("123-abc.apps.googleusercontent.com"); // blank keeps it
    expect((await call("PUT", "/setup/keys", { metaAppSecret: "nope" })).statusCode).toBe(400);
    await call("POST", "/members", { email: "setup-member@gmail.com" });
    expect((await call("GET", "/setup/keys", undefined, "ok:setup-member@gmail.com")).statusCode).toBe(403);
  });

  it("connects Instagram through the client's own app and turns DMs into routed conversations", async () => {
    const igSecret = "a".repeat(32), metaSecret = "b".repeat(32);
    expect((await call("POST", "/integrations/instagram/start", { origin: "https://crm.example.com" })).statusCode).toBe(409); // keys first
    await call("PUT", "/setup/keys", { instagramAppId: "1234567890", instagramAppSecret: igSecret, metaAppSecret: metaSecret });
    const { webhookVerifyToken } = (await call("GET", "/setup/keys")).json();
    expect(webhookVerifyToken).toMatch(/^[\w-]{20,}$/);

    // Meta's one-time check of the webhook address (no CRM login involved).
    const check = await app.inject({ url: `/api/integrations/instagram/webhook?hub.mode=subscribe&hub.verify_token=${webhookVerifyToken}&hub.challenge=4242` });
    expect([check.statusCode, check.body]).toEqual([200, "4242"]);
    expect((await app.inject({ url: "/api/integrations/instagram/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1" })).statusCode).toBe(403);

    // Connect: start → Instagram → callback with a one-time state.
    const { url } = (await call("POST", "/integrations/instagram/start", { origin: "https://crm.example.com" })).json();
    const u = new URL(url);
    expect(u.searchParams.get("client_id")).toBe("1234567890");
    expect(u.searchParams.get("redirect_uri")).toBe("https://crm.example.com/api/integrations/instagram/callback");
    const state = u.searchParams.get("state")!;
    const back = await app.inject({ url: `/api/integrations/instagram/callback?code=abc&state=${state}` });
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toBe("https://crm.example.com/settings/integrations?setup=meta&instagram=connected&detail=%40theoysterstudios");
    expect(u.searchParams.has("force_reauth")).toBe(false); // it made Instagram loop on its login page
    expect(igCalls).toContain("POST https://graph.instagram.com/me/subscribed_apps");
    expect((await app.inject({ url: `/api/integrations/instagram/callback?code=abc&state=${state}` })).statusCode).toBe(400); // state is one-time
    const status = (await call("GET", "/integrations")).json();
    expect(status.instagram).toMatchObject({ connected: true, accounts: [{ business: "photography", username: "theoysterstudios" }] });
    expect(JSON.stringify(status)).not.toContain("LONG-SECRET-TOKEN");

    // Lead routing: Instagram leads go to the admin.
    const meId = (await call("GET", "/me")).json().id;
    await call("PUT", "/routing", { rules: [{ id: "r-ig", channel: "instagram", ownerId: meId }] });

    const post = (body: object, secret = metaSecret) => {
      const raw = JSON.stringify(body);
      const sig = `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
      return app.inject({ method: "POST", url: "/api/integrations/instagram/webhook", payload: raw, headers: { "content-type": "application/json", "x-hub-signature-256": sig } });
    };
    const dm = (mid: string, text: string, echo = false) => ({
      object: "instagram",
      entry: [{ id: "17841400000000001", time: 1, messaging: [{ sender: { id: echo ? "17841400000000001" : "IGSID-RIYA" }, recipient: { id: echo ? "IGSID-RIYA" : "17841400000000001" }, timestamp: 1791900000000, message: { mid, text, ...(echo && { is_echo: true }) } }] }],
    });
    expect((await post(dm("m1", "Hi! Can you share a quote for a product shoot?"), "c".repeat(32))).statusCode).toBe(401); // forged
    expect((await post(dm("m1", "Hi! Can you share a quote for a product shoot?"))).json()).toEqual({ stored: 1 });
    expect((await post(dm("m1", "Hi! Can you share a quote for a product shoot?"))).json()).toEqual({ stored: 0 }); // Meta retried
    expect((await post(dm("m2", "Sure — sending details now", true), igSecret)).json()).toEqual({ stored: 1 }); // sent from Instagram, signed with the other secret

    const [conv] = (await call("GET", "/conversations")).json();
    expect(conv).toMatchObject({ channel: "instagram", name: "Riya Mehta", handle: "@riya.m", assigneeId: meId, unread: true, business: "photography", igAccount: { username: "theoysterstudios" } });
    expect(conv.messages.map((m: { direction: string }) => m.direction)).toEqual(["in", "out"]);
    expect(conv.externalId).toBeUndefined();
    expect(+new Date(conv.windowExpiresAt) - 1791900000000).toBe(24 * 3_600_000); // Instagram's reply window: 24h after their last message
    const replied = await call("POST", `/conversations/${conv.id}/reply`, { body: "Absolutely — what date do you need it?" });
    expect(replied.statusCode).toBe(200);
    expect(replied.json().messages.at(-1)).toMatchObject({ direction: "out", body: "Absolutely — what date do you need it?" });
    expect(igCalls.at(-1)).toBe("POST https://graph.instagram.com/v21.0/me/messages");
    expect((await call("PATCH", `/conversations/${conv.id}`, { unread: false, dealId: "d-1" })).json()).toMatchObject({ unread: false, dealId: "d-1" });
    expect((await call("PATCH", `/conversations/${conv.id}`, { dealId: null })).json().dealId).toBeUndefined();
  });

  it("renews the Instagram token only when it's due", async () => {
    const col = deps.db.collection<{ _id: string; tokenIssuedAt: string; tokenExpiresAt: string; accessToken: string }>("integrations");
    const day = 86_400_000, now = new Date("2026-12-01T00:00:00Z");
    await col.updateOne({ _id: "instagram" }, { $set: { tokenIssuedAt: new Date(+now - 2 * day).toISOString(), tokenExpiresAt: new Date(+now + 50 * day).toISOString() } });
    expect(await refreshToken(deps.db, fakeInstagram, now)).toEqual({ photography: "not-due" }); // 50 days left
    await col.updateOne({ _id: "instagram" }, { $set: { tokenExpiresAt: new Date(+now + 10 * day).toISOString() } });
    expect(await refreshToken(deps.db, fakeInstagram, now)).toEqual({ photography: "refreshed" });
    expect((await col.findOne({ _id: "instagram" }))!.tokenIssuedAt).toBe(now.toISOString());
  });

  it("connects Pinnacle for Marketing next to TheOysterStudios: its DMs become Marketing leads and replies go out from it", async () => {
    const metaSecret = "b".repeat(32), OYSTER = "17841400000000001", PIN = "17841400000000002";
    const col = deps.db.collection<{ _id: string }>("integrations");
    const before = await col.findOne({ _id: "instagram" });
    const connect = async (business: string, code: string) => {
      const { url } = (await call("POST", "/integrations/instagram/start", { origin: "https://crm.example.com", business })).json();
      return (await app.inject({ url: `/api/integrations/instagram/callback?code=${code}&state=${new URL(url).searchParams.get("state")}` })).headers.location;
    };
    // The browser signed into the wrong account is refused instead of re-pointing a business's DMs.
    expect(await connect("marketing", "abc")).toContain("instagram=in-use&detail=%40theoysterstudios");
    expect(await connect("photography", "pin")).toContain("instagram=wrong-account&detail=%40pinnacle");
    expect(await connect("marketing", "pin")).toContain("instagram=connected&detail=%40pinnacle");
    expect(await col.findOne({ _id: "instagram" })).toEqual(before); // TheOysterStudios untouched
    const { instagram } = (await call("GET", "/integrations")).json();
    expect(instagram.accounts.map((a: { business: string; username: string }) => `${a.business} @${a.username}`).sort()).toEqual(["marketing @pinnacle", "photography @theoysterstudios"]);
    expect(JSON.stringify(instagram)).not.toContain("LONG-PIN");

    const post = (body: object) => {
      const raw = JSON.stringify(body);
      return app.inject({ method: "POST", url: "/api/integrations/instagram/webhook", payload: raw, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", metaSecret).update(raw).digest("hex")}` } });
    };
    const dm = (account: string, mid: string, person: string, echo = false) => ({
      object: "instagram",
      entry: [{ id: account, time: 1, messaging: [{ sender: { id: echo ? account : person }, recipient: { id: echo ? person : account }, timestamp: 1791900000000, message: { mid, text: "Hi, need a social media plan", ...(echo && { is_echo: true }) } }] }],
    });
    // Someone new sends two DMs at once: one conversation with both, not a lost message.
    const both = await Promise.all([post(dm(PIN, "pin-1", "IGSID-ARJUN")), post(dm(PIN, "pin-2", "IGSID-ARJUN"))]);
    expect(both.map((r) => r.json().stored)).toEqual([1, 1]);
    expect((await post(dm(OYSTER, "oys-1", "IGSID-MEERA"))).json()).toEqual({ stored: 1 });
    type Conv = { id: string; business?: string; igAccount?: { username: string }; messages: { id: string }[] };
    const convs = (await call("GET", "/conversations")).json() as Conv[];
    const arjun = convs.filter((c) => c.igAccount?.username === "pinnacle");
    expect(arjun).toHaveLength(1);
    expect(arjun[0]).toMatchObject({ business: "marketing" });
    expect(arjun[0]!.messages).toHaveLength(2);
    expect(convs.find((c) => c.messages.some((m) => m.id === "oys-1"))).toMatchObject({ business: "photography", igAccount: { username: "theoysterstudios" } });

    // Replies go out from the account the chat came in on; chats from before (no account saved) use TheOysterStudios.
    const r = (await call("POST", `/conversations/${arjun[0]!.id}/reply`, { body: "Happy to help!" })).json() as Conv;
    expect(igAuth.at(-1)).toBe("Bearer LONG-PIN");
    expect((await post(dm(PIN, r.messages.at(-1)!.id, "IGSID-ARJUN", true))).json()).toEqual({ stored: 0 }); // Meta's echo of our reply
    await deps.db.collection("conversations").insertOne({ _id: "conv-old-ig", channel: "instagram", externalId: "IGSID-OLD", name: "Old chat", handle: "", city: "", unread: false, lastMessageAt: "2026-01-01T00:00:00.000Z", createdAt: "2026-01-01T00:00:00.000Z", messages: [] } as never);
    expect((await call("POST", "/conversations/conv-old-ig/reply", { body: "Hello again" })).statusCode).toBe(200);
    expect(igAuth.at(-1)).toBe("Bearer RENEWED-TOKEN");

    // Disconnecting Pinnacle leaves TheOysterStudios working.
    await call("POST", "/integrations/instagram/disconnect", { business: "marketing" });
    expect(await col.findOne({ _id: "instagram" })).toBeTruthy();
    expect((await post(dm(PIN, "pin-3", "IGSID-ARJUN"))).json()).toEqual({ stored: 0 });
    expect((await call("POST", `/conversations/${arjun[0]!.id}/reply`, { body: "Still there?" })).json().error).toContain("@pinnacle isn't connected");
  });

  it("connects Google accounts and turns outside emails and new bookings into routed leads", async () => {
    const meId = (await call("GET", "/me")).json().id;
    await call("PUT", "/routing", { rules: [{ id: "r-mail", channel: "gmail", ownerId: meId }] });
    await call("POST", "/members", { email: "teammate@gmail.com" });

    // Any teammate can start; Google returns to a one-time link.
    const { url } = (await call("POST", "/integrations/google/start", { origin: "https://crm.example.com" }, "ok:teammate@gmail.com")).json();
    const u = new URL(url);
    expect(u.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.file");
    expect(u.searchParams.get("access_type")).toBe("offline");
    const back = await app.inject({ url: `/api/integrations/google/callback?code=c1&state=${u.searchParams.get("state")}` });
    expect(back.headers.location).toBe("https://crm.example.com/settings/integrations?google=connected&detail=studio%40theoysterstudios.com");
    const status = (await call("GET", "/integrations")).json().google;
    expect(status).toMatchObject({ ready: true, accounts: [{ email: "studio@theoysterstudios.com" }] });
    expect(JSON.stringify(status)).not.toMatch(/G-REFRESH|G-ACCESS/);

    // Unticking a permission on Google's screen is caught.
    g.scope = "https://www.googleapis.com/auth/gmail.readonly";
    const { url: url2 } = (await call("POST", "/integrations/google/start", { origin: "https://crm.example.com" })).json();
    const back2 = await app.inject({ url: `/api/integrations/google/callback?code=c2&state=${new URL(url2).searchParams.get("state")}` });
    expect(back2.headers.location).toContain("google=error");
    g.scope = "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/drive.file";

    // Mail since the last check: a new lead, a newsletter, a colleague, and our reply.
    await call("POST", "/contacts", { name: "Asha Rao", email: "asha@client.in", ownerId: meId, source: "referral" });
    g.messages = {
      a: gmailMsg("a", "Riya Mehta <riya@halcyon.in>", { subject: "Shoot for our hotel", body: "Hi, can you quote a 2-day shoot?\n\nOn Mon, someone wrote:\n> old" }),
      b: gmailMsg("b", "News <news@brand.com>", { extra: [{ name: "List-Unsubscribe", value: "<mailto:x>" }] }),
      c: gmailMsg("c", "Kabir <kabir@theoysterstudios.com>"),
      d: gmailMsg("d", "studio@theoysterstudios.com", { label: "SENT", to: "Riya Mehta <riya@halcyon.in>", body: "Sure, sending a quote today." }),
    };
    g.history = ["a", "b", "c", "d"].map((id) => ({ id, labelIds: [id === "d" ? "SENT" : "INBOX"] }));
    g.events = [];
    expect(await syncGoogle(deps.db, fakeGoogle)).toEqual({ accounts: 1, stored: 2 }); // lead + our reply
    let convs = (await call("GET", "/conversations")).json();
    const riya = convs.find((c: { handle: string }) => c.handle === "riya@halcyon.in");
    expect(riya).toMatchObject({ channel: "gmail", name: "Riya Mehta", subject: "Shoot for our hotel", assigneeId: meId, unread: true, gmailThread: { account: "studio@theoysterstudios.com", threadId: "t-a" } });
    expect(riya.messages.map((m: { direction: string; body: string }) => [m.direction, m.body])).toEqual([["in", "Hi, can you quote a 2-day shoot?"], ["out", "Sure, sending a quote today."]]);
    expect(convs.some((c: { handle: string }) => /brand|kabir/.test(c.handle))).toBe(false);
    expect(await syncGoogle(deps.db, fakeGoogle)).toEqual({ accounts: 1, stored: 0 }); // same mail again → nothing new

    // Calendar: the first check only starts tracking; then a booking from someone new, and a meeting with a contact.
    g.history = [];
    g.events = [
      { id: "e1", status: "confirmed", summary: "Discovery call", created: "2026-10-14T09:00:00Z", start: { dateTime: "2099-01-10T10:00:00+05:30" }, attendees: [{ email: "studio@theoysterstudios.com", self: true }, { email: "New.Person@startup.io", displayName: "Neel" }] },
      { id: "e2", status: "confirmed", summary: "Review", start: { dateTime: "2099-01-11T10:00:00+05:30" }, attendees: [{ email: "asha@client.in" }] },
      // Made outside the CRM: an internal Google Meet, and an invitation they declined.
      { id: "e3", status: "confirmed", summary: "Team stand-up", start: { dateTime: "2099-01-12T09:30:00+05:30" }, end: { dateTime: "2099-01-12T10:00:00+05:30" }, hangoutLink: "https://meet.google.com/xyz-abcd-efg", attendees: [{ email: "studio@theoysterstudios.com", self: true }, { email: (await call("GET", "/me")).json().email }] },
      { id: "e4", status: "confirmed", summary: "Skipped", start: { dateTime: "2099-01-13T09:30:00+05:30" }, attendees: [{ email: "studio@theoysterstudios.com", self: true, responseStatus: "declined" }] },
    ];
    expect((await syncGoogle(deps.db, fakeGoogle)).stored).toBe(2);
    convs = (await call("GET", "/conversations")).json();
    expect(convs.find((c: { handle: string }) => c.handle === "new.person@startup.io")).toMatchObject({ channel: "calendar", name: "Neel", subject: "Discovery call" });
    expect((await call("GET", "/activities")).json().some((a: { type: string; text: string }) => a.type === "meeting" && a.text.includes("Asha Rao"))).toBe(true);
    // Every meeting on the connected calendar is copied in for that person (Google Meet links too), but not declined ones.
    const mine = (await call("GET", "/calendar/mine", undefined, "ok:teammate@gmail.com")).json() as { title: string; meetLink?: string }[];
    expect(mine.map((e) => e.title)).toEqual(["Discovery call", "Review", "Team stand-up"]);
    expect(mine.find((e) => e.title === "Team stand-up")?.meetLink).toBe("https://meet.google.com/xyz-abcd-efg");
    // Someone else's calendar shows you only the meetings you're invited to.
    const titles = async (as?: string) => ((await call("GET", "/calendar/mine", undefined, as)).json() as { title: string }[]).map((e) => e.title);
    expect(await titles()).toEqual(["Team stand-up"]);
    // Made the studio's shared meetings account, even the person who connected it sees only the meetings they're in.
    const ws = (await call("GET", "/workspace")).json();
    expect((await call("PUT", "/workspace", { ...ws, meetingEmail: "Studio@theoysterstudios.com" })).json().meetingEmail).toBe("studio@theoysterstudios.com");
    expect(await titles("ok:teammate@gmail.com")).toEqual([]);
    expect(await titles()).toEqual(["Team stand-up"]);
    await call("PUT", "/workspace", ws);

    // An expired access token is renewed with the refresh token.
    await deps.db.collection("googleAccounts").updateOne({ _id: "studio@theoysterstudios.com" } as never, { $set: { accessTokenExpiresAt: "2000-01-01T00:00:00Z" } });
    g.calls.length = 0;
    await syncGoogle(deps.db, fakeGoogle);
    expect(g.calls).toContain("POST https://oauth2.googleapis.com/token");

    // Project folders use drive.file and are created only once.
    const folderProject = (await call("POST", "/projects", { name: "Atlas campaign", business: "marketing", companyId: "c1", status: "active", events: [], crew: [], deliverables: [], links: [] })).json();
    const withFolder = (await call("POST", `/projects/${folderProject.id}/drive-folder`)).json();
    expect(withFolder.links).toContainEqual({ label: "Google Drive folder", url: "https://drive.google.com/drive/folders/drive-folder-1" });
    expect((await call("POST", `/projects/${folderProject.id}/drive-folder`)).json().links).toHaveLength(1);
    expect(g.calls).toContain("POST https://www.googleapis.com/drive/v3/files/drive-folder-1/permissions"); // shared with the studio's domain

    // Disconnect: not by someone else's teammate; yes by an admin, and Google access is withdrawn.
    await call("POST", "/members", { email: "other@gmail.com" });
    expect((await call("DELETE", "/integrations/google/studio@theoysterstudios.com", undefined, "ok:other@gmail.com")).statusCode).toBe(403);
    expect((await call("DELETE", "/integrations/google/studio@theoysterstudios.com")).statusCode).toBe(204);
    expect(g.calls).toContain("POST https://oauth2.googleapis.com/revoke");
  }, 60_000); // many round trips against real Firestore

  it("never leaves the team without an admin", async () => {
    const adminId = (await call("GET", "/me")).json().id;
    expect((await call("DELETE", `/members/${adminId}`)).statusCode).toBe(409);
    expect((await call("PATCH", `/members/${adminId}`, { role: "sales" })).statusCode).toBe(409);
  });
});

describe("Cloud Functions mode", () => {
  it("reads JSON bodies the platform already parsed", async () => {
    const fn = buildApp({ ...deps, verify, preParsedBody: true });
    await fn.ready();
    // Like Cloud Functions: read + parse the body first, then hand the request to Fastify.
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c)).on("end", () => {
        (req as { body?: unknown }).body = raw ? JSON.parse(raw) : undefined;
        fn.routing(req, res);
      });
    });
    await new Promise<void>((r) => server.listen(0, r));
    const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}/api/companies`, {
      method: "POST",
      headers: { authorization: `Bearer ok:${ADMIN}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "Lumen Skincare", ownerId: "sr" }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ name: "Lumen Skincare" });
    server.close();
    await fn.close();
  });
});

describe("api", () => {
  let c1 = "";
  const studio = { studioName: "The Oyster Studios", legalName: "The Oyster Studios LLP", gstin: "29ABCDE1234F1Z5", address: "Bengaluru" };
  beforeAll(async () => {
    c1 = (await call("POST", "/companies", { name: "Cirrus Travel", ownerId: "sr" })).json().id;
  });

  it("keeps workspace details; only admins change them; invoices need them and keep a copy", async () => {
    expect((await call("GET", "/workspace")).json()).toMatchObject({ studioName: "The Oyster Studios", gstin: "" });
    const inv = { companyId: c1, dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "x", sac: "998391", qty: 1, ratePaise: 100 }] };
    expect((await call("POST", "/invoices", inv)).statusCode).toBe(422); // no GSTIN yet
    expect((await call("PUT", "/workspace", { ...studio, gstin: "bad" })).statusCode).toBe(400);
    await call("POST", "/members", { email: "member@gmail.com" });
    expect((await call("PUT", "/workspace", studio, "ok:member@gmail.com")).statusCode).toBe(403);
    expect((await call("PUT", "/workspace", { ...studio, instagramHandle: "theoysterstudios" })).json().instagramHandle).toBe("@theoysterstudios");
    const created = (await call("POST", "/invoices", inv)).json();
    expect(created.seller).toEqual({ legalName: studio.legalName, gstin: studio.gstin, address: studio.address });
    expect(created.buyer).toMatchObject({ name: "Cirrus Travel", address: "" });
    await call("PATCH", `/companies/${c1}`, { address: "4 MG Road, Pune 411001", gstin: "27ABCDE1234F1Z5" });
    const after = (await call("POST", "/invoices", inv)).json();
    expect(after.buyer).toEqual({ name: "Cirrus Travel", gstin: "27ABCDE1234F1Z5", address: "4 MG Road, Pune 411001", city: "" });
    expect((await call("PATCH", `/companies/${c1}`, { gstin: "" })).json().gstin).toBe(""); // can be cleared
    expect((await call("GET", "/invoices")).json().find((i: { id: string }) => i.id === after.id).buyer.gstin).toBe("27ABCDE1234F1Z5"); // issued copy kept
    await call("PUT", "/workspace", { ...studio, address: "New address" });
    expect((await call("GET", "/invoices")).json().find((i: { id: string }) => i.id === created.id).seller.address).toBe("Bengaluru");
  });

  it("refuses invoices for unknown companies or someone else's deal", async () => {
    const inv = { companyId: "nope", dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "x", sac: "998391", qty: 1, ratePaise: 1 }] };
    expect((await call("POST", "/invoices", inv)).statusCode).toBe(422);
    const other = (await call("POST", "/companies", { name: "Other", ownerId: "sr" })).json().id;
    const deal = (await call("POST", "/deals", { title: "D", companyId: other, valuePaise: 1, closeAt: "2026-11-30T00:00:00+05:30", ownerId: "sr", channel: "web" })).json().id;
    expect((await call("POST", "/invoices", { ...inv, companyId: c1, dealId: deal })).statusCode).toBe(422);
  });

  it("creates, lists and patches deals; validates input", async () => {
    const bad = await call("POST", "/deals", { title: "", valuePaise: 1.5 });
    expect(bad.statusCode).toBe(400);
    const res = await call("POST", "/deals", { title: "Rebrand", companyId: "c1", valuePaise: 360000000, closeAt: "2026-11-30T00:00:00+05:30", ownerId: "sr", channel: "web" });
    expect(res.statusCode).toBe(201);
    const deal = res.json();
    expect(deal).toMatchObject({ stage: "new", health: "ok" });
    const patched = await call("PATCH", `/deals/${deal.id}`, { stage: "proposal", _id: "hijack" });
    expect(patched.json()).toMatchObject({ id: deal.id, stage: "proposal" });
    const listed = (await call("GET", "/deals?stage=proposal")).json() as { id: string; stage: string }[];
    expect(listed.map((d) => d.id)).toContain(deal.id);
    expect(listed.every((d) => d.stage === "proposal")).toBe(true);

    // Details change during discussions: clear the date and contact, then delete the service with its tasks.
    expect((await call("PATCH", `/deals/${deal.id}`, { eventDate: "2027-02-01", title: "Rebrand & website" })).json()).toMatchObject({ eventDate: "2027-02-01", title: "Rebrand & website" });
    expect((await call("PATCH", `/deals/${deal.id}`, { eventDate: null, contactId: null })).json().eventDate).toBeUndefined();
    const task = (await call("POST", "/tasks", { title: "Send moodboard", dueAt: "2026-12-01T10:00:00+05:30", assigneeId: "sr", dealId: deal.id })).json();
    await deps.db.collection<{ _id: string }>("invoices").insertOne({ _id: "inv-del", dealId: deal.id } as never);
    expect((await call("DELETE", `/deals/${deal.id}`)).json().error).toMatch(/invoice.*cancel/); // billed: undo that first
    await deps.db.collection<{ _id: string }>("invoices").updateOne({ _id: "inv-del" }, { $set: { cancelled: true } });
    expect((await call("DELETE", `/deals/${deal.id}`)).statusCode).toBe(204);
    expect((await call("GET", `/deals/${deal.id}`)).statusCode).toBe(404);
    expect((await call("GET", `/tasks/${task.id}`)).statusCode).toBe(404);
    expect(await deps.db.collection<{ _id: string }>("invoices").findOne({ _id: "inv-del" })).not.toHaveProperty("dealId"); // the cancelled one stays on record
    await deps.db.collection<{ _id: string }>("invoices").deleteOne({ _id: "inv-del" });
  });

  it("keeps contact emails unique", async () => {
    const c = { name: "Asha", email: "Asha@Example.com", ownerId: "sr", source: "gmail" };
    expect((await call("POST", "/contacts", c)).json().email).toBe("asha@example.com");
    expect((await call("POST", "/contacts", c)).statusCode).toBe(409);
    expect((await call("POST", "/contacts", { name: "No email", ownerId: "sr", source: "web" })).statusCode).toBe(201);
    expect((await call("POST", "/contacts", { name: "No email 2", ownerId: "sr", source: "web" })).statusCode).toBe(201);
  });

  it("numbers invoices consecutively per financial year, even under concurrency", async () => {
    await Promise.all(["counters", "invoices"].map((c) => deps.db.collection(c).deleteMany({}))); // start this year at 001
    const inv = { companyId: c1, issuedAt: "2026-10-14T10:00:00+05:30", dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "Shoot", sac: "998391", qty: 1, ratePaise: 100000 }] };
    const results = await Promise.all(Array.from({ length: 20 }, () => call("POST", "/invoices", inv)));
    const numbers = results.map((r) => r.json().number).sort();
    expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => `TOS/26-27/${String(i + 1).padStart(3, "0")}`));
    // A new financial year restarts at 001.
    expect((await call("POST", "/invoices", { ...inv, issuedAt: "2027-04-01T00:30:00+05:30" })).json().number).toBe("TOS/27-28/001");
  }, 60_000); // 20 contended transactions take several seconds against real Firestore

  it("sends invoices and records payments without overpaying", async () => {
    // ₹1,000 + 18% GST = ₹1,180 = 118000 paise
    const inv = (await call("POST", "/invoices", { companyId: c1, dueAt: "2026-11-13T00:00:00+05:30", supply: "inter", lines: [{ desc: "Shoot", sac: "998391", qty: 1, ratePaise: 100000 }] })).json();
    expect((await call("POST", `/invoices/${inv.id}/payments`, { amountPaise: 1000 })).statusCode).toBe(409); // not sent yet
    expect((await call("POST", `/invoices/${inv.id}/send`)).json().sent).toBe(true);
    expect((await call("POST", `/invoices/${inv.id}/payments`, { amountPaise: 0 })).statusCode).toBe(400);
    expect((await call("POST", `/invoices/${inv.id}/payments`, { amountPaise: 100000 })).json().payments).toHaveLength(1);
    expect((await call("POST", `/invoices/${inv.id}/payments`, { amountPaise: 18001 })).statusCode).toBe(409); // ₹180.01 > ₹180 due
    expect((await call("POST", `/invoices/${inv.id}/payments`, { amountPaise: 18000 })).json().payments).toHaveLength(2);
  });

  it("settles an invoice with a payment and the TDS the client deducted", async () => {
    // ₹53,000 + 18% = ₹62,540; the client pays ₹61,289 and deducts ₹1,251 TDS.
    const inv = (await call("POST", "/invoices", { companyId: c1, dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "Retainer", sac: "998361", qty: 1, ratePaise: 53_000_00 }] })).json();
    await call("POST", `/invoices/${inv.id}/send`);
    expect((await call("POST", `/invoices/${inv.id}/payments`, { amountPaise: 61_289_00, tdsPaise: 1_251_01 })).statusCode).toBe(409); // a paisa over
    const paid = (await call("POST", `/invoices/${inv.id}/payments`, { amountPaise: 61_289_00, tdsPaise: 1_251_00 })).json();
    expect(paid.payments).toEqual([expect.objectContaining({ amountPaise: 61_289_00, tdsPaise: 1_251_00 })]);
    expect(invoiceTotals(paid)).toMatchObject({ paid: 61_289_00, tds: 1_251_00, due: 0, subtotal: 53_000_00 });
    // TDS on its own (e.g. a certificate that comes later) is allowed; nothing at all isn't.
    const other = (await call("POST", "/invoices", { companyId: c1, dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "Retainer", sac: "998361", qty: 1, ratePaise: 1000_00 }] })).json();
    await call("POST", `/invoices/${other.id}/send`);
    expect((await call("POST", `/invoices/${other.id}/payments`, { amountPaise: 0, tdsPaise: 0 })).statusCode).toBe(400);
    expect((await call("POST", `/invoices/${other.id}/payments`, { amountPaise: 0, tdsPaise: 20_00 })).json().payments[0]).toMatchObject({ amountPaise: 0, tdsPaise: 20_00 });
  });

  it("raises cash bills without GST in their own series, out of the GST register", async () => {
    const tax = (await call("POST", "/invoices", { companyId: c1, dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "Shoot", sac: "998391", qty: 1, ratePaise: 100000 }] })).json();
    const cash = (await call("POST", "/invoices", { kind: "cash", companyId: c1, dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "Photo prints", sac: "998391", qty: 1, ratePaise: 58_950_00 }] })).json();
    expect(cash.number).toMatch(/^TOS\/CB\/\d{2}-\d{2}\/\d{3}$/);
    expect(tax.number).not.toContain("/CB/");
    expect(cash.seller.gstin).toBe("");
    expect((await call("POST", `/invoices/${cash.id}/send`)).json().seller.gstin).toBe(""); // still none once issued
    // Paid in full at ₹58,950: no GST on top.
    expect((await call("POST", `/invoices/${cash.id}/payments`, { amountPaise: 58_950_01 })).statusCode).toBe(409);
    expect((await call("POST", `/invoices/${cash.id}/payments`, { amountPaise: 58_950_00 })).json().payments).toHaveLength(1);
    expect((await call("POST", `/invoices/${cash.id}/credit-notes`, { amountPaise: 100, reason: "x" })).statusCode).toBe(409);
  });

  it("keeps freelancers with masked ID numbers, their fees and payments; salaries stay with owners and Finance", async () => {
    const pm = (await call("POST", "/members", { email: "pm1@gmail.com", role: "pm" })).json();
    await call("POST", "/members", { email: "crew1@gmail.com", role: "crew" });
    await call("POST", "/members", { email: "fin1@gmail.com", role: "finance" });
    const f = (await call("POST", "/freelancers", { name: "Aniketh", phone: "+919876543210", skill: "Photographer", idType: "Aadhaar", idNumber: "1234 5678 9012" })).json();
    expect(f.idNumber).toBe("1234 5678 9012"); // the owner sees it all
    const asPm = (await call("GET", "/freelancers", undefined, "ok:pm1@gmail.com")).json();
    expect(asPm.find((x: { id: string }) => x.id === f.id).idNumber).toBe("•••• 9012");
    // A PM saving the form with the masked number leaves the real one alone.
    await call("PATCH", `/freelancers/${f.id}`, { idNumber: "•••• 9012", phone: "+919800000000" }, "ok:pm1@gmail.com");
    expect((await call("GET", `/freelancers/${f.id}`)).json()).toMatchObject({ idNumber: "1234 5678 9012", phone: "+919800000000" });
    expect((await call("GET", "/freelancers", undefined, "ok:crew1@gmail.com")).json()).toEqual([]);
    expect((await call("POST", "/freelancers", { name: "X" }, "ok:fin1@gmail.com")).statusCode).toBe(403); // Finance looks, doesn't edit

    // On a project with a fee; paid through an expense linked to them.
    const co = (await call("POST", "/companies", { name: "Fee Co", ownerId: "sr", business: "photography" })).json();
    const proj = (await call("POST", "/projects", { name: "Fee wedding", business: "photography", companyId: co.id, crew: [{ freelancerId: f.id, role: "Candid", feePaise: 25_000_00 }] })).json();
    expect(proj.crew[0]).toMatchObject({ freelancerId: f.id, feePaise: 25_000_00 });
    expect((await call("PATCH", `/projects/${proj.id}`, { crew: [{ role: "Nobody" }] })).statusCode).toBe(400); // a member or a freelancer
    const paid = (await call("POST", "/expenses", { date: "2026-10-28", category: "Freelancers & crew", description: "Aniketh · Fee wedding", amountPaise: 10_000_00, projectId: proj.id, freelancerId: f.id }, "ok:fin1@gmail.com")).json();
    expect(paid).toMatchObject({ freelancerId: f.id, companyId: co.id });
    // The project decides the client and business: a different client sent alongside it is corrected.
    const other = (await call("POST", "/companies", { name: "Other Co", ownerId: "sr", business: "marketing" })).json();
    const mixed = (await call("POST", "/expenses", { date: "2026-10-29", category: "Travel & stay", description: "Cab", amountPaise: 500_00, projectId: proj.id, companyId: other.id, business: "marketing" })).json();
    expect(mixed).toMatchObject({ companyId: co.id, business: "photography" });
    expect((await call("PATCH", `/expenses/${mixed.id}`, { companyId: other.id })).json().companyId).toBe(co.id);
    expect((await call("PATCH", `/expenses/${mixed.id}`, { projectId: null })).json()).toMatchObject({ companyId: co.id }); // off the service, still the client's
    // Deleting a project leaves its costs with the client.
    const proj2 = (await call("POST", "/projects", { name: "Pre-wedding", business: "photography", companyId: co.id })).json();
    const onProj2 = (await call("POST", "/expenses", { date: "2026-10-29", category: "Travel & stay", description: "Fuel", amountPaise: 300_00, projectId: proj2.id })).json();
    await call("DELETE", `/projects/${proj2.id}`);
    const after = (await call("GET", `/expenses/${onProj2.id}`)).json();
    expect(after.projectId).toBeUndefined();
    expect(after.companyId).toBe(co.id);

    // Salaries: owners and Finance only.
    expect((await call("PUT", `/salaries/${pm.id}`, { monthlyPaise: 45_000_00 }, "ok:fin1@gmail.com")).json()).toEqual({ memberId: pm.id, monthlyPaise: 45_000_00 });
    expect((await call("GET", "/salaries")).json()).toContainEqual({ memberId: pm.id, monthlyPaise: 45_000_00 });
    expect((await call("GET", "/salaries", undefined, "ok:pm1@gmail.com")).statusCode).toBe(403);
    expect((await call("PUT", "/salaries/nobody", { monthlyPaise: 1 })).statusCode).toBe(404);
    // An employee without a CRM login can be on the payroll; an ordinary freelancer can't.
    const emp = (await call("POST", "/freelancers", { name: "Ravi", skill: "Editor", employee: true })).json();
    const fl = (await call("POST", "/freelancers", { name: "Bobby", skill: "Cinematographer" })).json();
    expect(emp.employee).toBe(true);
    expect((await call("PUT", `/salaries/${emp.id}`, { monthlyPaise: 25_000_00 })).statusCode).toBe(200);
    expect((await call("PUT", `/salaries/${fl.id}`, { monthlyPaise: 1 })).statusCode).toBe(404);
    expect((await call("GET", "/salaries")).json()).toContainEqual({ memberId: emp.id, monthlyPaise: 25_000_00 });
    expect((await call("DELETE", `/freelancers/${emp.id}`)).statusCode).toBe(204);
    expect((await call("GET", "/salaries")).json().some((x: { memberId: string }) => x.memberId === emp.id)).toBe(false);

    // Staff documents: owners and Finance keep KYC details and ID proofs; nobody else sees them.
    const kyc = { pan: "abcde1234f", aadhaarLast4: "9012", bankAccount: "123456789012", bankIfsc: "hdfc0001234", upiId: "aniketh@okhdfcbank" };
    expect((await call("PUT", `/staff/freelancer/${f.id}`, kyc, "ok:pm1@gmail.com")).statusCode).toBe(403);
    expect((await call("PUT", `/staff/freelancer/${f.id}`, { aadhaarLast4: "123456789012" })).statusCode).toBe(400); // never a full Aadhaar
    expect((await call("PUT", `/staff/freelancer/${f.id}`, { pan: "NOTAPAN" })).statusCode).toBe(400);
    expect((await call("PUT", `/staff/freelancer/${f.id}`, kyc, "ok:fin1@gmail.com")).json()).toMatchObject({ pan: "ABCDE1234F", bankIfsc: "HDFC0001234", upiId: "aniketh@okhdfcbank" });
    expect((await call("PUT", `/staff/freelancer/${f.id}`, { upiId: "" })).json()).not.toHaveProperty("upiId"); // "" clears
    expect((await call("PUT", "/staff/freelancer/nobody", kyc)).statusCode).toBe(404);
    // A 1.5 MB PDF is split across records and comes back whole; anything that isn't a PDF or image is refused.
    const pdf = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(1_500_000, 7)]);
    const up = (await call("POST", `/staff/member/${pm.id}/files`, { kind: "PAN card", name: "pan.pdf", data: pdf.toString("base64") }, "ok:fin1@gmail.com")).json();
    expect(up).toMatchObject({ kind: "PAN card", name: "pan.pdf", type: "application/pdf", bytes: pdf.length });
    expect((await call("POST", `/staff/member/${pm.id}/files`, { kind: "Other", name: "x.exe", data: Buffer.from("MZ....").toString("base64") })).statusCode).toBe(422);
    expect((await call("GET", `/staff/member/${pm.id}`)).json().files.map((x: { id: string }) => x.id)).toEqual([up.id]);
    const got = await call("GET", `/staff/files/${up.id}`);
    expect(got.headers["content-type"]).toBe("application/pdf");
    expect(got.headers["cache-control"]).toBe("private, no-store");
    expect(Buffer.compare(got.rawPayload, pdf)).toBe(0);
    expect((await call("GET", `/staff/files/${up.id}`, undefined, "ok:pm1@gmail.com")).statusCode).toBe(403); // not even their own via a PM login
    expect((await call("DELETE", `/staff/files/${up.id}`)).statusCode).toBe(204);
    expect((await call("GET", `/staff/files/${up.id}`)).statusCode).toBe(404);
    // Deleting a freelancer takes their documents with them.
    await call("POST", `/staff/freelancer/${f.id}/files`, { kind: "Aadhaar (masked)", name: "a.pdf", data: Buffer.from("%PDF-1.4 x").toString("base64") });
    await call("DELETE", `/freelancers/${f.id}`);
    expect(await deps.db.collection("staffFiles").countDocuments({ staffId: `freelancer:${f.id}` })).toBe(0);
    expect(await deps.db.collection("staffFileChunks").countDocuments({})).toBe(0);
  }, 60_000);

  it("keeps a marketing client's workspace, subscription and content calendar", async () => {
    await call("POST", "/members", { email: "am1@gmail.com", role: "pm" });
    await call("POST", "/members", { email: "sales9@gmail.com", role: "sales" });
    const co = (await call("POST", "/companies", { name: "Jeevaa Hospital", ownerId: "sr", business: "marketing" })).json();
    // The account manager (a PM) runs the workspace, but not the sales record.
    const ws = { category: "Hospital", accountStatus: "active", brandAssetsUrl: "https://drive.google.com/x", subscription: { plan: "monthly", services: ["8 reels", "Ads"], startDate: "2026-10-01", renewalDate: "2026-11-01", retainerPaise: 60_000_00, paymentStatus: "paid" } };
    expect((await call("PATCH", `/companies/${co.id}`, ws, "ok:am1@gmail.com")).json()).toMatchObject(ws);
    expect((await call("PATCH", `/companies/${co.id}`, { name: "Renamed" }, "ok:am1@gmail.com")).statusCode).toBe(403);
    expect((await call("DELETE", `/companies/${co.id}`, undefined, "ok:am1@gmail.com")).statusCode).toBe(403);
    expect((await call("PATCH", `/companies/${co.id}`, { category: "Spa" })).statusCode).toBe(400);

    // Content: add, change status (the kanban), clear a date, delete.
    const c = (await call("POST", "/content", { companyId: co.id, title: "Heart health tips", type: "Reel", publishDate: "2026-11-22", person: "Dr. Meera" }, "ok:am1@gmail.com")).json();
    expect(c).toMatchObject({ status: "planning", type: "Reel" });
    expect((await call("PATCH", `/content/${c.id}`, { status: "approval", publishDate: null }, "ok:am1@gmail.com")).json()).toMatchObject({ status: "approval" });
    expect((await call("PATCH", `/content/${c.id}`, { status: "published" })).json().publishedAt).toBeTruthy();
    expect((await call("PATCH", `/content/${c.id}`, { status: "approval" })).json().publishedAt).toBeUndefined();
    // Monthly plans, the client's own columns and the dragged order are kept.
    expect((await call("PATCH", `/content/${c.id}`, { month: "2026-12", position: 20, extra: { "col-hook": "Myth vs fact" } }, "ok:am1@gmail.com")).json()).toMatchObject({ month: "2026-12", position: 20, extra: { "col-hook": "Myth vs fact" } });
    expect((await call("PATCH", `/companies/${co.id}`, { contentColumns: [{ id: "col-hook", label: "Hook" }, { id: "col-due", label: "Due", type: "date" }], contentOrder: ["title", "col-hook", "status"] }, "ok:am1@gmail.com")).json()).toMatchObject({ contentColumns: [{ id: "col-hook", label: "Hook" }, { id: "col-due", label: "Due", type: "date" }] });
    expect((await call("PATCH", `/companies/${co.id}`, { contentColumns: [{ id: "col-x", label: "X", type: "colour" }] })).statusCode).toBe(400);
    // Every column type is accepted, with its options; a comma would split a multi-select.
    const platforms = { id: "col-plat", label: "Platform", type: "multi", options: ["Instagram", "YouTube"] };
    expect((await call("PATCH", `/companies/${co.id}`, { contentColumns: [platforms, { id: "col-file", label: "Files", type: "files" }] }, "ok:am1@gmail.com")).json().contentColumns[0]).toEqual(platforms);
    expect((await call("PATCH", `/companies/${co.id}`, { contentColumns: [{ ...platforms, options: ["A, B"] }] })).statusCode).toBe(400);
    // Columns change one by one: another column's value stays, and "" clears only its own.
    const extraOf = async (extra: object) => (await call("PATCH", `/content/${c.id}`, { extra }, "ok:am1@gmail.com")).json().extra;
    expect(await extraOf({ "col-plat": "Instagram, YouTube" })).toEqual({ "col-hook": "Myth vs fact", "col-plat": "Instagram, YouTube" });
    expect(await extraOf({ "col-hook": "" })).toEqual({ "col-plat": "Instagram, YouTube" });
    // Files: only for people who see the post, only through that post, and gone with it.
    const pdf = { kind: "col-file", name: "brief.pdf", data: Buffer.from("%PDF-1.4 brief").toString("base64") };
    const up = await call("POST", `/content/${c.id}/files`, pdf, "ok:am1@gmail.com");
    expect(up.statusCode).toBe(201);
    const at = `/content/${c.id}/files/${up.json().id}`;
    expect((await call("GET", at, undefined, "ok:am1@gmail.com")).body).toBe("%PDF-1.4 brief");
    expect((await call("POST", `/content/${c.id}/files`, { ...pdf, data: Buffer.from("<script>").toString("base64") })).statusCode).toBe(422);
    expect((await call("GET", `/content/other/files/${up.json().id}`)).statusCode).toBe(404);
    const kyc = (await saveStaffFile(deps.db, { staffId: "member:sr", kind: "PAN card", name: "pan.pdf", uploadedBy: "sr" }, Buffer.from("%PDF-1.4 pan")))._id;
    expect((await call("GET", `/content/${c.id}/files/${kyc}`)).statusCode).toBe(404); // someone's ID never opens this way
    expect((await call("DELETE", `/content/${c.id}/files/${kyc}`)).statusCode).toBe(404);
    for (const role of ["marketer", "editor"]) {
      await call("POST", "/members", { email: `files-${role}@gmail.com`, role });
      expect((await call("GET", at, undefined, `ok:files-${role}@gmail.com`)).statusCode).toBeGreaterThanOrEqual(403); // not a client or video of theirs
      expect((await call("DELETE", at, undefined, `ok:files-${role}@gmail.com`)).statusCode).toBeGreaterThanOrEqual(403);
    }
    expect((await call("GET", `/content?companyId=${co.id}`)).json()[0].publishDate).toBeUndefined();
    expect((await call("POST", "/content", { companyId: co.id, title: "x", status: "Trail" })).statusCode).toBe(400);
    expect((await call("POST", "/content", { companyId: "nope", title: "x" })).statusCode).toBe(422);
    expect((await call("POST", "/content", { companyId: co.id, title: "x" }, "ok:sales9@gmail.com")).statusCode).toBe(403);
    expect((await call("DELETE", `/content/${c.id}`, undefined, "ok:am1@gmail.com")).statusCode).toBe(204);
    expect(await deps.db.collection("staffFiles").countDocuments({ staffId: `content:${c.id}` })).toBe(0);
    // A lead keeps the date its enquiry actually came in.
    const d = (await call("POST", "/deals", { title: "Retainer", companyId: co.id, valuePaise: 1, closeAt: "2026-12-01T00:00:00+05:30", ownerId: "sr", channel: "web", business: "marketing", createdAt: "2026-11-01T10:00:00+05:30" })).json();
    expect(d.createdAt).toBe("2026-11-01T10:00:00+05:30");
    expect((await call("PATCH", `/deals/${d.id}`, { createdAt: "2026-10-28T10:00:00+05:30" })).json().createdAt).toBe("2026-10-28T10:00:00+05:30");
  }, 60_000);

  it("connects a Facebook Page for Lead Ads and files each form as a routed Inbox lead, once", async () => {
    const metaSecret = "b".repeat(32);
    await call("PUT", "/setup/keys", { metaAppSecret: metaSecret });
    const { webhookVerifyToken } = (await call("GET", "/setup/keys")).json();
    const check = await app.inject({ url: `/api/integrations/leadads/webhook?hub.mode=subscribe&hub.verify_token=${webhookVerifyToken}&hub.challenge=77` });
    expect([check.statusCode, check.body]).toEqual([200, "77"]);
    expect((await call("POST", "/integrations/leadads/connect", { pageId: "1234567890123", token: "nope" })).statusCode).toBe(400);
    expect((await call("POST", "/integrations/leadads/connect", { pageId: "1234567890123", token: `EA${"x".repeat(60)}` })).json()).toEqual({ connected: true, pageName: "The Oyster Studios" });
    expect(igCalls).toContain("POST https://graph.facebook.com/v23.0/1234567890123/subscribed_apps");
    const status = (await call("GET", "/integrations")).json();
    expect(status.leadads).toMatchObject({ connected: true, pages: [{ business: "photography", pageName: "The Oyster Studios" }] });
    expect(JSON.stringify(status)).not.toContain("PAGE-SECRET-TOKEN");

    const post = (body: object, secret = metaSecret) => {
      const raw = JSON.stringify(body);
      return app.inject({ method: "POST", url: "/api/integrations/leadads/webhook", payload: raw, headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}` } });
    };
    const lead = (id: string, page = "1234567890123") => ({ object: "page", entry: [{ id: page, changes: [{ field: "leadgen", value: { leadgen_id: id, page_id: page } }] }] });
    expect((await post(lead("LEAD1"), "c".repeat(32))).statusCode).toBe(401); // forged
    expect((await post(lead("LEAD1"))).json()).toEqual({ stored: 1 });
    expect((await post(lead("LEAD1"))).json()).toEqual({ stored: 0 }); // Meta sends twice: stored once
    expect((await post(lead("LEAD9", "999"))).json()).toEqual({ stored: 0 }); // another Page
    const conv = (await call("GET", "/conversations")).json().find((c: { channel: string }) => c.channel === "facebook");
    expect(conv).toMatchObject({ name: "Ananya Rao", handle: "+919800011122", city: "Mysuru", unread: true, business: "photography", page: "The Oyster Studios" });
    expect(conv.messages[0].body).toContain("Wedding date: Feb 2027");
    expect(conv.messages[0].body).toContain("campaign Wedding season");
    // The same person filling a form again joins their conversation.
    expect((await post(lead("LEAD2"))).json()).toEqual({ stored: 1 });
    expect((await call("GET", "/conversations")).json().filter((c: { channel: string }) => c.channel === "facebook")).toHaveLength(1);

    // Meta won't give one lead's answers: it is asked to send it again, the admins hear once, and the others still go in.
    const both = { object: "page", entry: [{ id: "1234567890123", changes: ["LEADGONE", "LEAD6"].map((id) => ({ field: "leadgen", value: { leadgen_id: id, form_id: "77" } })) }] };
    expect((await post(both)).statusCode).toBe(500);
    expect((await post(both)).statusCode).toBe(500);
    expect(await deps.db.collection<{ _id: string }>("seenMessages").countDocuments({ _id: "leadads:LEAD6" })).toBe(1);
    const told = await deps.db.collection("notifications").find({ text: /LEADGONE/ }).toArray();
    expect(new Set(told.map((n) => n.memberId)).size).toBe(told.length);
    expect(told.length).toBeGreaterThan(0);

    // Pinnacle's own Page: its leads are Marketing's, a separate lead even for the same person.
    const token = `EA${"x".repeat(60)}`;
    expect((await call("POST", "/integrations/leadads/connect", { pageId: "1234567890123", token, business: "marketing" })).json().error).toContain("already connected for the other business");
    expect((await call("POST", "/integrations/leadads/connect", { pageId: "5550001112223", token, business: "marketing" })).json()).toEqual({ connected: true, pageName: "Pinnacle" });
    expect((await call("GET", "/integrations")).json().leadads.pages.map((p: { business: string; pageName: string }) => `${p.business} ${p.pageName}`).sort()).toEqual(["marketing Pinnacle", "photography The Oyster Studios"]);
    expect((await post(lead("LEAD3", "5550001112223"))).json()).toEqual({ stored: 1 });
    const fb = (await call("GET", "/conversations")).json().filter((c: { channel: string }) => c.channel === "facebook");
    expect(fb.map((c: { business: string; page: string }) => `${c.business} ${c.page}`).sort()).toEqual(["marketing Pinnacle", "photography The Oyster Studios"]);
    expect((await call("POST", "/integrations/leadads/disconnect", { business: "marketing" })).json()).toEqual({ connected: false });
    expect((await post(lead("LEAD4", "5550001112223"))).json()).toEqual({ stored: 0 });
    expect((await post(lead("LEAD5"))).json()).toEqual({ stored: 1 }); // the Oyster Studios Page still works
    expect((await call("POST", "/integrations/leadads/disconnect")).json()).toEqual({ connected: false });
    await deps.db.collection("conversations").deleteMany({ channel: "facebook" }); // keep later alert counts clean
  });

  it("a task can't be used to open a project, client or lead someone isn't on", async () => {
    const dueAt = "2026-12-01T18:00:00+05:30";
    const project = async (name: string) => {
      const co = (await call("POST", "/companies", { name, ownerId: "sr", business: "marketing" })).json();
      const p = (await call("POST", "/projects", { name, business: "marketing", companyId: co.id, crew: [], events: [], deliverables: [] })).json();
      return { co: co.id as string, p: p.id as string };
    };
    const theirs = await project("Self access: given to them");
    const other = await project("Self access: someone else's");
    for (const role of ["marketer", "crew"]) {
      const email = `self-${role}@gmail.com`;
      const me = (await call("POST", "/members", { email, role })).json().id as string;
      const as = (method: "GET" | "POST" | "PATCH", url: string, payload?: object) => call(method, url, payload, `ok:${email}`);
      const given = (await call("POST", "/tasks", { title: "Given", dueAt, assigneeId: me, projectId: theirs.p })).json();
      const task = { title: "Mine", dueAt, assigneeId: me };

      for (const link of [{ projectId: other.p }, { companyId: other.co }, { projectId: theirs.p, companyId: other.co }]) {
        expect((await as("POST", "/tasks", { ...task, ...link })).statusCode, `${role} create`).toBe(422);
        expect((await as("PATCH", `/tasks/${given.id}`, link)).statusCode, `${role} change`).toBe(422);
      }
      expect((await as("GET", `/projects/${other.p}`)).statusCode).toBe(404);
      expect((await as("POST", "/tasks", { ...task, dealId: "someone-elses-lead" })).statusCode).toBe(422);

      // Their own work is unaffected: a personal task, one on their project and its client, and updating the given one.
      expect((await as("POST", "/tasks", task)).statusCode).toBe(201);
      expect((await as("POST", "/tasks", { ...task, projectId: theirs.p, companyId: theirs.co })).statusCode).toBe(201);
      expect((await as("PATCH", `/tasks/${given.id}`, { projectId: theirs.p, status: "review" })).statusCode).toBe(200);
    }
  });

  it("editors reach their own videos on Post production and nothing else", async () => {
    const ed = (await call("POST", "/members", { email: "editor1@gmail.com", role: "editor" })).json();
    const pmgr = (await call("POST", "/members", { email: "pm-post@gmail.com", role: "pm" })).json();
    await call("POST", "/members", { email: "perf-post@gmail.com", role: "marketer" });
    const as = (who: string) => (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) => call(method, url, payload, `ok:${who}@gmail.com`);
    const editor = as("editor1"), pm = as("pm-post");
    const mine = (await call("POST", "/companies", { name: "Edit Client", ownerId: "sr", business: "marketing", gstin: "29ABCDE1234F1Z5", subscription: { plan: "monthly", retainerPaise: 5000000 } })).json();
    const other = (await call("POST", "/companies", { name: "Not Theirs", ownerId: "sr", business: "marketing" })).json();
    await call("POST", "/contacts", { name: "Dr Client", companyId: mine.id, ownerId: "sr", source: "web", phone: "+919800000001" });
    const plain = (await call("POST", "/content", { companyId: other.id, title: "Not given to anyone" })).json();
    expect(plain.postNo).toBeUndefined();

    // A project manager gives a video to an editor: it gets the next PP number and today's date, and the editor is told.
    const video = (await pm("POST", "/content", { companyId: mine.id, title: "Launch reel", editorId: ed.id, deadline: "2026-12-30", rawUrl: "https://drive.google.com/drive/folders/raw" })).json();
    expect(video).toMatchObject({ postNo: "PP-0001", assignedAt: istDay(new Date()), assignedBy: pmgr.id, deadline: "2026-12-30" });
    const second = (await pm("POST", "/content", { companyId: other.id, title: "Second", editorId: ed.id })).json();
    expect(second.postNo).toBe("PP-0002");
    expect((await pm("PATCH", `/content/${second.id}`, { editorId: null })).json()).toMatchObject({ postNo: "PP-0002" }); // still on the list, waiting for an editor
    expect((await pm("PATCH", `/content/${plain.id}`, { editorId: pmgr.id })).statusCode).toBe(422); // not an editor
    expect((await as("perf-post")("POST", "/content", { companyId: mine.id, title: "x", editorId: ed.id })).statusCode).toBe(403);

    // The editor sees that one video, its client by name only, and themselves.
    expect((await editor("GET", "/content")).json().map((c: { id: string }) => c.id)).toEqual([video.id]);
    const clients = (await editor("GET", "/companies")).json();
    expect(clients.map((c: { name: string }) => c.name)).toEqual(["Edit Client"]);
    expect(JSON.stringify(clients)).not.toMatch(/29ABCDE|retainer/);
    expect((await editor("GET", "/members")).json().map((m: { id: string }) => m.id)).toEqual([ed.id]);
    expect((await editor("GET", "/notifications")).json()).toMatchObject([{ link: "/post", text: "Pm Post gave you a video to edit: Second" }, { link: "/post", text: "Pm Post gave you a video to edit: Launch reel" }]);

    // They move it along and paste the output; the person who gave it hears about it, and hears back from them.
    expect((await editor("PATCH", `/content/${video.id}`, { status: "approval", driveUrl: "https://drive.google.com/file/d/abc" })).json()).toMatchObject({ status: "approval" });
    expect((await pm("GET", "/notifications")).json()[0]).toMatchObject({ kind: "approval", link: "/post" });
    await pm("PATCH", `/content/${video.id}`, { status: "correction" });
    expect((await editor("GET", "/notifications")).json()[0].text).toContain("asked for a correction");
    for (const change of [{ title: "Renamed" }, { deadline: "2027-01-30" }, { editorId: null }, { status: "ready", rawUrl: null }]) expect((await editor("PATCH", `/content/${video.id}`, change)).statusCode).toBe(403);
    expect((await editor("PATCH", `/content/${second.id}`, { status: "ready" })).statusCode).toBe(403); // no longer theirs
    expect((await editor("DELETE", `/content/${video.id}`)).statusCode).toBe(403);

    // Everything else is refused, whatever it is: every address the app registers, tried with each method.
    const allowed = new Set(["GET /me", "GET /workspace", "GET /members", "GET /companies", "GET /content", "GET /notifications", "PATCH /content/:id", "POST /notifications/read", "GET /notes", "POST /notes", "PATCH /notes/:id", "DELETE /notes/:id"]);
    const source = readFileSync(new URL("./app.ts", import.meta.url), "utf8");
    const routes = [...source.matchAll(/app\.(get|post|put|patch|delete)(?:<[^(]*>)?\("([^"]+)"/g)].map((m) => `${m[1]!.toUpperCase()} ${m[2]}`);
    for (const [, name] of source.matchAll(/records\("([\w-]+)"/g)) routes.push(`GET /${name}`, `GET /${name}/:id`, `POST /${name}`, `PATCH /${name}/:id`, `DELETE /${name}/:id`);
    let tried = 0;
    for (const route of routes) {
      const [method, url] = route.split(" ") as ["GET", string];
      if (allowed.has(route) || url.startsWith("/public/") || url === "/healthz" || url.endsWith("/webhook") || url.endsWith("/callback")) continue;
      expect((await editor(method, url.replace(/:\w+/g, "x"), method === "GET" ? undefined : {})).statusCode, route).toBe(403);
      tried++;
    }
    expect(tried).toBeGreaterThan(80);
    await call("PUT", "/workspace", { ...(await call("GET", "/workspace")).json(), gstin: "29ABCDE1234F1Z5" });
    expect((await editor("GET", "/workspace")).json().gstin ?? "").toBe("");

    // Tasks can't be given to an editor, who would never see them.
    expect((await call("POST", "/tasks", { title: "Edit", dueAt: "2026-12-01T18:00:00+05:30", assigneeId: ed.id })).statusCode).toBe(422);
    // Taking it off the list keeps the post on the client's content calendar.
    expect((await pm("PATCH", `/content/${video.id}`, { postNo: null, editorId: null })).json().postNo).toBeUndefined();
    expect((await editor("GET", "/content")).json()).toEqual([]);
  });

  it("project managers see every lead, project and its money, but not costs, salaries, profit or integrations", async () => {
    await call("POST", "/members", { email: "pm-money@gmail.com", role: "pm" });
    const pm = (method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", url: string, payload?: object) => call(method, url, payload, "ok:pm-money@gmail.com");
    const co = (await call("POST", "/companies", { name: "PM Client", ownerId: "sr" })).json();
    const deal = (await call("POST", "/deals", { title: "PM Client wedding", companyId: co.id, valuePaise: 5000000, closeAt: "2027-01-01T00:00:00+05:30", ownerId: "sr", channel: "web", stage: "won" })).json();
    const project = (await call("GET", `/projects?dealId=${deal.id}`)).json()[0];
    const f = (await call("POST", "/freelancers", { name: "Fee Person" })).json();
    const staff = (await call("POST", "/freelancers", { name: "Desk Person", employee: true })).json();
    const spend = async (x: object) => (await call("POST", "/expenses", { date: "2026-12-20", amountPaise: 100000, gstPaise: 0, business: "photography", description: "x", ...x })).json().id as string;
    const fee = await spend({ category: "Freelancers & crew", freelancerId: f.id, projectId: project.id });
    const typed = await spend({ category: "Freelancers & crew", vendor: " fee person " }); // the name typed in, not picked
    const hidden = [await spend({ category: "Ad spend" }), await spend({ category: "Salaries", freelancerId: staff.id }), await spend({ category: "Freelancers & crew", freelancerId: staff.id }), await spend({ category: "Freelancers & crew", vendor: "Someone else" })];

    expect((await pm("GET", "/deals")).json().map((d: { id: string }) => d.id)).toContain(deal.id);
    await call("PUT", "/workspace", { ...(await call("GET", "/workspace")).json(), legalName: "The Oyster Studios", gstin: "29ABCDE1234F1Z5" });
    const invoice = (await call("POST", "/invoices", { companyId: co.id, dealId: deal.id, dueAt: "2027-01-01T00:00:00+05:30", supply: "intra", lines: [{ desc: "Advance", sac: "998383", qty: 1, ratePaise: 100000 }] })).json();
    expect(invoice).toMatchObject({ id: expect.any(String) });
    expect((await pm("GET", "/invoices")).json().map((i: { id: string }) => i.id)).toContain(invoice.id);
    const seen = (await pm("GET", "/expenses")).json().map((e: { id: string }) => e.id);
    expect(seen).toEqual(expect.arrayContaining([fee, typed]));
    for (const id of hidden) expect(seen).not.toContain(id);

    // View only, and nothing of the studio's own books or connections.
    for (const [method, url] of [["GET", "/salaries"], ["POST", "/invoices"], ["PATCH", `/invoices/${invoice.id}`], ["POST", `/invoices/${invoice.id}/payments`], ["POST", `/invoices/${invoice.id}/cancel`], ["POST", "/expenses"], ["PATCH", `/expenses/${fee}`], ["DELETE", `/expenses/${fee}`], ["PUT", "/finance-settings"], ["PUT", "/workspace"], ["PUT", "/routing"], ["GET", "/setup/keys"], ["GET", `/staff/freelancer/${f.id}`]] as const)
      expect((await pm(method, url, method === "GET" || method === "DELETE" ? undefined : url.startsWith("/expenses") ? { date: "2026-12-20", amountPaise: 1, gstPaise: 0, business: "photography", description: "x", category: "Ad spend" } : {})).statusCode, `${method} ${url}`).toBe(403);
    expect((await pm("GET", "/integrations")).json()).toMatchObject({ instagram: { accounts: [] }, leadads: { pages: [] }, google: { accounts: [] } });
    expect((await pm("GET", "/routing")).json()).toEqual({ rules: [] });
  });

  it("takes a script from the client's input to approval, keeps every version, and shows others only the approved one", async () => {
    const member = async (email: string, role: string) => (await call("POST", "/members", { email, role })).json().id as string;
    const strat = await member("script-strat@gmail.com", "strategist"), ed = await member("script-ed@gmail.com", "editor");
    await member("script-crew@gmail.com", "crew");
    const as = (who: string) => (method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) => call(method, url, payload, `ok:script-${who}@gmail.com`);
    const S = as("strat"), E = as("ed");
    const boss = (await call("GET", "/me")).json().id as string;
    const co = (await call("POST", "/companies", { name: "Script Clinic", ownerId: "sr", business: "marketing" })).json();
    const wedding = (await call("POST", "/companies", { name: "Script Couple", ownerId: "sr", business: "photography" })).json();
    const post = (await call("POST", "/content", { companyId: co.id, title: "Knee pain", scriptStatus: "approved" })).json();
    expect(post.scriptStatus).toBeUndefined(); // only the script itself says where it stands
    const other = (await call("POST", "/content", { companyId: wedding.id, title: "Teaser" })).json();
    const url = `/scripts/${post.id}`;
    const parts = (hook: string) => [{ id: "hook", label: "Hook", text: hook }, { id: "cta", label: "CTA", text: "Call us" }];

    // The strategist reaches marketing posts only; an unwritten script opens with Hook, Body and CTA.
    expect((await S("GET", `/scripts/${other.id}`)).statusCode).toBe(404);
    expect((await S("PUT", `/script-prefs/${wedding.id}`, { tone: "x" })).statusCode).toBe(404);
    expect((await S("GET", url)).json()).toMatchObject({ rev: 0, status: "draft", parts: [{ label: "Hook" }, { label: "Body" }, { label: "CTA" }], prefs: {} });
    expect((await S("PUT", `/script-prefs/${co.id}`, { tone: "Warm" })).json().tone).toBe("Warm");
    const noted = (await S("POST", `${url}/inputs`, { text: "Mention the free check-up", givenBy: "Dr. Rao", givenOn: "2026-12-27", links: ["https://example.com/ref"] })).json();
    expect((await S("POST", `${url}/inputs`, { text: "x", givenOn: "2026-12-27", links: ["javascript:alert(1)"] })).statusCode).toBe(400);
    expect(noted.inputs).toMatchObject([{ givenBy: "Dr. Rao", by: strat }]);

    // Nothing to review yet; then written, and a second person's older copy can't overwrite it.
    expect((await S("POST", `${url}/send`, { rev: 0, to: [boss] })).statusCode).toBe(422);
    const v1 = (await S("PUT", url, { rev: 0, parts: parts("One") })).json();
    expect((await call("PUT", url, { rev: 0, parts: parts("Mine") })).statusCode).toBe(409);
    expect((await S("GET", url)).json().parts[0].text).toBe("One");
    expect((await S("POST", `${url}/send`, { rev: v1.rev, to: [ed] })).statusCode).toBe(422); // editors don't review
    const sentOut = (await S("POST", `${url}/send`, { rev: v1.rev, to: [boss] })).json();
    expect(sentOut).toMatchObject({ status: "review", versions: [{ n: 1 }] });
    expect((await call("GET", "/notifications")).json()[0]).toMatchObject({ link: url, text: expect.stringContaining("Knee pain") });

    // Only admins and project managers decide; asking for changes needs a reason.
    expect((await S("POST", `${url}/decide`, { rev: sentOut.rev, decision: "approved" })).statusCode).toBe(403);
    expect((await call("POST", `${url}/decide`, { rev: sentOut.rev, decision: "changes" })).statusCode).toBe(400);
    const asked = (await call("POST", `${url}/decide`, { rev: sentOut.rev, decision: "changes", note: "Shorter hook" })).json();
    expect(asked).toMatchObject({ status: "changes", comments: [{ text: "Shorter hook", by: boss }], versions: [{ decision: "changes" }] });

    // The editor sees nothing until it's approved, then only that text.
    await call("PATCH", `/content/${post.id}`, { editorId: ed });
    expect((await E("GET", url)).statusCode).toBe(404);
    const v2 = (await S("PUT", url, { rev: asked.rev, parts: parts("Two") })).json();
    expect((await call("POST", `${url}/decide`, { rev: asked.rev, decision: "approved" })).statusCode).toBe(409); // not the text on screen
    const approved = (await call("POST", `${url}/decide`, { rev: v2.rev, decision: "approved" })).json();
    expect(approved).toMatchObject({ status: "approved", versions: [{ n: 1, decision: "changes" }, { n: 2, decision: "approved", decided: { by: boss } }] });
    expect((await E("GET", "/content")).json()[0]).toMatchObject({ scriptStatus: "approved", scriptOk: 2 });
    const seen = await E("GET", url);
    expect(seen.json()).toMatchObject({ parts: parts("Two"), changing: false });
    expect(seen.body).not.toMatch(/Dr. Rao|Shorter hook|Warm|"One"/);
    expect((await E("GET", `/scripts?companyId=${co.id}`)).statusCode).toBe(403);
    expect((await E("PUT", url, { rev: 9, parts: parts("x") })).statusCode).toBe(403);
    expect((await as("crew")("GET", url)).statusCode).toBe(404);

    // Changing it needs a new approval; the editor keeps the approved copy meanwhile.
    expect((await S("PUT", url, { rev: approved.rev, parts: parts("Three") })).json().status).toBe("draft");
    expect((await E("GET", url)).json()).toMatchObject({ parts: parts("Two"), changing: true });
    const list = await S("GET", `/scripts?companyId=${co.id}`);
    expect(list.json()).toMatchObject([{ id: post.id, status: "draft" }]);
    expect(list.body).not.toContain("Dr. Rao");

    // Draft with AI: off until an admin saves a key, then a suggestion only; no contacts go out and Google keeps nothing.
    const next = (await call("POST", "/content", { companyId: co.id, title: "Back pain" })).json();
    const ai = { parts: [{ id: "hook", label: "Hook", text: "" }, { id: "cta", label: "CTA", text: "Call 98450 12345" }], ask: "Shorter" };
    await S("POST", `/scripts/${next.id}/inputs`, { text: "Ring +91 98111-00001 or a@b.in about 2 offers", givenOn: "2026-12-27" });
    expect((await S("GET", `/scripts/${next.id}`)).json().canDraft).toBe(false);
    expect((await S("POST", `/scripts/${next.id}/draft`, ai)).statusCode).toBe(409);
    expect((await call("PUT", "/setup/keys", { geminiKey: "bad".repeat(10) })).json()).toMatchObject({ geminiKeySaved: true });
    const refused = await S("POST", `/scripts/${next.id}/draft`, ai);
    expect([refused.statusCode, refused.json().error]).toEqual([502, expect.stringContaining("didn't accept the Gemini key")]);
    expect((await call("PUT", "/setup/keys", { geminiKey: "good".repeat(8) })).body).not.toContain("goodgood");
    const draft = await S("POST", `/scripts/${next.id}/draft`, ai);
    expect(draft.json()).toMatchObject({ parts: [{ id: "hook", label: "Hook", text: "Knees hurt?" }, { id: "cta", text: "Call 98450 12345" }], hooks: ["Stairs hard?"], ai: { by: strat } });
    const asked2 = sent.at(-1)!.body as { store: boolean; input: string };
    expect(asked2.store).toBe(false);
    expect(asked2.input).toMatch(/Script Clinic[\s\S]*Warm[\s\S]*2 offers[\s\S]*Hook: Two[\s\S]*Shorter/); // the approved text, not the one being reworked
    expect(asked2.input).not.toMatch(/98111|98450|a@b\.in|Three/);
    expect((await S("GET", `/scripts/${next.id}`)).json()).toMatchObject({ canDraft: true, rev: 0, parts: [{ text: "" }, { text: "" }, { text: "" }], ai: { by: strat } });
    expect((await E("POST", `/scripts/${next.id}/draft`, ai)).statusCode).toBe(403);
    await deps.db.collection<{ _id: string; seq: number }>("counters").updateOne({ _id: `ai:${istDay(new Date())}` }, { $set: { seq: 50 } });
    expect((await S("POST", `/scripts/${next.id}/draft`, ai)).statusCode).toBe(429);
    await call("DELETE", `/content/${next.id}`);

    expect((await S("DELETE", `${url}/inputs/${noted.inputs[0].id}`)).json().inputs).toEqual([]);
    await call("DELETE", `/content/${post.id}`);
    expect(await deps.db.collection<{ _id: string }>("scripts").countDocuments({ _id: post.id })).toBe(0);
    for (const m of [strat, ed]) await call("DELETE", `/members/${m}`);
  }, 30_000);

  it("performance marketers see their clients' content and ad leads, but no pipeline, amounts or phone numbers", async () => {
    const me = (await call("POST", "/members", { email: "perf-view@gmail.com", role: "marketer" })).json().id as string;
    const as = (method: "GET" | "POST" | "PATCH", url: string, payload?: object) => call(method, url, payload, "ok:perf-view@gmail.com");
    await call("PUT", "/workspace", { ...(await call("GET", "/workspace")).json(), legalName: "The Oyster Studios", gstin: "29ABCDE1234F1Z5" });
    // Distinctive values, so a leak anywhere shows up: amounts start 7654, the phone 98111, the document link SECRET.
    const co = (await call("POST", "/companies", { name: "Perf Brand", ownerId: "sr", business: "marketing", gstin: "29AAPFP7781K1ZD", address: "SECRET street", links: [{ label: "Contract", url: "https://drive.google.com/SECRET" }], subscription: { plan: "monthly", retainerPaise: 76540001 } })).json();
    await call("POST", "/contacts", { name: "Perf Contact", companyId: co.id, ownerId: "sr", source: "web", phone: "+919811100001", email: "secret@perfbrand.in" });
    const deal = (await call("POST", "/deals", { title: "Perf retainer", companyId: co.id, valuePaise: 76540002, closeAt: "2027-01-01T00:00:00+05:30", ownerId: "sr", channel: "facebook", business: "marketing", stage: "won" })).json();
    const project = (await call("GET", `/projects?dealId=${deal.id}`)).json()[0];
    const f = (await call("POST", "/freelancers", { name: "Perf Freelancer", phone: "+919811100002" })).json();
    await call("PATCH", `/projects/${project.id}`, { retainerPaise: 76540003, crew: [{ memberId: me, role: "Performance marketer" }, { freelancerId: f.id, role: "Designer", feePaise: 76540004 }] });
    await call("POST", "/invoices", { companyId: co.id, dealId: deal.id, dueAt: "2027-01-01T00:00:00+05:30", supply: "intra", lines: [{ desc: "Retainer", sac: "998361", qty: 1, ratePaise: 76540005 }] });
    const link = (await call("POST", `/projects/${project.id}/portal`, { origin: "https://crm.example.com" })).json();
    expect(link.token).toBeTruthy();
    const post = (await call("POST", "/content", { companyId: co.id, title: "Perf reel" })).json();
    const elsewhere = (await call("POST", "/companies", { name: "Not Theirs Either", ownerId: "sr", business: "marketing" })).json();
    const at = new Date().toISOString();
    const lead = { channel: "facebook", lastMessageAt: at, createdAt: at, unread: true };
    await deps.db.collection<{ _id: string }>("conversations").insertMany([
      { _id: "ad-1", ...lead, externalId: "ad-1", name: "Asha", handle: "+919811100003", city: "Pune", business: "marketing", dealId: deal.id, messages: [{ id: "1", direction: "in", at, body: "Lead form (campaign Diwali, reels, ad Two)\n\nPhone: +919811100003" }] },
      { _id: "ad-2", ...lead, externalId: "ad-2", name: "+91 98111 00004", handle: "+919811100004", city: "", messages: [{ id: "2", direction: "in", at, body: "Lead form\n\nPhone: +919811100004" }] },
      { _id: "not-ad", ...lead, channel: "whatsapp", externalId: "not-ad", name: "Chat Person", handle: "+919811100005", city: "", messages: [] },
    ] as never);

    // Their work: the project, its client's name and content. Nothing of other clients.
    expect((await as("GET", "/projects")).json().map((p: { id: string }) => p.id)).toEqual([project.id]);
    expect((await as("GET", "/companies")).json()).toMatchObject([{ id: co.id, name: "Perf Brand" }]);
    expect((await as("GET", `/companies/${elsewhere.id}`)).statusCode).toBe(404);
    expect((await as("PATCH", `/content/${post.id}`, { status: "ready" })).json().status).toBe("ready");
    for (const url of ["/deals", "/contacts", "/quotes", "/conversations", "/invoices", "/expenses", "/freelancers"]) expect((await as("GET", url)).json(), url).toEqual([]);
    expect((await as("GET", "/finance-settings")).json().packages).toEqual([]);

    // Leads from ads, with their campaign and how they ended.
    const ads = (await as("GET", "/ad-leads")).json();
    const ours = (ads.enquiries as { id: string }[]).filter((x) => ["ad-1", "ad-2", "not-ad"].includes(x.id)).sort((a, b) => a.id.localeCompare(b.id));
    expect(ours).toMatchObject([{ id: "ad-1", name: "Asha", from: "campaign Diwali, reels, ad Two", status: "converted", outcome: "won" }, { id: "ad-2", name: "Name not given", status: "new" }]);
    expect(ads.leads).toContainEqual({ channel: "facebook", business: "marketing", at: deal.createdAt, outcome: "won" });
    for (const role of ["crew", "sales"]) {
      await call("POST", "/members", { email: `ads-${role}@gmail.com`, role });
      expect((await call("GET", "/ad-leads", undefined, `ok:ads-${role}@gmail.com`)).statusCode).toBe(403);
    }

    // Meetings only with clients they work on.
    const meet = { title: "Call", start: new Date(Date.now() + 86400_000).toISOString(), minutes: 30, guests: ["a@example.com"] };
    expect((await as("POST", "/meetings", { ...meet, companyId: elsewhere.id })).statusCode).toBe(403);
    expect((await as("POST", "/meetings", { ...meet, dealId: "someone-elses" })).statusCode).toBe(403);

    // Every address that can be read, one by one: no amount, phone number, document or client link comes back.
    const source = readFileSync(new URL("./app.ts", import.meta.url), "utf8");
    const urls = [...source.matchAll(/app\.get(?:<[^(]*>)?\("([^"]+)"/g)].map((m) => m[1]!).filter((u) => !u.startsWith("/public/") && !u.endsWith("/webhook") && !u.endsWith("/callback"));
    for (const [, name] of source.matchAll(/records\("([\w-]+)"/g)) urls.push(`/${name}`, `/${name}/:id`);
    const ids: Record<string, string> = { companies: co.id, projects: project.id, deals: deal.id, content: post.id, freelancers: f.id };
    expect(urls.length).toBeGreaterThan(30);
    // Content strategists see every marketing client, under the same limits.
    const strat = (await call("POST", "/members", { email: "strat-view@gmail.com", role: "strategist" })).json().id as string;
    const asStrat = (url: string) => call("GET", url, undefined, "ok:strat-view@gmail.com");
    expect((await asStrat("/companies")).json().map((c: { id: string }) => c.id)).toEqual(expect.arrayContaining([co.id, elsewhere.id]));
    expect((await asStrat("/companies")).json().every((c: { business: string }) => c.business === "marketing")).toBe(true);
    expect((await asStrat("/ad-leads")).statusCode).toBe(403);
    for (const url of urls)
      for (const read of [(u: string) => as("GET", u), asStrat]) {
        const body = (await read(url.replace(/:\w+/g, ids[url.split("/")[1]!] ?? "x"))).body;
        expect(body, url).not.toMatch(/7654000|98111 ?0000|SECRET|secret@|29AAPFP7781K1ZD/);
        expect(body, url).not.toContain(link.token);
      }
    await call("DELETE", `/members/${strat}`);
    await deps.db.collection<{ _id: string }>("conversations").deleteMany({ _id: { $in: ["ad-1", "ad-2", "not-ad"] } });
    await call("DELETE", `/members/${me}`); // the next test counts on one marketer
  }, 60_000);

  it("gives performance marketers their own work, and checklist tasks to the right role", async () => {
    const pm = (await call("POST", "/members", { email: "perf1@gmail.com", role: "marketer" })).json();
    const mine = (await call("POST", "/companies", { name: "Retainer Client", ownerId: "sr", business: "marketing" })).json();
    const other = (await call("POST", "/companies", { name: "Another Client", ownerId: "sr", business: "marketing" })).json();
    await call("PATCH", `/members/${(await call("GET", "/members")).json().find((m: { email: string }) => m.email === "perf-post@gmail.com").id}`, { role: "crew" }); // one marketer, so the pick below is theirs

    // The performance marketer sees no client they don't work on, and can't add leads.
    const seen = (await call("GET", "/companies", undefined, "ok:perf1@gmail.com")).json().map((c: { id: string }) => c.id);
    for (const id of [mine.id, other.id]) expect(seen).not.toContain(id);
    expect((await call("POST", "/deals", { title: "x", companyId: mine.id, valuePaise: 1, closeAt: "2026-12-01T00:00:00+05:30", ownerId: pm.id, channel: "web" }, "ok:perf1@gmail.com")).statusCode).toBe(403);

    // A confirmed marketing lead: "Campaign setup" goes to the marketer; editors never see tasks, so the creatives stay with the manager.
    const d = (await call("POST", "/deals", { title: "Retainer for them", companyId: mine.id, valuePaise: 1, closeAt: "2026-12-01T00:00:00+05:30", ownerId: "sr", channel: "web", business: "marketing", stage: "won" })).json();
    const proj = (await call("GET", `/projects?dealId=${d.id}`)).json()[0];
    const tasks = (await call("GET", `/tasks?projectId=${proj.id}`)).json() as { title: string; assigneeId: string }[];
    expect(tasks.find((t) => t.title === "Create the month's creatives")?.assigneeId).toBe("sr");
    expect(tasks.find((t) => t.title === "Campaign setup")?.assigneeId).toBe(pm.id);
    expect(tasks.find((t) => t.title === "Kick-off call and onboarding")?.assigneeId).toBe("sr"); // no role: the manager

    const helper = (await call("POST", "/members", { email: "helper1@gmail.com", role: "crew" })).json();
    // Everyone sees the meetings they're in (from their calendar, or booked by them), even without access to leads.
    await deps.db.collection<{ _id: string }>("activities").insertMany([
      { _id: "act-meet-crew", type: "meeting", actorId: "calendar", memberIds: [helper.id], text: "has a meeting with Riya", meetingAt: "2026-12-02T05:30:00.000Z", at: "2026-11-30T05:30:00.000Z" },
      { _id: "act-meet-other", type: "meeting", actorId: "calendar", memberIds: ["someone-else"], text: "has a meeting with Arjun", meetingAt: "2026-12-02T05:30:00.000Z", at: "2026-11-30T05:30:00.000Z" },
      { _id: "act-note", type: "note", actorId: helper.id, text: "a note", at: "2026-11-30T05:30:00.000Z" },
    ] as never);
    expect((await call("GET", "/activities", undefined, "ok:helper1@gmail.com")).json().map((x: { id: string }) => x.id)).toEqual(["act-meet-crew"]);

    // A teammate pastes the draft's link on their task: it goes to Under review and the manager hears about it.
    const creatives = tasks.find((t) => t.title === "Create the month's creatives") as unknown as { id: string };
    await call("PATCH", `/projects/${proj.id}`, { managerId: (await call("GET", "/me")).json().id }); // the signed-in owner manages it
    await call("PATCH", `/tasks/${creatives.id}`, { assigneeId: helper.id });
    await call("PATCH", `/tasks/${creatives.id}`, { status: "in_progress" }, "ok:helper1@gmail.com");
    const handed = (await call("PATCH", `/tasks/${creatives.id}`, { links: [{ label: "Draft v1", url: "https://drive.google.com/file/d/1Draft/view" }] }, "ok:helper1@gmail.com")).json();
    expect(handed).toMatchObject({ status: "review", done: false });
    expect((await call("GET", "/notifications")).json().some((n: { kind: string; text: string }) => n.kind === "approval" && n.text.includes("sent “Create the month's creatives” for review"))).toBe(true);
    // Removing a link, or a second link once in review, doesn't move it again; Completed stays Completed.
    expect((await call("PATCH", `/tasks/${creatives.id}`, { status: "done" })).json().status).toBe("done");
    expect((await call("PATCH", `/tasks/${creatives.id}`, { links: [{ label: "Draft v1", url: "https://drive.google.com/file/d/1Draft/view" }, { label: "Final", url: "https://youtu.be/dQw4w9WgXcQ" }] })).json().status).toBe("done");
  }, 60_000);

  it("schedules a Google Meet with a client on the organiser's calendar and logs it on the lead", async () => {
    const me = (await call("GET", "/me")).json();
    const co = (await call("POST", "/companies", { name: "Meet Client", ownerId: "sr" })).json();
    const lead = (await call("POST", "/deals", { title: "Meet lead", companyId: co.id, valuePaise: 1, closeAt: "2026-12-30T00:00:00+05:30", ownerId: "sr", channel: "web" })).json();
    const body = { title: "Wedding planning call", start: new Date(Date.now() + 86400_000).toISOString(), minutes: 30, guests: ["Riya@Example.com"], companyId: co.id, notes: "Bring the shot list" };
    await call("PUT", "/setup/keys", { googleClientId: "123-abc.apps.googleusercontent.com", googleClientSecret: "GOCSPX-abcdefghijklmnopqrstuvwx" });
    await deps.db.collection("googleAccounts").deleteMany({ connectedBy: me.id });
    expect((await call("POST", "/meetings", body)).statusCode).toBe(409); // no Google account connected yet
    await deps.db.collection<{ _id: string }>("googleAccounts").insertOne({ _id: "me@theoysterstudios.com", email: "me@theoysterstudios.com", refreshToken: "r", accessToken: "G-ACCESS", accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(), connectedBy: me.id, connectedAt: new Date().toISOString() } as never);
    expect((await call("POST", "/meetings", { ...body, start: "2020-01-01T10:00:00+05:30" })).statusCode).toBe(422); // in the past
    expect((await call("POST", "/meetings", { ...body, guests: ["not-an-email"] })).statusCode).toBe(400);
    const r = (await call("POST", "/meetings", body)).json();
    expect(r).toMatchObject({ meetLink: "https://meet.google.com/abc-defg-hij", activity: { type: "meeting", companyId: co.id, dealId: lead.id, meetLink: "https://meet.google.com/abc-defg-hij" } });
    // The meeting becomes the client's open lead's next follow-up, so the pipeline shows it.
    expect(r.deal).toMatchObject({ id: lead.id, nextFollowUpAt: new Date(body.start).toISOString() });
    expect(r.deal.nextStep).toContain("Google Meet: Wedding planning call");
    // A quotation made elsewhere can be attached to the lead, and removed.
    expect((await call("PATCH", `/deals/${lead.id}`, { quoteUrl: "https://drive.google.com/file/d/q1/view" })).json().quoteUrl).toBe("https://drive.google.com/file/d/q1/view");
    expect((await call("PATCH", `/deals/${lead.id}`, { quoteUrl: null })).json().quoteUrl).toBeUndefined();
    const req = sent.at(-1)!;
    expect(req.url).toContain("conferenceDataVersion=1");
    expect(req.url).toContain("sendUpdates=all"); // Google emails the client the invite
    expect(req.body).toMatchObject({ summary: "Wedding planning call", attendees: [{ email: "riya@example.com" }], conferenceData: { createRequest: { conferenceSolutionKey: { type: "hangoutsMeet" } } } });
    // With a studio meetings account set, anyone can book from it: they're invited too, and teammates on the list see it.
    await call("POST", "/members", { email: "planner@gmail.com" });
    const ws = (await call("GET", "/workspace")).json();
    await call("PUT", "/workspace", { ...ws, meetingEmail: "hello@theoysterstudios.com" });
    expect((await call("POST", "/meetings", body, "ok:planner@gmail.com")).json().error).toContain("hello@theoysterstudios.com"); // not connected yet
    await deps.db.collection("googleAccounts").updateOne({ _id: "me@theoysterstudios.com" as never }, { $set: { email: "me@theoysterstudios.com" } });
    await call("PUT", "/workspace", { ...ws, meetingEmail: "me@theoysterstudios.com" });
    const booked = (await call("POST", "/meetings", { ...body, guests: ["riya@example.com", me.email] }, "ok:planner@gmail.com")).json();
    expect(sent.at(-1)!.body.attendees).toEqual([{ email: "riya@example.com" }, { email: me.email }, { email: "planner@gmail.com" }]);
    const planner = (await call("GET", "/members")).json().find((x: { email: string }) => x.email === "planner@gmail.com");
    expect([...booked.activity.memberIds].sort()).toEqual([me.id, planner.id].sort());
    await call("PUT", "/workspace", ws);
    await deps.db.collection("googleAccounts").deleteMany({ connectedBy: me.id });
  });

  it("cancels drafts only, keeping them on record", async () => {
    const inv = { companyId: c1, dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "x", sac: "998391", qty: 1, ratePaise: 100 }] };
    const draft = (await call("POST", "/invoices", inv)).json();
    expect((await call("POST", `/invoices/${draft.id}/cancel`, { reason: "" })).statusCode).toBe(400);
    expect((await call("POST", `/invoices/${draft.id}/cancel`, { reason: "Wrong client" })).json()).toMatchObject({ cancelled: true, cancelReason: "Wrong client" });
    expect((await call("POST", `/invoices/${draft.id}/send`)).statusCode).toBe(404); // can't send a cancelled one
    expect((await call("GET", "/invoices")).json().some((i: { id: string }) => i.id === draft.id)).toBe(true); // still listed
    const sent = (await call("POST", "/invoices", inv)).json();
    await call("POST", `/invoices/${sent.id}/send`);
    expect((await call("POST", `/invoices/${sent.id}/cancel`, { reason: "Changed mind" })).statusCode).toBe(409);

    // A payment stage's cancelled invoice frees the stage, so it's due again and can be billed afresh.
    await deps.db.collection<{ _id: string }>("deals").insertOne({ _id: "deal-stage", companyId: c1, title: "Stage test", schedule: [{ id: "s1", label: "Advance", amountPaise: 100, invoiceId: "x" }] } as never);
    const stageDraft = (await call("POST", "/invoices", inv)).json();
    await deps.db.collection<{ _id: string }>("deals").updateOne({ _id: "deal-stage" }, { $set: { "schedule.0.invoiceId": stageDraft.id } });
    await call("POST", `/invoices/${stageDraft.id}/cancel`, { reason: "Wrong amount" });
    expect((await deps.db.collection<{ _id: string; schedule: object[] }>("deals").findOne({ _id: "deal-stage" }))!.schedule[0]).toEqual({ id: "s1", label: "Advance", amountPaise: 100 });
    await deps.db.collection<{ _id: string }>("deals").deleteOne({ _id: "deal-stage" });
  });

  it("edits drafts only, and credits sent invoices in their own series", async () => {
    const inv = { companyId: c1, dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "Shoot", sac: "998391", qty: 1, ratePaise: 100000 }] };
    const draft = (await call("POST", "/invoices", inv)).json();
    const edited = (await call("PATCH", `/invoices/${draft.id}`, { lines: [{ desc: "Shoot, 2 days", sac: "998391", qty: 2, ratePaise: 100000 }], companyId: "ignored" })).json();
    expect(edited).toMatchObject({ companyId: c1, lines: [{ desc: "Shoot, 2 days", qty: 2 }] });
    await call("PATCH", `/companies/${c1}`, { address: "New office, Pune" });
    const sent = (await call("POST", `/invoices/${draft.id}/send`)).json();
    expect(sent.buyer.address).toBe("New office, Pune"); // details re-captured at issue
    expect((await call("PATCH", `/invoices/${draft.id}`, { dueAt: "2026-12-01T00:00:00+05:30" })).statusCode).toBe(409);

    // ₹2,000 + 9% + 9% = ₹2,360. Credit ₹500 (+GST = ₹590).
    expect((await call("POST", `/invoices/${(await call("POST", "/invoices", inv)).json().id}/credit-notes`, { amountPaise: 100, reason: "x" })).statusCode).toBe(409); // draft
    const cn = (await call("POST", `/invoices/${draft.id}/credit-notes`, { amountPaise: 50000, reason: "One day cancelled" })).json();
    expect(cn.creditNote.number).toMatch(/^TOS\/CN\/\d\d-\d\d\/001$/);
    expect(cn.invoice.credits[0]).toMatchObject({ taxablePaise: 50000, totalPaise: 59000 });
    expect((await call("POST", `/invoices/${draft.id}/credit-notes`, { amountPaise: 150001, reason: "too much" })).statusCode).toBe(409); // only ₹1,500 left
    expect((await call("POST", `/invoices/${draft.id}/payments`, { amountPaise: 236000 - 59000 + 1 })).statusCode).toBe(409); // can't overpay what's left
    expect((await call("GET", "/credit-notes")).json()[0].invoiceNumber).toBe(draft.number);
  });

  it("tags records with a business; invoices take it from their deal", async () => {
    const d = (await call("POST", "/deals", { title: "Wedding — Riya & Arjun", companyId: c1, valuePaise: 1, closeAt: "2026-12-01T00:00:00+05:30", ownerId: "sr", channel: "instagram", business: "photography" })).json();
    expect(d.business).toBe("photography");
    expect((await call("POST", "/deals", { title: "x", companyId: c1, valuePaise: 1, closeAt: "2026-12-01T00:00:00+05:30", ownerId: "sr", channel: "web", business: "bakery" })).statusCode).toBe(400);
    const inv = (await call("POST", "/invoices", { companyId: c1, dealId: d.id, dueAt: "2026-12-01T00:00:00+05:30", supply: "intra", lines: [{ desc: "x", sac: "998391", qty: 1, ratePaise: 100 }] })).json();
    expect(inv.business).toBe("photography");
    expect((await call("PATCH", `/deals/${d.id}`, { business: "marketing" })).json().business).toBe("marketing");
  });

  it("keeps a pipeline per business; deals must use their business's stages; lead details and follow-ups", async () => {
    expect((await call("GET", "/pipelines")).json().photography.map((x: { label: string }) => x.label)).toEqual(["New lead", "Contacted", "Qualified", "Proposal sent", "Negotiation", "Confirmed", "Lost"]);
    const base = { title: "Social media retainer", companyId: c1, valuePaise: 1, closeAt: "2026-12-01T00:00:00+05:30", ownerId: "sr", channel: "phone" };
    // Marketing gets its own stages.
    const pipes = (await call("GET", "/pipelines")).json();
    const marketing = [{ id: "new", label: "Enquiry", kind: "open", probability: 0.1 }, { id: "pitch", label: "Pitch sent", kind: "open", probability: 0.5 }, { id: "won", label: "Signed", kind: "won", probability: 1 }, { id: "lost", label: "Lost", kind: "lost", probability: 0 }];
    expect((await call("PUT", "/pipelines", { ...pipes, marketing: marketing.filter((x) => x.kind !== "won") })).statusCode).toBe(400); // needs a won stage
    expect((await call("PUT", "/pipelines", { ...pipes, marketing })).statusCode).toBe(200);
    expect((await call("POST", "/deals", { ...base, business: "marketing", stage: "contacted" })).statusCode).toBe(422); // not in marketing's list
    const d = (await call("POST", "/deals", { ...base, business: "marketing", stage: "pitch", service: "Social media management", location: "Pune", requirements: "3 posts a week", nextFollowUpAt: "2026-10-21T10:00:00+05:30" })).json();
    expect(d).toMatchObject({ stage: "pitch", service: "Social media management", location: "Pune", nextFollowUpAt: "2026-10-21T10:00:00+05:30" });
    expect((await call("PATCH", `/deals/${d.id}`, { nextFollowUpAt: null })).json().nextFollowUpAt).toBeUndefined(); // follow-up done
    expect((await call("PATCH", `/deals/${d.id}`, { stage: "won" })).json().wonAt).toBeTruthy(); // reaching "Signed" records when
    // A stage that still has deals can't be removed.
    const pitching = (await call("POST", "/deals", { ...base, business: "marketing", stage: "pitch" })).json();
    const removed = await call("PUT", "/pipelines", { ...pipes, marketing: marketing.filter((x) => x.id !== "pitch") });
    expect([removed.statusCode, removed.json().error]).toEqual([409, '1 marketing deal is still in "Pitch sent" — move it before removing that stage']);
    await call("PATCH", `/deals/${pitching.id}`, { stage: "new" });
    expect((await call("PUT", "/pipelines", { ...pipes, marketing: marketing.filter((x) => x.id !== "pitch") })).statusCode).toBe(200);
    // Photography deals keep the client's list, including the new "Contacted" stage.
    expect((await call("POST", "/deals", { ...base, business: "photography", stage: "contacted", eventDate: "2027-02-14" })).json().eventDate).toBe("2027-02-14");
    await call("PUT", "/pipelines", pipes);
  });

  it("makes a company a client when one of its deals is confirmed; keeps file links", async () => {
    const co = (await call("POST", "/companies", { name: "Riya & Arjun", ownerId: "sr", business: "photography" })).json();
    expect(co.clientSince).toBeUndefined();
    const d = (await call("POST", "/deals", { title: "Wedding photography", companyId: co.id, valuePaise: 1, closeAt: "2027-02-14T00:00:00+05:30", ownerId: "sr", channel: "instagram", business: "photography", stage: "proposal" })).json();
    expect((await call("GET", `/companies/${co.id}`)).json().clientSince).toBeUndefined();
    await call("PATCH", `/deals/${d.id}`, { stage: "won" });
    const since = (await call("GET", `/companies/${co.id}`)).json().clientSince;
    expect(since).toBeTruthy();
    // A second confirmed deal doesn't move the "client since" date.
    const d2 = (await call("POST", "/deals", { title: "Album", companyId: co.id, valuePaise: 1, closeAt: "2027-03-01T00:00:00+05:30", ownerId: "sr", channel: "instagram", business: "photography", stage: "won" })).json();
    expect(d2.wonAt).toBeTruthy();
    expect((await call("GET", `/companies/${co.id}`)).json().clientSince).toBe(since);
    expect((await call("PATCH", `/companies/${co.id}`, { links: [{ label: "Drive folder", url: "https://drive.google.com/drive/folders/abc" }] })).json().links).toHaveLength(1);
    expect((await call("PATCH", `/companies/${co.id}`, { links: [{ label: "Bad", url: "drive folder" }] })).statusCode).toBe(400);
  });

  it("starts one project with its checklist when a lead is confirmed; tasks take status, comments and approval", async () => {
    const co = (await call("POST", "/companies", { name: "Meera & Kabir", ownerId: "sr", business: "photography" })).json();
    const d = (await call("POST", "/deals", { title: "Meera & Kabir wedding", companyId: co.id, valuePaise: 1, closeAt: "2027-02-14T00:00:00+05:30", ownerId: "sr", channel: "instagram", business: "photography", stage: "proposal", eventDate: "2027-02-14", location: "Udaipur" })).json();
    await call("PATCH", `/deals/${d.id}`, { stage: "won" });
    await call("PATCH", `/deals/${d.id}`, { stage: "won", title: "Meera & Kabir wedding" }); // saving again doesn't start a second project
    const projects = (await call("GET", `/projects?dealId=${d.id}`)).json();
    expect(projects).toHaveLength(1);
    const p = projects[0];
    expect(p).toMatchObject({ name: "Meera & Kabir wedding", business: "photography", companyId: co.id, managerId: "sr", status: "active", dueDate: "2027-02-14" });
    expect(p.events).toEqual([{ id: "e1", name: "Wedding", date: "2027-02-14", venue: "Udaipur" }]);
    expect(p.deliverables[0]).toMatchObject({ name: "Edited photos", dueDate: "2027-02-28", status: "pending" });
    const tasks = (await call("GET", `/tasks?projectId=${p.id}`)).json();
    expect(tasks).toHaveLength(13);
    const day = tasks.find((t: { title: string }) => t.title === "Wedding day coverage");
    expect(day).toMatchObject({ dueAt: "2027-02-14T18:00:00+05:30", priority: "urgent", status: "todo", assigneeId: "sr" });
    expect((await call("PATCH", `/tasks/${day.id}`, { status: "done" })).json().done).toBe(true);
    expect((await call("PATCH", `/tasks/${day.id}`, { done: false })).json().status).toBe("todo");
    const c = (await call("POST", `/tasks/${day.id}/comments`, { body: "Second shooter confirmed" })).json();
    expect(c.comments).toHaveLength(1);
    expect((await call("POST", `/tasks/${day.id}/comments`, { body: " " })).statusCode).toBe(400);
    expect((await call("PATCH", `/projects/${p.id}`, { crew: [{ memberId: "sr", role: "Lead photographer" }], calendarUrl: "not a link" })).statusCode).toBe(400);
    expect((await call("PATCH", `/projects/${p.id}`, { crew: [{ memberId: "sr", role: "Lead photographer" }] })).json().crew).toHaveLength(1);
    // Admins change the checklist new projects start with.
    const t = (await call("GET", "/project-templates")).json();
    expect(t.marketing.tasks.length).toBeGreaterThan(0);
    const next = { ...t, marketing: { tasks: [{ title: "Onboarding", from: "confirmed", days: 1, priority: "high" }], deliverables: [] } };
    expect((await call("PUT", "/project-templates", next)).statusCode).toBe(200);
    const m = (await call("POST", "/deals", { title: "Café retainer", companyId: co.id, valuePaise: 1, closeAt: "2027-02-14T00:00:00+05:30", ownerId: "sr", channel: "web", business: "marketing", stage: "won" })).json();
    const mp = (await call("GET", `/projects?dealId=${m.id}`)).json()[0];
    expect(mp.events).toEqual([]);
    expect((await call("GET", `/tasks?projectId=${mp.id}`)).json().map((x: { title: string }) => x.title)).toEqual(["Onboarding"]);
  }, 60_000); // many round trips against real Firestore

  it("marks the payment stages an invoice bills, once; an accepted monthly package starts the retainer after its first month", async () => {
    await call("PUT", "/workspace", { ...(await call("GET", "/workspace")).json(), legalName: "The Oyster Studios LLP", gstin: "29ABCDE1234F1Z5" });
    const co = (await call("POST", "/companies", { name: "Plan Clinic", ownerId: "sr", business: "marketing" })).json();
    const deal = { companyId: co.id, stage: "new", valuePaise: 0, closeAt: "2027-02-01T10:00:00+05:30", ownerId: "sr", channel: "web", health: "ok", position: 0, business: "marketing" };
    const d = (await call("POST", "/deals", { ...deal, title: "Social media" })).json();
    const schedule = ["m1", "m2", "m3"].map((id) => ({ id, label: id, amountPaise: 10_000_00 }));
    expect((await call("PUT", `/deals/${d.id}/schedule`, { schedule })).statusCode).toBe(200);
    const bill = (stageIds: string[], dealId: string | undefined = d.id) => call("POST", "/invoices", { companyId: co.id, dealId, dueAt: "2027-02-01T00:00:00+05:30", supply: "intra", lines: [{ desc: "x", sac: "998361", qty: 1, ratePaise: 20_000_00 }], stageIds });
    const both = await bill(["m1", "m2"]);
    expect(both.statusCode).toBe(201);
    expect(both.json().stageIds).toBeUndefined();
    const links = async () => (await call("GET", `/deals/${d.id}`)).json().schedule.map((m: { invoiceId?: string }) => m.invoiceId);
    expect(await links()).toEqual([both.json().id, both.json().id, undefined]);
    expect((await bill(["m2"])).statusCode).toBe(409); // already invoiced
    expect((await bill(["nope"])).statusCode).toBe(409);
    expect((await call("POST", `/deals/${d.id}/schedule/m1/invoice`)).statusCode).toBe(409);
    expect((await call("POST", `/invoices/${both.json().id}/cancel`, { reason: "wrong" })).statusCode).toBe(200);
    expect(await links()).toEqual([undefined, undefined, undefined]); // cancelled: due again

    const quote = async (dealId: string, ratePaise: number) => {
      const q = (await call("POST", "/quotes", { companyId: co.id, dealId, ownerId: "sr", business: "marketing", validUntil: "2027-12-31", lines: [{ desc: "Social Growth — 20 posts (per month)", sac: "998361", qty: 1, ratePaise, monthly: true }, { desc: "Brand shoot", sac: "998361", qty: 1, ratePaise: 60_000_00 }] })).json();
      expect((await call("PATCH", `/quotes/${q.id}`, { status: "accepted" })).statusCode).toBe(200);
      return (await call("GET", `/companies/${co.id}`)).json().subscription;
    };
    const sub = await quote(d.id, 75_000_00);
    expect(sub).toMatchObject({ plan: "monthly", services: ["Social Growth"], retainerPaise: 75_000_00, autoInvoice: true });
    expect(sub.renewalDate > sub.startDate).toBe(true);
    const second = (await call("POST", "/deals", { ...deal, title: "Second" })).json();
    expect(await quote(second.id, 90_000_00)).toEqual(sub); // a running retainer isn't replaced
    await call("PATCH", `/companies/${co.id}`, { subscription: { ...sub, autoInvoice: false } }); // keep it out of the billing test
  });

  it("records how each user is paid, linking a freelancer's login to one entry", async () => {
    const add = async (email: string, extra: object) => call("POST", "/members", { email, role: "editor", ...extra });
    const fl = (await call("POST", "/freelancers", { name: "Pay Freelancer" })).json();
    const emp = (await call("POST", "/freelancers", { name: "Pay Employee", employee: true })).json();
    const a = (await add("pay-a@gmail.com", { pay: "freelancer", freelancerId: fl.id })).json();
    expect(a).toMatchObject({ pay: "freelancer", freelancerId: fl.id });
    expect((await add("pay-b@gmail.com", { pay: "freelancer", freelancerId: fl.id })).statusCode).toBe(409); // one login per entry
    expect((await add("pay-b@gmail.com", { pay: "freelancer", freelancerId: emp.id })).statusCode).toBe(409); // an employee, not a freelancer
    const b = (await add("pay-b@gmail.com", { name: "New Freelancer", pay: "freelancer" })).json();
    expect((await call("GET", `/freelancers/${b.freelancerId}`)).json().name).toBe("New Freelancer");
    const moved = (await call("PATCH", `/members/${b.id}`, { pay: "salary" })).json();
    expect(moved).toMatchObject({ role: "editor", pay: "salary" });
    expect(moved.freelancerId).toBeUndefined();
    expect((await call("PATCH", `/members/${b.id}`, {})).statusCode).toBe(400);
    // A first salary answers it; only admins and Finance are told.
    const c = (await add("pay-c@gmail.com", {})).json();
    expect(c.pay).toBeUndefined();
    await call("PUT", `/salaries/${c.id}`, { monthlyPaise: 20_000_00 });
    const find = async (as?: string) => (await call("GET", "/members", undefined, as)).json().find((m: { id: string }) => m.id === c.id);
    expect((await find()).pay).toBe("salary");
    await call("POST", "/members", { email: "pay-pm@gmail.com", role: "pm" });
    expect((await find("ok:pay-pm@gmail.com")).pay).toBeUndefined();
    // Taking the freelancer off the list leaves the login, undecided again.
    await call("DELETE", `/freelancers/${fl.id}`);
    expect((await call("GET", "/members")).json().find((m: { id: string }) => m.id === a.id).pay).toBeUndefined();
  });

  it("quotes from packages; accepting confirms the deal with its payment schedule; stages become invoices; expenses", async () => {
    await call("PUT", "/workspace", { ...(await call("GET", "/workspace")).json(), ...studio });
    const fin = (await call("GET", "/finance-settings")).json();
    expect(fin.plans.photography.map((x: { percent: number }) => x.percent)).toEqual([30, 50, 20]);
    expect((await call("PUT", "/finance-settings", { ...fin, plans: { ...fin.plans, marketing: [{ label: "Half", percent: 50, from: "confirmed", days: 0 }] } })).statusCode).toBe(400); // must add up to 100%

    const co = (await call("POST", "/companies", { name: "Tara & Neil", ownerId: "sr", business: "photography", gstin: "27ABCDE1234F1Z5" })).json();
    const d = (await call("POST", "/deals", { title: "Tara & Neil wedding", companyId: co.id, valuePaise: 1, closeAt: "2027-02-01T00:00:00+05:30", ownerId: "sr", channel: "instagram", business: "photography", stage: "proposal", eventDate: "2027-02-01" })).json();
    const schedule = [{ id: "m1", label: "Booking advance", amountPaise: 90_000_00, dueDate: "2026-10-20" }, { id: "m2", label: "Before the wedding", amountPaise: 2_10_000_00, dueDate: "2027-01-25" }];
    const q = (await call("POST", "/quotes", { companyId: co.id, dealId: d.id, ownerId: "sr", business: "photography", validUntil: "2026-11-20", lines: [{ desc: "Signature wedding", sac: "998383", qty: 1, ratePaise: 3_00_000_00 }], schedule })).json();
    expect(q.number).toMatch(/^TOS\/Q\/\d\d-\d\d\/\d{3}$/);
    expect(q.status).toBe("draft");
    expect((await call("PATCH", `/quotes/${q.id}`, { status: "accepted" })).statusCode).toBe(200);
    expect((await call("PATCH", `/quotes/${q.id}`, { terms: "changed" })).statusCode).toBe(422); // accepted quotes are fixed
    const won = (await call("GET", `/deals/${d.id}`)).json();
    expect(won).toMatchObject({ stage: "won", valuePaise: 3_00_000_00, schedule });
    expect((await call("GET", `/projects?dealId=${d.id}`)).json()).toHaveLength(1); // the booking started its project

    const raised = await call("POST", `/deals/${d.id}/schedule/m1/invoice`);
    expect(raised.statusCode).toBe(201);
    expect(raised.json().invoice).toMatchObject({ dealId: d.id, business: "photography", supply: "inter", lines: [{ desc: "Booking advance — Tara & Neil wedding", sac: "998383", ratePaise: 90_000_00 }] });
    expect((await call("POST", `/deals/${d.id}/schedule/m1/invoice`)).statusCode).toBe(409);
    expect((await call("PUT", `/deals/${d.id}/schedule`, { schedule: [schedule[1]] })).statusCode).toBe(409); // invoiced stage can't go
    expect((await call("PUT", `/deals/${d.id}/schedule`, { schedule: [{ ...schedule[0], invoiceId: raised.json().invoice.id }, { ...schedule[1], dueDate: "2027-01-20" }] })).statusCode).toBe(200);

    const e = await call("POST", "/expenses", { date: "2026-10-18", business: "photography", category: "Travel & stay", description: "Udaipur recce", amountPaise: 12_000_00 });
    expect(e.statusCode).toBe(201);
    expect((await call("POST", "/expenses", { date: "2026-10-18", category: "Snacks", description: "x", amountPaise: 1 })).statusCode).toBe(400);
    await call("POST", "/members", { email: "pat@gmail.com", role: "sales" });
    expect((await call("GET", "/expenses", undefined, "ok:pat@gmail.com")).json()).toEqual([]); // Sales don't see costs
    expect((await call("POST", `/deals/${d.id}/schedule/m2/invoice`, undefined, "ok:pat@gmail.com")).statusCode).toBe(403);
    expect((await call("PUT", "/finance-settings", fin, "ok:pat@gmail.com")).statusCode).toBe(403);
  });

  it("keeps each person's sticky notes to themselves, editors and admins alike", async () => {
    await call("POST", "/members", { email: "notes-ed@gmail.com", role: "editor" });
    const ed = "ok:notes-ed@gmail.com";
    const mine = (await call("POST", "/notes", { text: " Call the album printer ", color: "pink" }, ed)).json();
    expect(mine).toMatchObject({ text: "Call the album printer", color: "pink", pinned: false });
    expect((await call("GET", "/notes", undefined, ed)).json()).toHaveLength(1);
    expect((await call("GET", "/notes")).json()).toEqual([]); // the admin doesn't see it…
    expect((await call("PATCH", `/notes/${mine.id}`, { text: "changed" })).statusCode).toBe(404); // …or change it
    expect((await call("DELETE", `/notes/${mine.id}`)).statusCode).toBe(404);
    expect((await call("PATCH", `/notes/${mine.id}`, { pinned: true }, ed)).json()).toMatchObject({ text: "Call the album printer", color: "pink", pinned: true });
    expect((await call("POST", "/notes", { text: "  " }, ed)).statusCode).toBe(400);
    expect((await call("POST", "/notes", { text: "x", memberId: "sr" }, ed)).json().memberId).not.toBe("sr"); // can't be left for someone else
    expect((await call("DELETE", `/notes/${mine.id}`, undefined, ed)).statusCode).toBe(204);
  });

  it("adds services to a confirmed booking (admins only) and starts a project for one confirmed without it", async () => {
    const co = (await call("POST", "/companies", { name: "Extras & Co", ownerId: "sr", business: "photography" })).json();
    const d = (await call("POST", "/deals", { title: "Event Photography", companyId: co.id, valuePaise: 100_00, closeAt: "2027-02-01T00:00:00+05:30", ownerId: "sr", channel: "instagram", business: "photography", stage: "proposal" })).json();
    const hours = { id: "x1", name: "Additional hours", amountPaise: 20_00, date: "2026-12-26" };
    const travel = { id: "x2", name: "$Travel", amountPaise: 5_00, date: "2026-12-26" };
    expect((await call("PUT", `/deals/${d.id}/extras`, { extras: [hours] })).statusCode).toBe(409); // not confirmed yet
    expect((await call("POST", `/deals/${d.id}/project`)).statusCode).toBe(409);
    // Confirmed straight in the database, as deals were before projects existed.
    await deps.db.collection<{ _id: string }>("deals").updateOne({ _id: d.id }, { $set: { stage: "won", wonAt: "2026-01-01T00:00:00Z" } });
    expect((await call("PUT", `/deals/${d.id}/extras`, { extras: [hours, travel] })).json()).toMatchObject({ valuePaise: 125_00, extras: [hours, travel] });
    expect((await call("PUT", `/deals/${d.id}/extras`, { extras: [{ ...hours, amountPaise: 30_00 }] })).json()).toMatchObject({ valuePaise: 130_00 });
    expect((await call("PUT", `/deals/${d.id}/extras`, { extras: [{ ...hours, amountPaise: 0 }] })).statusCode).toBe(400);
    await call("POST", "/members", { email: "extras-pm@gmail.com", role: "pm" });
    expect((await call("PUT", `/deals/${d.id}/extras`, { extras: [] }, "ok:extras-pm@gmail.com")).statusCode).toBe(403);
    // A quotation accepted later sets the booked part; what was added stays on top.
    const q = (await call("POST", "/quotes", { companyId: co.id, dealId: d.id, ownerId: "sr", business: "photography", validUntil: "2027-12-31", lines: [{ desc: "Event", sac: "998383", qty: 1, ratePaise: 200_00 }], schedule: [] })).json();
    await call("PATCH", `/quotes/${q.id}`, { status: "accepted" });
    expect((await call("DELETE", `/quotes/${q.id}`)).statusCode).toBe(409); // kept: the client agreed to it
    const draft = (await call("POST", "/quotes", { companyId: co.id, dealId: d.id, ownerId: "sr", business: "photography", validUntil: "2027-12-31" })).json();
    expect((await call("DELETE", `/quotes/${draft.id}`)).statusCode).toBe(204);
    expect((await call("GET", `/deals/${d.id}`)).json().valuePaise).toBe(230_00);
    await call("PUT", `/deals/${d.id}/extras`, { extras: [] });
    expect((await call("GET", `/deals/${d.id}`)).json().valuePaise).toBe(200_00);

    // The accepted quotation started its project, so there is nothing left to start.
    expect((await call("POST", `/deals/${d.id}/project`)).statusCode).toBe(409);
    await deps.db.collection("projects").deleteMany({ dealId: d.id });
    await deps.db.collection("tasks").deleteMany({ dealId: d.id });
    const p = await call("POST", `/deals/${d.id}/project`);
    expect(p.statusCode).toBe(201);
    const tasks = (await call("GET", `/tasks?projectId=${p.json().id}`)).json() as { dueAt: string }[];
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((t) => +new Date(t.dueAt) > Date.now() - 86400_000)).toBe(true); // counted from today, not from last January
  });

  it("opens a ₹0 confirmed booking with its project, for clients added without one, that takes services", async () => {
    const co = (await call("POST", "/companies", { name: "Direct Clinic", ownerId: "sr", business: "marketing" })).json();
    const r = await call("POST", "/deals", { title: "Marketing services", companyId: co.id, stage: "won", valuePaise: 0, closeAt: "2026-12-26T00:00:00+05:30", ownerId: "sr", channel: "referral", business: "marketing", health: "ok" });
    expect(r.statusCode).toBe(201);
    expect(await deps.db.collection("projects").countDocuments({ dealId: r.json().id })).toBe(1);
    const site = { id: "w", name: "Website", amountPaise: 25_000_00, date: "2026-12-26" };
    expect((await call("PUT", `/deals/${r.json().id}/extras`, { extras: [site] })).json().valuePaise).toBe(25_000_00);
  });

  it("notifies people of work given to them, new leads, late replies and their day", async () => {
    const nina = (await call("POST", "/members", { email: "nina@gmail.com", role: "pm" })).json().id;
    const as = "ok:nina@gmail.com";
    await call("GET", "/me", undefined, as); // signs in: active
    const mine = async () => (await call("GET", "/notifications", undefined, as)).json() as { id: string; kind: string; text: string; read: boolean }[];
    expect(await mine()).toEqual([]);
    const prefs = (await call("GET", "/notification-preferences", undefined, as)).json();
    expect(prefs.app).toMatchObject({ lead: true, task: true, summary: true });
    expect((await call("PUT", "/notification-preferences", { app: { ...prefs.app, task: false } }, as)).json().app.task).toBe(false);
    await call("POST", "/tasks", { title: "Muted assignment", dueAt: "2027-10-01T09:00:00+05:30", assigneeId: nina });
    expect(await mine()).toEqual([]);
    await call("PUT", "/notification-preferences", prefs, as);
    const t = (await call("POST", "/tasks", { title: "Colour grade the teaser", dueAt: "2026-10-01T10:00:00+05:30", assigneeId: nina })).json();
    await call("POST", `/tasks/${t.id}/comments`, { body: "Use the warm LUT" });
    await call("PATCH", `/tasks/${t.id}`, { status: "in_progress" }, as); // her own change: no notice
    const list = await mine();
    expect(list.map((n) => n.kind).sort()).toEqual(["comment", "task"]);
    expect(list.find((n) => n.kind === "task")!.text).toContain("Colour grade the teaser");

    // New leads go to the assignee; a message waiting past the target alerts them and the owners, once.
    const now = new Date();
    const conv = { _id: "conv-late", channel: "whatsapp", externalId: "919800000000", name: "Kavya", handle: "", city: "", unread: true, assigneeId: nina, createdAt: new Date(now.getTime() - 40 * 60_000).toISOString(), lastMessageAt: new Date(now.getTime() - 40 * 60_000).toISOString(), messages: [{ id: "m1", direction: "in", body: "Are you free on 12 Dec?", at: new Date(now.getTime() - 40 * 60_000).toISOString() }] };
    await deps.db.collection("conversations").insertOne(conv as never);
    expect(await leadAlerts(deps.db, now, 30)).toBe(2); // new lead + late reply
    expect(await leadAlerts(deps.db, now, 30)).toBe(0); // not again
    expect((await mine()).filter((n) => n.kind === "lead" || n.kind === "late")).toHaveLength(2);
    expect((await call("GET", "/notifications")).json().some((n: { kind: string }) => n.kind === "late")).toBe(true); // owners hear about late replies

    // Morning: her overdue task is in her summary.
    expect(await morningSummary(deps.db, now)).toBeGreaterThan(0);
    expect((await mine()).find((n) => n.kind === "summary")!.text).toMatch(/1 task/);

    await call("POST", "/notifications/read", {}, as);
    expect((await mine()).every((n) => n.read)).toBe(true);
  }, 60_000);

  it("gives each person a private calendar feed of their weddings, tasks and follow-ups", async () => {
    const co = (await call("POST", "/companies", { name: "Asha & Rohan", ownerId: "sr", business: "photography" })).json();
    const d = (await call("POST", "/deals", { title: "Asha & Rohan, wedding", companyId: co.id, valuePaise: 1, closeAt: "2027-03-01T00:00:00+05:30", ownerId: "sr", channel: "web", business: "photography", stage: "won", eventDate: "2027-03-01", location: "Goa; beach" })).json();
    const { url } = (await call("POST", "/calendar/feed", { origin: "https://crm.example" })).json();
    expect(url).toMatch(/^https:\/\/crm\.example\/api\/public\/calendar\/[\w-]+\.ics$/);
    const path = url.replace("https://crm.example/api", "");
    const res = await app.inject({ method: "GET", url: path }); // no sign-in: the address is the key
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/calendar");
    expect(res.body).toContain("BEGIN:VCALENDAR");
    expect(res.body).toContain("SUMMARY:Wedding · Asha & Rohan\\, wedding"); // commas escaped
    expect(res.body).toContain("DTSTART;VALUE=DATE:20270301");
    expect(res.body).toContain("DESCRIPTION:Goa\\; beach");
    expect(res.body.split("\r\n").every((l: string) => l.length <= 75)).toBe(true);
    // A new address cuts off the old one.
    const again = (await call("POST", "/calendar/feed", { origin: "https://crm.example", reset: true })).json().url;
    expect(again).not.toBe(url);
    expect((await app.inject({ method: "GET", url: path })).statusCode).toBe(404);
    void d;
  });

  it("takes WhatsApp messages into Inbox, replies within the window, and sends payment reminders", async () => {
    const keys = { metaAppSecret: "b".repeat(32), whatsappPhoneNumberId: "1098765432101", whatsappToken: `EA${"x".repeat(60)}`, whatsappReminderTemplate: "payment_reminder", whatsappTemplateLanguage: "en" };
    expect((await call("PUT", "/setup/keys", { ...keys, whatsappToken: "nope" })).statusCode).toBe(400);
    const saved = (await call("PUT", "/setup/keys", keys)).json();
    expect(saved).toMatchObject({ whatsappPhoneNumberId: keys.whatsappPhoneNumberId, whatsappTokenSaved: true });
    expect(JSON.stringify(saved)).not.toContain("xxxx"); // the token never comes back
    expect((await call("GET", "/integrations")).json().whatsapp.connected).toBe(true);

    const payload = (id: string, text: string) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: keys.whatsappPhoneNumberId }, contacts: [{ wa_id: "919811122233", profile: { name: "Ishita" } }], messages: [{ from: "919811122233", id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }] });
    const post = (body: string, sig = `sha256=${createHmac("sha256", keys.metaAppSecret).update(body).digest("hex")}`) =>
      app.inject({ method: "POST", url: "/integrations/whatsapp/webhook", payload: body, headers: { "content-type": "application/json", "x-hub-signature-256": sig } });
    expect((await post(payload("wamid.A", "Hi"), "sha256=00")).statusCode).toBe(401);
    expect((await post(payload("wamid.A", "Do you shoot in Jaipur?"))).json()).toEqual({ stored: 1 });
    expect((await post(payload("wamid.A", "Do you shoot in Jaipur?"))).json()).toEqual({ stored: 0 }); // delivered twice, stored once
    const conv = (await call("GET", "/conversations")).json().find((c: { channel: string; name: string }) => c.channel === "whatsapp" && c.name === "Ishita");
    expect(conv).toMatchObject({ handle: "+919811122233", unread: true });

    const r = await call("POST", `/conversations/${conv.id}/reply`, { body: "Yes! When is the wedding?" });
    expect(r.statusCode).toBe(200);
    expect(r.json().messages.at(-1)).toMatchObject({ direction: "out", body: "Yes! When is the wedding?" });
    expect(sent.at(-1)!.body).toMatchObject({ to: "919811122233", type: "text" });

    // Reminders: the approved template with the five values, to the deal's contact.
    const co = (await call("POST", "/companies", { name: "Ishita & Kunal", ownerId: "sr", business: "photography" })).json();
    const ct = (await call("POST", "/contacts", { name: "Ishita Rao", companyId: co.id, ownerId: "sr", phone: "98111 22233", title: "Bride", source: "whatsapp" })).json();
    const d = (await call("POST", "/deals", { title: "Ishita & Kunal wedding", companyId: co.id, contactId: ct.id, valuePaise: 1, closeAt: "2027-01-01T00:00:00+05:30", ownerId: "sr", channel: "whatsapp", business: "photography", stage: "won" })).json();
    await call("PUT", `/deals/${d.id}/schedule`, { schedule: [{ id: "m1", label: "Booking advance", amountPaise: 1_00_000_00, dueDate: "2026-10-25" }] });
    expect((await call("POST", `/deals/${d.id}/schedule/m1/remind`)).json()).toEqual({ ok: true });
    const tpl = sent.at(-1)!.body as { to: string; template: { name: string; components: { parameters: { text: string }[] }[] } };
    expect(tpl.to).toBe("919811122233");
    expect(tpl.template.name).toBe("payment_reminder");
    expect(tpl.template.components[0]!.parameters.map((p) => p.text)).toEqual(["Ishita", "The Oyster Studios", "Booking advance for Ishita & Kunal wedding", "₹1,18,000", "25 October 2026"]);

    // Pinnacle's own number: its messages are Marketing leads, and replies and Marketing reminders go from it.
    const PIN = "2098765432109";
    await call("PUT", "/setup/keys", { whatsappMarketingPhoneNumberId: PIN });
    expect((await call("GET", "/integrations")).json().whatsapp.marketing).toBe(true);
    const toPin = JSON.parse(payload("wamid.P", "Need help with ads")) as { entry: { changes: { value: { metadata: { phone_number_id: string } } }[] }[] };
    toPin.entry[0]!.changes[0]!.value.metadata.phone_number_id = PIN;
    expect((await post(JSON.stringify(toPin))).json()).toEqual({ stored: 1 });
    const chats = (await call("GET", "/conversations")).json().filter((c: { channel: string; name: string }) => c.channel === "whatsapp" && c.name === "Ishita");
    expect(chats.map((c: { business?: string }) => c.business).sort()).toEqual(["marketing", "photography"]); // same person, a chat per number
    const pinChat = chats.find((c: { business?: string }) => c.business === "marketing");
    expect((await call("POST", `/conversations/${pinChat.id}/reply`, { body: "Sure!" })).statusCode).toBe(200);
    expect(sent.at(-1)).toMatchObject({ url: `https://graph.facebook.com/v23.0/${PIN}/messages`, body: { to: "919811122233" } });
    const md = (await call("POST", "/deals", { title: "Ishita boutique ads", companyId: co.id, contactId: ct.id, valuePaise: 1, closeAt: "2027-01-01T00:00:00+05:30", ownerId: "sr", channel: "whatsapp", business: "marketing", stage: "won" })).json();
    await call("PUT", `/deals/${md.id}/schedule`, { schedule: [{ id: "m1", label: "January retainer", amountPaise: 50_000_00, dueDate: "2027-01-05" }] });
    expect((await call("POST", `/deals/${md.id}/schedule/m1/remind`)).json()).toEqual({ ok: true });
    expect(sent.at(-1)!.url).toBe(`https://graph.facebook.com/v23.0/${PIN}/messages`);
    expect((await call("POST", `/deals/${d.id}/schedule/m1/remind`)).json()).toEqual({ ok: true }); // the wedding still from Photography's
    expect(sent.at(-1)!.url).toBe(`https://graph.facebook.com/v23.0/${keys.whatsappPhoneNumberId}/messages`);
  });

  it("drafts a Marketing retainer's invoice on its billing day, once, and moves the date on", async () => {
    const sub = { plan: "monthly", services: ["8 reels", "4 posts"], startDate: "2027-01-31", renewalDate: "2027-01-31", retainerPaise: 50_000_00, autoInvoice: true };
    const co = (await call("POST", "/companies", { name: "Retainer Co", ownerId: "sr", business: "marketing", subscription: sub })).json();
    const stale = (await call("POST", "/companies", { name: "Stale Co", ownerId: "sr", business: "marketing", subscription: { ...sub, startDate: "2026-06-01", renewalDate: "2026-06-01" } })).json();
    const manual = (await call("POST", "/companies", { name: "Manual Co", ownerId: "sr", business: "marketing", subscription: { ...sub, autoInvoice: false } })).json();

    expect((await billSubscriptions(deps.db, deps.client, "2027-02-02")).made).toHaveLength(1);
    const mine = async (id: string) => (await call("GET", `/invoices?companyId=${id}`)).json();
    const [inv] = await mine(co.id);
    expect(inv).toMatchObject({ subscriptionPeriod: "2027-01-31", business: "marketing", sent: false, kind: "tax", lines: [{ sac: "998361", qty: 1, ratePaise: 50_000_00 }] });
    expect(inv.lines[0].desc).toContain("8 reels, 4 posts · 31 Jan 2027 – 27 Feb 2027");
    expect((await call("GET", `/companies/${co.id}`)).json().subscription.renewalDate).toBe("2027-02-28");
    expect(await mine(stale.id)).toHaveLength(0); // months behind: not backfilled
    expect((await call("GET", `/companies/${stale.id}`)).json().subscription.renewalDate).toBe("2026-06-01");
    expect(await mine(manual.id)).toHaveLength(0);
    expect(await deps.db.collection("notifications").countDocuments({ kind: "billing" })).toBeGreaterThan(0);

    expect((await billSubscriptions(deps.db, deps.client, "2027-02-02")).made).toHaveLength(0); // same day again
    expect((await billSubscriptions(deps.db, deps.client, "2027-02-28")).made).toHaveLength(1);
    expect((await mine(co.id)).map((i: { subscriptionPeriod: string }) => i.subscriptionPeriod).sort()).toEqual(["2027-01-31", "2027-02-28"]);
    expect((await call("GET", `/companies/${co.id}`)).json().subscription.renewalDate).toBe("2027-03-31");
  });

  it("edits a client's contact, including clearing their email", async () => {
    const co = (await call("POST", "/companies", { name: "Kiln Coffee", ownerId: "sr", business: "marketing" })).json();
    const ct = (await call("POST", "/contacts", { name: "Tara", companyId: co.id, ownerId: "sr", source: "referral", email: "tara@kiln.in" })).json();
    expect((await call("PATCH", `/contacts/${ct.id}`, { name: "Tara Nair", phone: "+91 98450 11122" })).json()).toMatchObject({ name: "Tara Nair", phone: "+91 98450 11122", email: "tara@kiln.in" });
    expect((await call("PATCH", `/contacts/${ct.id}`, { email: null })).json().email).toBeUndefined();
    expect((await call("PATCH", `/contacts/${ct.id}`, { email: "not-an-email" })).statusCode).toBe(400);
  });

  it("files an invoice under its deal's business, or the client's when there's no deal", async () => {
    await call("PUT", "/workspace", { ...(await call("GET", "/workspace")).json(), legalName: "The Oyster Studios LLP", gstin: "29ABCDE1234F1Z5", address: "Bengaluru" });
    const co = (await call("POST", "/companies", { name: "Brewhouse 27", ownerId: "sr", business: "marketing" })).json();
    const lines = [{ desc: "December retainer", sac: "998361", qty: 1, ratePaise: 50_000_00 }];
    const draft = (extra: object = {}) => call("POST", "/invoices", { companyId: co.id, dueAt: "2027-01-10T00:00:00+05:30", supply: "intra", lines, ...extra });
    const retainer = (await draft()).json();
    expect(retainer.business).toBe("marketing"); // no deal: the client's business
    const shoot = (await call("POST", "/deals", { title: "Launch shoot", companyId: co.id, valuePaise: 1, closeAt: "2027-01-01T00:00:00+05:30", ownerId: "sr", channel: "instagram", business: "photography" })).json();
    expect((await draft({ dealId: shoot.id, business: "marketing" })).json().business).toBe("photography"); // the deal's wins
    expect((await call("PATCH", `/invoices/${retainer.id}`, { dealId: shoot.id })).json().business).toBe("photography"); // linking a deal later
  });

  it("creates Razorpay payment links for invoices and records the payment when it's paid", async () => {
    const webhookSecret = "whsec-test-123";
    await call("PUT", "/setup/keys", { razorpayKeyId: "rzp_test_ABCDEFGH1234", razorpayKeySecret: "s3cr3tKEYabcdefgh1234", razorpayWebhookSecret: webhookSecret });
    await call("PUT", "/workspace", { ...(await call("GET", "/workspace")).json(), legalName: "The Oyster Studios LLP", gstin: "29ABCDE1234F1Z5", address: "Bengaluru" });
    const inv = (await call("POST", "/invoices", { companyId: c1, dueAt: "2026-11-13T00:00:00+05:30", supply: "intra", lines: [{ desc: "Advance", sac: "998383", qty: 1, ratePaise: 10_000_00 }] })).json();
    expect((await call("POST", `/invoices/${inv.id}/payment-link`)).statusCode).toBe(409); // not sent yet
    await call("POST", `/invoices/${inv.id}/send`);
    const link = (await call("POST", `/invoices/${inv.id}/payment-link`)).json().paymentLink;
    expect(link).toMatchObject({ url: expect.stringMatching(/^https:\/\/rzp\.io\//), amountPaise: 11_800_00, status: "created" });
    expect(sent.at(-1)!.body).toMatchObject({ amount: 11_800_00, currency: "INR", notes: { invoiceId: inv.id } });
    expect((await call("POST", `/invoices/${inv.id}/payment-link`)).json().paymentLink.id).toBe(link.id); // same link again

    const event = JSON.stringify({ event: "payment_link.paid", payload: { payment_link: { entity: { id: link.id, notes: { invoiceId: inv.id } } }, payment: { entity: { id: "pay_123", amount: 11_800_00, created_at: 1_792_000_000, method: "upi" } } } });
    const hook = (sig: string) => app.inject({ method: "POST", url: "/integrations/razorpay/webhook", payload: event, headers: { "content-type": "application/json", "x-razorpay-signature": sig } });
    expect((await hook("00")).statusCode).toBe(401);
    const sig = createHmac("sha256", webhookSecret).update(event).digest("hex");
    expect((await hook(sig)).json()).toMatchObject({ recorded: true });
    expect((await hook(sig)).json()).toMatchObject({ recorded: false }); // retried: recorded once
    const paid = (await call("GET", "/invoices")).json().find((i: { id: string }) => i.id === inv.id);
    expect(paid.payments).toEqual([{ at: new Date(1_792_000_000_000).toISOString(), amountPaise: 11_800_00, ref: "pay_123", method: "Razorpay · upi" }]);
    expect(paid.paymentLink.status).toBe("paid");
  });

  it("shares a project with its client through a private link: only client-safe details, and approvals", async () => {
    const co = (await call("POST", "/companies", { name: "Zoya & Aman", ownerId: "sr", business: "photography" })).json();
    const d = (await call("POST", "/deals", { title: "Zoya & Aman wedding", companyId: co.id, valuePaise: 1, closeAt: "2027-04-01T00:00:00+05:30", ownerId: "sr", channel: "web", business: "photography", stage: "won", eventDate: "2027-04-01" })).json();
    const p = (await call("GET", `/projects?dealId=${d.id}`)).json()[0];
    await call("PATCH", `/projects/${p.id}`, {
      notes: "INTERNAL: client haggles",
      crew: [{ memberId: "sr", role: "Lead photographer" }],
      events: [{ ...p.events[0], duration: "6 hrs", photo: 2, photoCrew: ["Aniketh", "Arun"], videoCrew: ["Bobby"], addOns: "Drone" }],
      guests: 350,
      selectionDate: "2027-04-20",
    });
    const tasks = (await call("GET", `/tasks?projectId=${p.id}`)).json() as { id: string; title: string; approval: string }[];
    const review = tasks.find((t) => t.title === "Client review and approval")!;
    await call("POST", `/tasks/${review.id}/comments`, { body: "STAFF ONLY: use the warm grade" });

    expect((await call("GET", `/projects/${p.id}/portal`)).json()).toEqual({}); // no link yet
    const { url, token } = (await call("POST", `/projects/${p.id}/portal`, { origin: "https://crm.example" })).json();
    expect(url).toBe(`https://crm.example/portal/${token}`);
    expect((await call("POST", `/projects/${p.id}/portal`, { origin: "https://crm.example" })).json().token).toBe(token); // same link again

    const view = await app.inject({ method: "GET", url: `/public/portal/${token}` }); // no sign-in
    expect(view.statusCode).toBe(200);
    const body = view.json();
    expect(body.project).toMatchObject({
      name: "Zoya & Aman wedding",
      events: [{ name: "Wedding", date: "2027-04-01", duration: "6 hrs", photographers: 2, cinematographers: 1, addOns: "Drone" }],
      guests: 350,
      delivery: { from: "2027-05-11", to: "2027-05-25" },
      progress: { done: 0, total: tasks.length },
    });
    expect(body.client.name).toBe("Zoya & Aman");
    expect(body.approvals.map((x: { title: string }) => x.title)).toEqual(["Client review and approval", "Album design"]);
    expect(body.deliverables[0]).toMatchObject({ name: "Edited photos", status: "pending" });
    const raw = view.body;
    for (const secret of ["INTERNAL", "STAFF ONLY", "Lead photographer", "Wedding day coverage", "assigneeId", "managerId", "ownerId", "Aniketh", "Bobby"]) expect(raw).not.toContain(secret);

    // The client approves one item and asks for changes on another; staff hear about it.
    const approve = (taskId: string, payload: object, t = token) => app.inject({ method: "POST", url: `/public/portal/${t}/approvals/${taskId}`, payload });
    expect((await approve(review.id, { decision: "changes" })).statusCode).toBe(400); // must say what to change
    expect((await approve(review.id, { decision: "changes", note: "Brighter skin tones please", name: "Zoya" })).json()).toEqual({ ok: true, approval: "changes" });
    expect((await approve(review.id, { decision: "approved", name: "Zoya" })).json().approval).toBe("approved");
    expect((await approve(review.id, { decision: "approved" })).statusCode).toBe(409);
    const after = (await call("GET", `/tasks/${review.id}`)).json();
    expect(after.approval).toBe("approved");
    expect(after.comments.at(-1)).toMatchObject({ authorId: "client", authorName: "Zoya", body: "Approved" });
    expect((await app.inject({ method: "GET", url: `/public/portal/${token}` })).json().approvals[0].notes.map((n: { body: string }) => n.body)).toEqual(["Changes requested: Brighter skin tones please", "Approved"]);
    const nonApproval = tasks.find((t) => t.title === "Wedding day coverage")!;
    expect((await approve(nonApproval.id, { decision: "approved" })).statusCode).toBe(404); // not a client item
    const elsewhere = (await call("POST", "/tasks", { title: "Other project", dueAt: "2027-01-01T10:00:00+05:30", assigneeId: "sr", approval: "pending" })).json();
    expect((await approve(elsewhere.id, { decision: "approved" })).statusCode).toBe(404); // another project's task

    // Crew can't share; turning the link off ends it.
    await call("POST", "/members", { email: "crewbie@gmail.com", role: "crew" });
    expect((await call("POST", `/projects/${p.id}/portal`, { origin: "https://crm.example" }, "ok:crewbie@gmail.com")).statusCode).toBe(403);
    expect((await call("DELETE", `/projects/${p.id}/portal`)).statusCode).toBe(204);
    expect((await app.inject({ method: "GET", url: `/public/portal/${token}` })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/public/portal/short" })).statusCode).toBe(404);

    // Deleting the project takes its checklist with it; crew can't delete.
    expect((await call("DELETE", `/projects/${p.id}`, undefined, "ok:crewbie@gmail.com")).statusCode).toBe(403);
    expect((await call("DELETE", `/projects/${p.id}`)).statusCode).toBe(204);
    expect((await call("GET", `/tasks?projectId=${p.id}`)).json()).toEqual([]);
    expect((await call("GET", `/deals/${d.id}`)).json().stage).toBe("won"); // the booking stays
  }, 60_000); // many round trips against real Firestore

  it("lets the client sign a quotation online, with an audit trail, which confirms the booking", async () => {
    const co = (await call("POST", "/companies", { name: "Nisha & Rahul", ownerId: "sr", business: "photography", address: "Pune" })).json();
    const d = (await call("POST", "/deals", { title: "Nisha & Rahul wedding", companyId: co.id, valuePaise: 1, closeAt: "2027-05-01T00:00:00+05:30", ownerId: "sr", channel: "instagram", business: "photography", stage: "proposal", eventDate: "2027-05-01" })).json();
    const validUntil = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const q = (await call("POST", "/quotes", { companyId: co.id, dealId: d.id, ownerId: "sr", business: "photography", validUntil, lines: [], terms: "Advance is non-refundable.", schedule: [] })).json();
    expect((await call("POST", `/quotes/${q.id}/sign-link`, { origin: "https://crm.example" })).statusCode).toBe(409); // nothing to sign yet
    await call("PATCH", `/quotes/${q.id}`, { lines: [{ desc: "Signature wedding", sac: "998383", qty: 1, ratePaise: 3_00_000_00 }], schedule: [{ id: "m1", label: "Booking advance", amountPaise: 90_000_00, dueDate: "2026-11-01" }] });
    const { url } = (await call("POST", `/quotes/${q.id}/sign-link`, { origin: "https://crm.example" })).json();
    const token = url.split("/sign/")[1];
    expect((await call("GET", `/quotes/${q.id}`)).json().status).toBe("sent"); // sharing marks it sent

    const view = (await app.inject({ method: "GET", url: `/public/sign/${token}` })).json();
    expect(view).toMatchObject({ client: { name: "Nisha & Rahul" }, quote: { number: q.number, status: "sent" }, deal: { title: "Nisha & Rahul wedding" } });
    expect(view.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(view)).not.toContain("ownerId");

    const sign = (body: object) => app.inject({ method: "POST", url: `/public/sign/${token}`, payload: body, headers: { "x-forwarded-for": "203.0.113.9, 10.0.0.1", "user-agent": "TestPhone" } });
    expect((await sign({ name: "Nisha Rao", fingerprint: view.fingerprint })).statusCode).toBe(400); // must tick agree
    // The studio edits the quotation after sending: the old page can't sign the new terms.
    await call("PATCH", `/quotes/${q.id}`, { terms: "Advance is non-refundable. Travel at actuals." });
    expect((await sign({ name: "Nisha Rao", agree: true, fingerprint: view.fingerprint })).statusCode).toBe(409);
    const fresh = (await app.inject({ method: "GET", url: `/public/sign/${token}` })).json();
    const ok = await sign({ name: "Nisha Rao", email: "Nisha@Example.com", agree: true, fingerprint: fresh.fingerprint });
    expect(ok.json()).toMatchObject({ ok: true, signature: { name: "Nisha Rao" } });

    const signed = (await call("GET", `/quotes/${q.id}`)).json();
    expect(signed.status).toBe("accepted");
    expect(signed.signature).toMatchObject({ name: "Nisha Rao", email: "nisha@example.com", ip: "203.0.113.9", userAgent: "TestPhone", fingerprint: fresh.fingerprint });
    expect((await call("GET", `/deals/${d.id}`)).json()).toMatchObject({ stage: "won", valuePaise: 3_00_000_00 }); // booking confirmed
    expect((await call("GET", `/projects?dealId=${d.id}`)).json()).toHaveLength(1);
    expect((await call("PATCH", `/quotes/${q.id}`, { terms: "changed" })).statusCode).toBe(422); // signed = locked
    expect((await app.inject({ method: "GET", url: `/public/sign/${token}` })).statusCode).toBe(404); // link retired after signing

    // An expired quotation can't be signed.
    const old = (await call("POST", "/quotes", { companyId: co.id, ownerId: "sr", business: "photography", validUntil: "2020-01-01", lines: [{ desc: "x", sac: "998383", qty: 1, ratePaise: 1 }] })).json();
    const oldToken = (await call("POST", `/quotes/${old.id}/sign-link`, { origin: "https://crm.example" })).json().url.split("/sign/")[1];
    const oldView = (await app.inject({ method: "GET", url: `/public/sign/${oldToken}` })).json();
    expect((await app.inject({ method: "POST", url: `/public/sign/${oldToken}`, payload: { name: "Someone", agree: true, fingerprint: oldView.fingerprint } })).statusCode).toBe(409);
  }, 60_000); // many round trips against real Firestore

  it("closes the brief's gaps: auto follow-ups, expense clients, client updates and documents, monthly retainers, website enquiries", async () => {
    const day = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
    // A new lead always gets a follow-up; sending a proposal brings it to 3 days out.
    const co = (await call("POST", "/companies", { name: "Brewhouse 27", ownerId: "sr", business: "marketing" })).json();
    const d = (await call("POST", "/deals", { title: "Brewhouse social retainer", companyId: co.id, valuePaise: 1, closeAt: "2027-01-01T00:00:00+05:30", ownerId: "sr", channel: "web", business: "marketing" })).json();
    expect(d.nextFollowUpAt).toBe(`${day(1)}T11:00:00+05:30`);
    await call("PATCH", `/deals/${d.id}`, { nextFollowUpAt: `${day(10)}T11:00:00+05:30` });
    const q = (await call("POST", "/quotes", { companyId: co.id, dealId: d.id, ownerId: "sr", business: "marketing", validUntil: day(30), lines: [{ desc: "Social Growth", sac: "998361", qty: 1, ratePaise: 75_000_00 }] })).json();
    await call("PATCH", `/quotes/${q.id}`, { status: "sent" });
    expect((await call("GET", `/deals/${d.id}`)).json().nextFollowUpAt).toBe(`${day(3)}T11:00:00+05:30`);

    // Confirmed: the retainer project; expenses on it count against its client.
    await call("PATCH", `/deals/${d.id}`, { stage: "won" });
    const p = (await call("GET", `/projects?dealId=${d.id}`)).json()[0];
    const e = (await call("POST", "/expenses", { date: day(0), category: "Production", description: "Product shoot props", amountPaise: 3_000_00, projectId: p.id })).json();
    expect(e).toMatchObject({ companyId: co.id, business: "marketing" });

    // Monthly cycles: the marketing checklist again for a month, once.
    const before = (await call("GET", `/tasks?projectId=${p.id}`)).json().length;
    const cycle = (await call("POST", `/projects/${p.id}/next-month`, { month: "2027-02" })).json();
    expect(cycle).toMatchObject({ month: "2027-02", tasksCreated: before });
    expect((await call("GET", `/tasks?projectId=${p.id}`)).json().filter((t: { title: string }) => t.title.endsWith("— Feb 2027"))).toHaveLength(before); // the template again, labelled by month
    expect(cycle.project.cycles).toEqual(["2027-02"]);
    expect((await call("POST", `/projects/${p.id}/next-month`, { month: "2027-02" })).statusCode).toBe(409);
    expect((await call("POST", `/projects/${p.id}/next-month`)).json().month).toBe("2027-03"); // the month after the last one

    // Updates and chosen documents reach the client's portal; internal links don't.
    await call("PATCH", `/projects/${p.id}`, { links: [{ label: "Brand guidelines", url: "https://drive.google.com/b", client: true }, { label: "Internal pricing sheet", url: "https://drive.google.com/x" }], campaign: "Diwali push: Meta + Google, ₹50k/month" });
    expect((await call("POST", `/projects/${p.id}/updates`, { body: "October calendar is ready for your review." })).statusCode).toBe(201);
    const { token } = (await call("POST", `/projects/${p.id}/portal`, { origin: "https://crm.example" })).json();
    const portal = (await app.inject({ method: "GET", url: `/public/portal/${token}` })).json();
    expect(portal.updates[0].body).toBe("October calendar is ready for your review.");
    expect(portal.documents).toEqual([{ label: "Brand guidelines", url: "https://drive.google.com/b" }]);
    expect(JSON.stringify(portal)).not.toContain("Internal pricing sheet");

    // Website enquiries land in Inbox as routed leads; bots and floods don't.
    const enquire = (payload: object, ip = "198.51.100.7") => app.inject({ method: "POST", url: "/public/enquiry", payload, headers: { "x-forwarded-for": ip } });
    expect((await enquire({ name: "Kiara", message: "Need a wedding film in Feb" })).statusCode).toBe(400); // email or phone needed
    expect((await enquire({ name: "Kiara", email: "kiara@example.com", business: "photography", service: "Wedding film", eventDate: "2027-02-14", message: "Need a wedding film in Feb" })).statusCode).toBe(201);
    expect((await enquire({ name: "Bot", email: "bot@spam.example", message: "Buy now cheap", website: "x" })).statusCode).toBe(400); // honeypot must be empty → refused or ignored
    const conv = (await call("GET", "/conversations")).json().find((c: { channel: string; name: string }) => c.channel === "web" && c.name === "Kiara");
    expect(conv).toMatchObject({ business: "photography", unread: true, handle: "kiara@example.com" });
    expect(conv.messages[0].body).toContain("Service: Wedding film · Event date: 2027-02-14");
    for (let i = 0; i < 4; i++) await enquire({ name: "Flood", phone: "+91 98111 00000", message: "hello there" }, "203.0.113.50");
    expect((await enquire({ name: "Flood", phone: "+91 98111 00000", message: "hello there" }, "203.0.113.50")).statusCode).toBe(201);
    expect((await enquire({ name: "Flood", phone: "+91 98111 00000", message: "hello there" }, "203.0.113.50")).statusCode).toBe(429);
    expect((await app.inject({ method: "GET", url: "/public/enquiry-info" })).json().studioName).toBeTruthy();
  }, 60_000);

  it("keeps a client's card photo: upload, serve from an unguessable address, replace, and delete with the client", async () => {
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.from([20, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(12, 1)]);
    const dataUrl = (b: Buffer, type = "webp") => `data:image/${type};base64,${b.toString("base64")}`;
    const co = (await call("POST", "/companies", { name: "Sana & Vir", ownerId: "sr", business: "photography" })).json();
    expect((await call("POST", `/companies/${co.id}/photo`, { dataUrl: dataUrl(Buffer.from("<script>alert(1)</script>"), "png") })).statusCode).toBe(400); // not really an image
    const up = (await call("POST", `/companies/${co.id}/photo`, { dataUrl: dataUrl(webp) })).json();
    expect(up.photo).toMatch(/^\/api\/public\/photos\/[\w-]{30,}$/);
    const served = await app.inject({ method: "GET", url: up.photo.replace("/api", "") }); // no sign-in: the address is the key
    expect(served.statusCode).toBe(200);
    expect(served.headers["content-type"]).toBe("image/webp");
    expect(served.headers["cache-control"]).toContain("immutable");
    expect(served.rawPayload.equals(webp)).toBe(true);
    // Replacing deletes the old picture; so does deleting the client.
    const again = (await call("POST", `/companies/${co.id}/photo`, { dataUrl: dataUrl(webp) })).json();
    expect(again.photo).not.toBe(up.photo);
    expect((await app.inject({ method: "GET", url: up.photo.replace("/api", "") })).statusCode).toBe(404);
    await call("POST", "/members", { email: "crew2@gmail.com", role: "crew" });
    expect((await call("POST", `/companies/${co.id}/photo`, { dataUrl: dataUrl(webp) }, "ok:crew2@gmail.com")).statusCode).toBe(403);
    expect((await call("PATCH", `/companies/${co.id}`, { photo: "https://evil.example/x.png" })).statusCode).toBe(400); // only CRM addresses
    await call("DELETE", `/companies/${co.id}`);
    expect((await app.inject({ method: "GET", url: again.photo.replace("/api", "") })).statusCode).toBe(404);
  });

  it("deletes records and keeps a deal's board position", async () => {
    const d = (await call("POST", "/deals", { title: "Film", companyId: "c1", valuePaise: 1, closeAt: "2026-11-30T00:00:00+05:30", ownerId: "sr", channel: "web", position: 3 })).json();
    expect(d.position).toBe(3);
    expect((await call("DELETE", `/deals/${d.id}`)).statusCode).toBe(204);
    expect((await call("DELETE", `/deals/${d.id}`)).statusCode).toBe(404);
  });

  it("saves tasks and completes them", async () => {
    const t = (await call("POST", "/tasks", { title: "Send moodboard", dueAt: "2026-10-20T10:00:00+05:30", assigneeId: "sr" })).json();
    expect(t).toMatchObject({ title: "Send moodboard", done: false, remind: false });
    // Who finished it and when is recorded by the server, whatever the device sends.
    const before = Date.now();
    const done = (await call("PATCH", `/tasks/${t.id}`, { done: true, doneAt: "2020-01-01T00:00:00+05:30" })).json();
    expect(done).toMatchObject({ done: true, status: "done" });
    expect(Date.parse(done.doneAt)).toBeGreaterThanOrEqual(before - 1000);
    expect(done.doneBy).toBe((await call("GET", "/me")).json().id);
    expect((await call("PATCH", `/tasks/${t.id}`, { title: "Send moodboard v2" })).json().doneAt).toBe(done.doneAt); // other edits keep it
    const reopened = (await call("PATCH", `/tasks/${t.id}`, { done: false, doneAt: null })).json();
    expect(reopened.doneAt).toBeUndefined(); // cleared
    expect(reopened.doneBy).toBeUndefined();
    // On a client's work it also lands on their timeline.
    const co = (await call("POST", "/companies", { name: "Tanya & Ishaan", ownerId: "sr" })).json();
    const ct = (await call("POST", "/tasks", { title: "Send the album proofs", dueAt: "2026-10-20T10:00:00+05:30", assigneeId: "sr", companyId: co.id })).json();
    await call("PATCH", `/tasks/${ct.id}`, { status: "done" });
    expect((await call("GET", "/activities")).json().some((a: { companyId?: string; type: string; text: string }) => a.companyId === co.id && a.type === "task" && a.text === "completed “Send the album proofs”")).toBe(true);
    expect((await call("POST", "/tasks", { title: "", dueAt: "2026-10-20T10:00:00+05:30", assigneeId: "sr" })).statusCode).toBe(400);
    // Only admins delete tasks; a project manager who can change them can't.
    await call("POST", "/members", { email: "pm-tasks@gmail.com", role: "pm" });
    expect((await call("DELETE", `/tasks/${ct.id}`, undefined, "ok:pm-tasks@gmail.com")).statusCode).toBe(403);
    expect((await call("DELETE", `/tasks/${ct.id}`)).statusCode).toBe(204);
    expect((await call("GET", "/tasks")).json().some((x: { id: string }) => x.id === ct.id)).toBe(false);
  });

  it("logs activity as the signed-in person; only the author can remove it", async () => {
    const me = (await call("GET", "/me")).json();
    const a = (await call("POST", "/activities", { type: "note", dealId: "d1", text: "added a note", body: "Prefers Thursday", actorId: "someone-else", at: "2000-01-01T00:00:00Z" })).json();
    expect(a).toMatchObject({ type: "note", actorId: me.id, body: "Prefers Thursday" });
    expect(a.at).not.toBe("2000-01-01T00:00:00Z");
    expect((await call("GET", "/activities?dealId=d1")).json().map((x: { id: string }) => x.id)).toContain(a.id);
    await call("POST", "/members", { email: "colleague@gmail.com" });
    expect((await call("DELETE", `/activities/${a.id}`, undefined, "ok:colleague@gmail.com")).statusCode).toBe(404);
    expect((await call("DELETE", `/activities/${a.id}`)).statusCode).toBe(204);
  });

  it("splits financial years at 1 April IST", () => {
    expect(financialYear(new Date("2027-03-31T18:29:00Z"))).toBe("26-27"); // 23:59 IST, 31 Mar
    expect(financialYear(new Date("2027-03-31T18:31:00Z"))).toBe("27-28"); // 00:01 IST, 1 Apr
    expect(financialYear(new Date("2099-12-01T00:00:00Z"))).toBe("99-00");
  });
});
