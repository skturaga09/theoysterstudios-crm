/**
 * Gmail, Calendar and project folders through the client's own Google Cloud project.
 * Each person connects their own account; a shared inbox (enquiry@) is connected by whoever signs in to it.
 * A scheduled job checks every connected account each minute: new outside emails and new meetings with unknown
 * people become Inbox leads, routed by the lead rules. Nothing is ever sent, deleted or changed in Google.
 */
import { routeLead, type RoutingRule } from "@pinnacle/shared";
import { MongoServerError, ObjectId, type Db } from "mongodb";
import type { Doc } from "./db";
import type { Fetch } from "./instagram";

export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  // Reads new meetings, and creates the Google Meet meetings scheduled from the CRM.
  "https://www.googleapis.com/auth/calendar.events",
  // Only files and folders this CRM creates; it cannot browse the rest of the account's Drive.
  "https://www.googleapis.com/auth/drive.file",
];
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR = "https://www.googleapis.com/calendar/v3/calendars/primary/events";

export type GoogleKeys = { googleClientId?: string; googleClientSecret?: string };

/** One connected Google account. Tokens are server-only — never returned by the API. */
export type GoogleAccount = {
  _id: string; // the account's email
  email: string;
  refreshToken: string;
  accessToken?: string;
  accessTokenExpiresAt?: string;
  historyId?: string;
  calendarSyncToken?: string;
  connectedBy: string;
  connectedAt: string;
  lastSyncAt?: string;
  error?: string;
};

export function googleAuthorizeUrl(clientId: string, redirectUri: string, state: string) {
  const q = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline", // a refresh token, so syncing keeps working after the hour-long access token ends
    prompt: "consent select_account",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

const json = async (res: Response) => {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = body.error as { message?: string } | string | undefined;
    throw Object.assign(new Error(typeof err === "string" ? `${err}: ${body.error_description ?? ""}` : (err?.message ?? `Google returned ${res.status}`)), { status: res.status });
  }
  return body;
};

/** Code → tokens → which account it is (via Gmail, so no extra scope is needed). */
export async function exchangeGoogleCode(f: Fetch, keys: Required<GoogleKeys>, redirectUri: string, code: string) {
  const t = await json(
    await f("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({ client_id: keys.googleClientId, client_secret: keys.googleClientSecret, code, grant_type: "authorization_code", redirect_uri: redirectUri }),
    }),
  );
  if (!t.refresh_token) throw new Error("Google didn't grant ongoing access — try connecting again");
  const scopes = String(t.scope ?? "");
  if (!GOOGLE_SCOPES.every((s) => scopes.includes(s))) throw new Error("Gmail, Calendar and Drive access are needed — tick all three boxes on Google's screen");
  const profile = await json(await f(`${GMAIL}/profile`, { headers: { authorization: `Bearer ${t.access_token}` } }));
  return {
    email: String(profile.emailAddress).toLowerCase(),
    historyId: String(profile.historyId),
    refreshToken: String(t.refresh_token),
    accessToken: String(t.access_token),
    accessTokenExpiresAt: new Date(Date.now() + Number(t.expires_in ?? 3600) * 1000).toISOString(),
  };
}

/** A valid access token for the account, refreshed (and saved) when it's within 2 minutes of expiring. */
export async function googleAccessToken(db: Db, f: Fetch, keys: Required<GoogleKeys>, acct: GoogleAccount) {
  if (acct.accessToken && acct.accessTokenExpiresAt && +new Date(acct.accessTokenExpiresAt) - Date.now() > 120_000) return acct.accessToken;
  const t = await json(
    await f("https://oauth2.googleapis.com/token", {
      method: "POST",
      body: new URLSearchParams({ client_id: keys.googleClientId, client_secret: keys.googleClientSecret, refresh_token: acct.refreshToken, grant_type: "refresh_token" }),
    }),
  );
  const accessTokenExpiresAt = new Date(Date.now() + Number(t.expires_in ?? 3600) * 1000).toISOString();
  await db.collection<GoogleAccount>("googleAccounts").updateOne({ _id: acct._id }, { $set: { accessToken: String(t.access_token), accessTokenExpiresAt } });
  return String(t.access_token);
}

/** Creates a folder the CRM can keep linking to without gaining access to the rest of Drive. */
export async function createDriveFolder(f: Fetch, token: string, name: string) {
  const folder = await json(
    await f("https://www.googleapis.com/drive/v3/files?fields=id,webViewLink", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder" }),
    }),
  );
  if (!folder.id) throw new Error("Google Drive did not return a folder ID");
  return { id: String(folder.id), url: String(folder.webViewLink || `https://drive.google.com/drive/folders/${folder.id}`) };
}

/** Lets everyone on the studio's Workspace domain edit the folder (Drive's "anyone at theoysterstudios.com"). */
export async function shareWithDomain(f: Fetch, token: string, fileId: string, domain: string) {
  await json(
    await f(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions?sendNotificationEmail=false`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ type: "domain", role: "writer", domain }),
    }),
  );
}

export async function revokeGoogle(f: Fetch, token: string) {
  await f(`https://oauth2.googleapis.com/revoke?${new URLSearchParams({ token })}`, { method: "POST" }).catch(() => undefined);
}

/* ---------- helpers ---------- */

type Header = { name: string; value: string };
type Part = { mimeType?: string; body?: { data?: string }; parts?: Part[] };
type GmailMessage = { id: string; threadId: string; labelIds?: string[]; snippet?: string; internalDate?: string; payload?: Part & { headers?: Header[] } };

const header = (m: GmailMessage, name: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";
/** "Riya Mehta <riya@halcyon.in>" → { name, email } */
export const parseAddress = (v: string) => {
  const m = v.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const email = (m ? m[2]! : v).trim().toLowerCase();
  return { name: (m?.[1] ?? "").trim(), email };
};
const domainOf = (email: string) => email.split("@")[1] ?? "";
/** Plain-text body (first text/plain part), without the quoted earlier messages; falls back to Gmail's snippet. */
export function plainText(m: GmailMessage) {
  const find = (p?: Part): string | undefined => {
    if (!p) return undefined;
    if (p.mimeType === "text/plain" && p.body?.data) return Buffer.from(p.body.data, "base64url").toString("utf8");
    for (const c of p.parts ?? []) {
      const t = find(c);
      if (t) return t;
    }
    return undefined;
  };
  const text = find(m.payload) ?? m.snippet ?? "";
  // Cut at the usual start of a quoted reply ("On Mon, … wrote:" or a line of "> ").
  const cut = text.split(/\r?\n(?:On .{5,200} wrote:|>)/)[0]!;
  return cut.trim().slice(0, 4000);
}
/** Newsletters, notifications and bounces aren't leads. */
const automated = (m: GmailMessage, from: string) =>
  !!header(m, "List-Unsubscribe") || /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|notifications?|bounce)/i.test(from) || header(m, "Auto-Submitted").toLowerCase().startsWith("auto");

type SyncContext = { db: Db; f: Fetch; rules: RoutingRule[]; active: Set<string>; ourDomains: Set<string>; ourEmails: Set<string>; memberByEmail: Map<string, string>; shared?: string };

/** Team members in a meeting: those invited, plus whoever connected the calendar unless it's the shared studio one. */
function inMeeting(ctx: SyncContext, acct: GoogleAccount, attendees: CalEvent["attendees"]) {
  const ids = (attendees ?? []).map((a) => ctx.memberByEmail.get(String(a.email).toLowerCase())).filter((x): x is string => !!x);
  return [...new Set(acct.email === ctx.shared ? ids : [acct.connectedBy, ...ids])];
}

/** Store a message once across every connected mailbox (the same email can reach enquiry@ and a person). */
async function firstTime(db: Db, key: string) {
  try {
    await db.collection<{ _id: string; at: string }>("seenMessages").insertOne({ _id: key, at: new Date().toISOString() });
    return true;
  } catch (e) {
    if (e instanceof MongoServerError && e.code === 11000) return false;
    throw e;
  }
}

/** Adds a message to the person's conversation on this channel, or opens one (a new lead, routed). */
async function upsertConversation(
  ctx: SyncContext,
  channel: "gmail" | "calendar",
  person: { email: string; name: string },
  message: { id: string; direction: "in" | "out"; body: string; at: string },
  extra: Record<string, unknown>,
  openNew: boolean,
) {
  const col = ctx.db.collection<Doc>("conversations");
  const existing = await col.findOne({ channel, externalId: person.email });
  if (existing) {
    await col.updateOne({ _id: existing._id }, { $push: { messages: message } as never, $set: { lastMessageAt: message.at, ...extra, ...(message.direction === "in" && { unread: true }) } });
    return "joined";
  }
  if (!openNew) return "skipped";
  const contact = await ctx.db.collection<Doc>("contacts").findOne({ email: person.email });
  await col.insertOne({
    _id: new ObjectId().toHexString(),
    channel,
    externalId: person.email,
    name: person.name || (contact?.name as string | undefined) || person.email,
    handle: person.email,
    city: "",
    unread: message.direction === "in",
    lastMessageAt: message.at,
    createdAt: message.at,
    ...(contact && { contactId: contact._id }),
    assigneeId: routeLead(ctx.rules, { channel }, (id) => ctx.active.has(id)),
    messages: [message],
    ...extra,
  });
  return "opened";
}

/* ---------- Gmail ---------- */

async function syncGmail(ctx: SyncContext, acct: GoogleAccount, token: string) {
  const auth = { headers: { authorization: `Bearer ${token}` } };
  const col = ctx.db.collection<GoogleAccount>("googleAccounts");
  if (!acct.historyId) {
    const p = await json(await ctx.f(`${GMAIL}/profile`, auth));
    await col.updateOne({ _id: acct._id }, { $set: { historyId: String(p.historyId) } });
    return 0;
  }
  let res = await ctx.f(`${GMAIL}/history?${new URLSearchParams({ startHistoryId: acct.historyId, historyTypes: "messageAdded" })}`, auth);
  if (res.status === 404) {
    // Too old to continue from: start again from now rather than replaying the mailbox.
    const p = await json(await ctx.f(`${GMAIL}/profile`, auth));
    await col.updateOne({ _id: acct._id }, { $set: { historyId: String(p.historyId) } });
    return 0;
  }
  const h = await json(res);
  const ids = new Set<string>();
  for (const rec of (h.history as { messagesAdded?: { message: { id: string; labelIds?: string[] } }[] }[] | undefined) ?? [])
    for (const a of rec.messagesAdded ?? []) if (a.message.labelIds?.some((l) => l === "INBOX" || l === "SENT")) ids.add(a.message.id);

  let stored = 0;
  for (const id of ids) {
    res = await ctx.f(`${GMAIL}/messages/${id}?format=full`, auth);
    if (res.status === 404) continue; // deleted since
    const m = (await json(res)) as unknown as GmailMessage;
    const from = parseAddress(header(m, "From"));
    const sent = !!m.labelIds?.includes("SENT") || from.email === acct.email;
    const at = new Date(Number(m.internalDate ?? Date.now())).toISOString();
    const subject = header(m, "Subject");
    const extra = { subject, gmailThread: { account: acct.email, threadId: m.threadId } };
    const key = `gmail:${header(m, "Message-ID") || m.id}`;

    if (sent) {
      // Our reply: joins the conversation of each outside person it went to; never opens a lead.
      const to = header(m, "To").split(",").map(parseAddress).filter((p) => p.email && !ctx.ourDomains.has(domainOf(p.email)));
      if (!to.length || !(await firstTime(ctx.db, key))) continue;
      for (const p of to) if ((await upsertConversation(ctx, "gmail", p, { id: m.id, direction: "out", body: plainText(m), at }, {}, false)) === "joined") stored++;
      continue;
    }
    if (!from.email || ctx.ourEmails.has(from.email) || ctx.ourDomains.has(domainOf(from.email)) || automated(m, from.email)) continue;
    if (!(await firstTime(ctx.db, key))) continue;
    await upsertConversation(ctx, "gmail", from, { id: m.id, direction: "in", body: plainText(m), at }, extra, true);
    stored++;
  }
  await col.updateOne({ _id: acct._id }, { $set: { historyId: String(h.historyId ?? acct.historyId) } });
  return stored;
}

/* ---------- Calendar ---------- */

type CalEvent = {
  id: string;
  status?: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  created?: string;
  htmlLink?: string;
  attendees?: { email?: string; displayName?: string; self?: boolean; organizer?: boolean; resource?: boolean }[];
};

async function syncCalendar(ctx: SyncContext, acct: GoogleAccount, token: string) {
  const auth = { headers: { authorization: `Bearer ${token}` } };
  const col = ctx.db.collection<GoogleAccount>("googleAccounts");
  const events: CalEvent[] = [];
  let syncToken = acct.calendarSyncToken;
  let pageToken: string | undefined;
  const first = !syncToken;
  do {
    const q = new URLSearchParams({ singleEvents: "true", showDeleted: "true", maxResults: "250" });
    if (syncToken) q.set("syncToken", syncToken);
    else q.set("updatedMin", new Date(Date.now() - 60_000).toISOString()); // first run: only from now on
    if (pageToken) q.set("pageToken", pageToken);
    const res = await ctx.f(`${CALENDAR}?${q}`, auth);
    if (res.status === 410) {
      // Google expired the sync token: start again from now.
      await col.updateOne({ _id: acct._id }, { $unset: { calendarSyncToken: "" } });
      return 0;
    }
    const page = await json(res);
    events.push(...(((page.items as CalEvent[] | undefined) ?? [])));
    pageToken = page.nextPageToken as string | undefined;
    if (page.nextSyncToken) syncToken = String(page.nextSyncToken);
  } while (pageToken);
  await col.updateOne({ _id: acct._id }, { $set: { calendarSyncToken: syncToken } });
  if (first) return 0;

  let stored = 0;
  for (const ev of events) {
    if (ev.status === "cancelled" || !ev.attendees?.length) continue;
    const when = ev.start?.dateTime ?? ev.start?.date;
    if (!when || +new Date(when) < Date.now() - 86_400_000) continue; // edits to old meetings aren't news
    const guests = ev.attendees.filter((a) => a.email && !a.self && !a.resource && !ctx.ourEmails.has(a.email.toLowerCase()) && !ctx.ourDomains.has(domainOf(a.email.toLowerCase())));
    for (const g of guests) {
      const email = g.email!.toLowerCase();
      if (!(await firstTime(ctx.db, `calendar:${ev.id}:${email}`))) {
        // Already filed from a teammate's calendar: this person is in the meeting too.
        await ctx.db.collection<Doc>("activities").updateMany({ eventId: ev.id }, { $addToSet: { memberIds: { $each: inMeeting(ctx, acct, ev.attendees) } } } as never);
        continue;
      }
      const contact = await ctx.db.collection<Doc>("contacts").findOne({ email });
      const label = `${ev.summary || "Meeting"} · ${new Date(when).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: ev.start?.dateTime ? "short" : undefined })}`;
      if (contact) {
        // A meeting with someone we know goes on their timeline (their open deal, if there is one).
        const deal = await ctx.db.collection<Doc>("deals").findOne({ contactId: contact._id, stage: { $nin: ["won", "lost"] } });
        await ctx.db.collection<Doc>("activities").insertOne({
          _id: new ObjectId().toHexString(),
          type: "meeting",
          ...(deal && { dealId: deal._id }),
          ...(contact.companyId ? { companyId: contact.companyId } : {}),
          actorId: "calendar",
          meetingAt: new Date(when).toISOString(), // when it happens, for the CRM calendar
          eventId: ev.id,
          memberIds: inMeeting(ctx, acct, ev.attendees), // the team members in it, so they always see it
          text: `has a meeting with ${contact.name}: ${label}`,
          at: new Date().toISOString(),
        });
      } else {
        await upsertConversation(ctx, "calendar", { email, name: g.displayName ?? "" }, { id: ev.id, direction: "in", body: `Booked: ${label}`, at: ev.created ?? new Date().toISOString() }, { subject: ev.summary ?? "Meeting", meetingAt: new Date(when).toISOString() }, true);
      }
      stored++;
    }
  }
  return stored;
}

/** A person's own Google Calendar meeting, copied in so it shows on their CRM Calendar and Home. */
export type CalendarEvent = { _id: string; memberId: string; account: string; eventId: string; title: string; start: string; end?: string; allDay: boolean; meetLink?: string; htmlLink?: string; guests: number; people: string[] };

/**
 * Every meeting on the person's calendar from yesterday to 60 days ahead — Google Meet calls made outside the CRM
 * included — replaces their previous copy, so new, moved and cancelled meetings follow within a minute.
 */
export async function mirrorCalendar(db: Db, f: Fetch, acct: GoogleAccount, token: string) {
  const q = new URLSearchParams({ singleEvents: "true", orderBy: "startTime", maxResults: "250", timeMin: new Date(Date.now() - 86_400_000).toISOString(), timeMax: new Date(Date.now() + 60 * 86_400_000).toISOString() });
  const page = await json(await f(`${CALENDAR}?${q}`, { headers: { authorization: `Bearer ${token}` } }));
  type Ev = CalEvent & { end?: { dateTime?: string; date?: string }; hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } };
  const events: CalendarEvent[] = ((page.items as Ev[] | undefined) ?? [])
    .filter((e) => e.status !== "cancelled" && (e.start?.dateTime || e.start?.date))
    // Declined invitations aren't on their day.
    .filter((e) => !e.attendees?.some((a) => a.self && (a as { responseStatus?: string }).responseStatus === "declined"))
    .map((e) => ({
      _id: `${acct.email}:${e.id}`,
      memberId: acct.connectedBy,
      account: acct.email,
      eventId: e.id,
      title: e.summary || "Busy",
      start: e.start!.dateTime ?? `${e.start!.date}T00:00:00+05:30`,
      ...(e.end && { end: e.end.dateTime ?? `${e.end.date}T00:00:00+05:30` }),
      allDay: !e.start!.dateTime,
      ...((e.hangoutLink ?? e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri) && { meetLink: e.hangoutLink ?? e.conferenceData!.entryPoints!.find((p) => p.entryPointType === "video")!.uri }),
      ...(e.htmlLink && { htmlLink: e.htmlLink }),
      guests: e.attendees?.filter((a) => !a.self && !a.resource).length ?? 0,
      people: [...new Set([acct.email, ...(e.attendees ?? []).map((a) => String(a.email ?? "").toLowerCase()).filter(Boolean)])], // who's in it, for the shared studio calendar
    }));
  const col = db.collection<CalendarEvent>("calendarEvents");
  if (events.length) await col.bulkWrite(events.map((e) => ({ replaceOne: { filter: { _id: e._id }, replacement: e, upsert: true } })));
  await col.deleteMany({ account: acct.email, _id: { $nin: events.map((e) => e._id) } });
  return events.length;
}

/** One pass over every connected account. Errors on one account are recorded on it and don't stop the others. */
export async function syncGoogle(db: Db, f: Fetch) {
  const keysDoc = (await db.collection<Doc>("setup").findOne({ _id: "keys" })) as (Doc & GoogleKeys) | null;
  if (!keysDoc?.googleClientId || !keysDoc.googleClientSecret) return { accounts: 0, stored: 0 };
  const keys = { googleClientId: keysDoc.googleClientId, googleClientSecret: keysDoc.googleClientSecret };
  const accounts = await db.collection<GoogleAccount>("googleAccounts").find().toArray();
  if (!accounts.length) return { accounts: 0, stored: 0 };

  const workspace = await db.collection<Doc>("workspace").findOne({ _id: "studio" });
  const ourDomains = new Set([String(workspace?.googleDomain ?? ""), ...accounts.map((a) => domainOf(a.email))].filter((d) => d && d !== "gmail.com"));
  const members = await db.collection<Doc>("members").find({}, { projection: { email: 1, status: 1 } }).toArray();
  const ourEmails = new Set([...accounts.map((a) => a.email), ...members.map((m) => String(m.email))]);
  const memberByEmail = new Map(members.filter((m) => m.status !== "removed").map((m) => [String(m.email).toLowerCase(), m._id]));
  const rules = ((await db.collection<Doc>("routing").findOne({ _id: "rules" }))?.rules as RoutingRule[] | undefined) ?? [];
  const active = new Set((await db.collection<Doc>("members").find({ status: { $ne: "removed" } }, { projection: { _id: 1 } }).toArray()).map((x) => x._id));
  const ctx: SyncContext = { db, f, rules, active, ourDomains, ourEmails, memberByEmail, shared: workspace?.meetingEmail ? String(workspace.meetingEmail) : undefined };

  let stored = 0;
  for (const acct of accounts) {
    try {
      const token = await googleAccessToken(db, f, keys, acct);
      stored += await syncGmail(ctx, acct, token);
      stored += await syncCalendar(ctx, acct, token);
      await mirrorCalendar(db, f, acct, token);
      await db.collection<GoogleAccount>("googleAccounts").updateOne({ _id: acct._id }, { $set: { lastSyncAt: new Date().toISOString() }, $unset: { error: "" } });
    } catch (e) {
      const status = (e as { status?: number }).status;
      const error = status === 400 || status === 401 ? "Google access was withdrawn — connect this account again" : (e as Error).message.slice(0, 200);
      await db.collection<GoogleAccount>("googleAccounts").updateOne({ _id: acct._id }, { $set: { error } });
    }
  }
  return { accounts: accounts.length, stored };
}

/**
 * Books a meeting with a Google Meet link on the organiser's calendar and emails the invite to the guests.
 * The guests are marked as seen so the next calendar check doesn't file the same meeting again.
 */
export async function scheduleMeet(db: Db, f: Fetch, token: string, m: { title: string; start: string; minutes: number; guests: string[]; notes?: string }) {
  const end = new Date(+new Date(m.start) + m.minutes * 60_000).toISOString();
  const res = await f(`${CALENDAR}?conferenceDataVersion=1&sendUpdates=all`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      summary: m.title,
      ...(m.notes && { description: m.notes }),
      start: { dateTime: m.start, timeZone: "Asia/Kolkata" },
      end: { dateTime: end, timeZone: "Asia/Kolkata" },
      attendees: m.guests.map((email) => ({ email })),
      conferenceData: { createRequest: { requestId: new ObjectId().toHexString(), conferenceSolutionKey: { type: "hangoutsMeet" } } },
    }),
  });
  if (res.status === 403) throw Object.assign(new Error("Google needs permission to add meetings: reconnect your Google account in Settings → Integrations"), { statusCode: 409 });
  const ev = await json(res);
  for (const g of m.guests) await firstTime(db, `calendar:${String(ev.id)}:${g.toLowerCase()}`);
  return { id: String(ev.id), meetLink: (ev.hangoutLink as string | undefined) ?? "", eventLink: String(ev.htmlLink ?? "") };
}
