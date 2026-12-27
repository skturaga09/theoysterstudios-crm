import { createHash } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { MongoServerError, ObjectId, type Db, type Filter, type MongoClient, type UpdateFilter } from "mongodb";
import { z, ZodError, type ZodType } from "zod";
import {
  AddMemberSchema,
  BusinessSchema,
  CreateCompanySchema,
  CreateContactSchema,
  CreateDealSchema,
  CreateActivitySchema,
  CreateInvoiceSchema,
  CreateTaskSchema,
  CreditNoteSchema,
  UpdateDraftInvoiceSchema,
  ImportContactRowSchema,
  ImportRequestSchema,
  RecordPaymentSchema,
  RoutingSchema,
  PipelinesSchema,
  UpdateCompanySchema,
  UpdateContactSchema,
  UpdateDealSchema,
  UpdateMemberSchema,
  NotificationPreferencesSchema,
  UpdateTaskSchema,
  NoteSchema,
  UpdateNoteSchema,
  IntegrationKeysSchema,
  UpdateConversationSchema,
  SetupProgressSchema,
  WorkspaceSchema,
  FinanceSettingsSchema,
  ExtrasSchema,
  ScheduleSchema,
  ClientUpdateSchema,
  EnquirySchema,
  CreateQuoteSchema,
  UpdateQuoteSchema,
  CreateExpenseSchema,
  CreateFreelancerSchema,
  CreateContentSchema,
  UpdateContentSchema,
  MARKETER_CLIENT_FIELDS,
  WORKSPACE_FIELDS,
  UpdateFreelancerSchema,
  SalarySchema,
  StaffDetailsSchema,
  StaffFileSchema,
  ContentFileSchema,
  UpdateExpenseSchema,
  CreateProjectSchema,
  UpdateProjectSchema,
  TaskCommentSchema,
  TemplatesSchema,
  type Workspace,
} from "@pinnacle/shared/schemas";
import { addDays, leadStatusOf, leastBusy, stageIn, PEOPLE_COST_CATEGORIES, planProject, routeLead, type RoutingRule, DEFAULT_FINANCE, DEFAULT_NOTIFICATION_PREFERENCES, DEFAULT_SAC, gstState, invoiceTotals as totalsOf, istDay, type FinanceSettings, accessOf, ROLE_LABEL, roleOf, type Area, DEFAULT_PIPELINES, DEFAULT_TEMPLATES, projectFromDeal, type Templates, formatFull, invoiceSoFar, invoiceTotals, type Business, type InvoiceMath, type PayType, type Pipelines, type NotificationPreferences, retainerFrom, toDmy } from "@pinnacle/shared";
import { nameFromEmail, SUPPORT_MEMBER, type Member, type Verify } from "./auth";
import type { Doc } from "./db";
import { notify, type Notification, type NotificationPreferencesDoc } from "./notifications";
import { createPaymentLink, handleRazorpayWebhook, validRazorpaySignature, type RazorpayKeys } from "./razorpay";
import { handleWhatsAppWebhook, sendReminder, sendText, waFrom, waNumberFor, type WhatsAppKeys } from "./whatsapp";
import { feedFor, toIcs } from "./calendar";
import { portalView, type PortalLink } from "./portal";
import { deletePhoto, fromDataUrl, savePhoto, type Photo } from "./photos";
import { deleteStaffFiles, readStaffFile, saveStaffFile, type StaffFile } from "./staff";
import type { GeminiKeys } from "./gemini";
import { scriptRoutes } from "./scripts";
import { LEADADS_DOC, connectPage, handleLeadgen, type LeadAdsIntegration } from "./leadads";
import { createCreditNote, createInvoice, financialYear, nextNumber } from "./invoices";
import { createDriveFolder, shareWithDomain, exchangeGoogleCode, googleAccessToken, googleAuthorizeUrl, revokeGoogle, scheduleMeet, syncGoogle, type CalendarEvent, type GoogleAccount } from "./google";
import { IG_DOC, sendInstagram, authorizeUrl, exchangeCode, handleWebhook, newVerifyToken, subscribeMessages, validSignature, type Fetch, type InstagramIntegration, type SetupKeys } from "./instagram";

/** `_id` → `id`, matching the web app's types. */
const out = ({ _id, ...rest }: { _id: string } & object) => ({ id: _id, ...rest });
const conversationOut = ({ _id, externalId: _, lastInboundAt, ...rest }: Doc) => ({
  id: _id,
  ...rest,
  // WhatsApp and Instagram only accept free-form replies for 24 hours after the person's last message.
  ...((rest.channel === "whatsapp" || rest.channel === "instagram") && lastInboundAt
    ? { windowExpiresAt: new Date(+new Date(String(lastInboundAt)) + 24 * 3_600_000).toISOString() }
    : {}),
});

/**
 * SHA-256 of what a client signs: the quotation's number, parties, items, plan, terms and validity, in a fixed
 * order. The same quotation always gives the same fingerprint; any change gives a different one.
 */
export const quoteFingerprint = (q: Doc) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        q.number, q.companyId, q.business, q.validUntil, q.supply,
        ((q.lines as { desc: string; sac: string; qty: number; ratePaise: number }[]) ?? []).map((l) => [l.desc, l.sac, l.qty, l.ratePaise]),
        ((q.schedule as { label: string; amountPaise: number; dueDate?: string }[]) ?? []).map((m) => [m.label, m.amountPaise, m.dueDate ?? ""]),
        q.terms ?? "",
      ]),
    )
    .digest("hex");

const ListQuery = z.object({
  // shortcut: the web app loads whole collections at sign-in; add paging past a few thousand records.
  limit: z.coerce.number().int().min(1).max(5000).default(5000),
  stage: z.string().optional(),
  companyId: z.string().optional(),
  dealId: z.string().optional(),
  projectId: z.string().optional(),
});

declare module "fastify" {
  interface FastifyRequest {
    member: Member;
  }
}

export function buildApp({
  db,
  client,
  verify,
  supportEmails = [],
  preParsedBody = false,
  fetch: f = globalThis.fetch,
}: {
  db: Db;
  client: MongoClient;
  verify: Verify;
  supportEmails?: string[];
  /** Cloud Functions has already read and parsed the JSON body (into `req.body`) before Fastify sees the request. */
  preParsedBody?: boolean;
  /** For calls to Instagram; tests pass a stand-in. */
  fetch?: Fetch;
}): FastifyInstance {
  const support = new Set(supportEmails.map((e) => e.trim().toLowerCase()));
  const app = Fastify({
    logger: process.env.NODE_ENV !== "test",
    // The web app calls /api/* (Vite proxy locally, Hosting rewrite in prod); routes live at the root.
    rewriteUrl: (req) => req.url!.replace(/^\/api(?=\/|\?|$)/, "") || "/",
  });
  const members = db.collection<Member>("members");
  // Webhook signatures are checked over the exact bytes received, so keep the raw body next to the parsed one.
  app.removeContentTypeParser("application/json");
  if (preParsedBody) {
    // Cloud Functions has parsed the body already and keeps the bytes as `rawBody`.
    app.addContentTypeParser("application/json", (req, _payload, done) => done(null, (req.raw as { body?: unknown }).body));
  } else {
    app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
      (req.raw as { rawBody?: string }).rawBody = body as string;
      try {
        done(null, body === "" ? undefined : JSON.parse(body as string));
      } catch (e) {
        done(Object.assign(e as Error, { statusCode: 400 }), undefined);
      }
    });
  }
  /** Called by Meta or by a browser coming back from Instagram sign-in — no CRM login; each checks its own proof. */
  const PUBLIC = new Set(["/healthz", "/public/enquiry", "/public/enquiry-info", "/integrations/razorpay/webhook", "/integrations/whatsapp/webhook", "/integrations/instagram/webhook", "/integrations/leadads/webhook", "/integrations/instagram/callback", "/integrations/google/callback", "/public/privacy-info"]);

  /**
   * Every route except /healthz needs a Google sign-in (Firebase ID token) whose verified email is on
   * the team list. Checked per request, so removing someone cuts access immediately.
   */
  /** Everything an editor's login can reach; any other address, today's or a future one, is refused. */
  const EDITOR_MAY = [/^GET \/(me|workspace|members|companies|content|notifications)$/, /^PATCH \/content\/[\w-]+$/, /^POST \/notifications\/read$/, /^(GET|POST) \/notes$/, /^(PATCH|DELETE) \/notes\/[\w-]+$/, /^GET \/scripts\/[\w-]+$/];
  const isEditor = (req: FastifyRequest) => req.member.role === "editor";
  const isPm = (req: FastifyRequest) => req.member.role === "pm";
  const isMarketer = (req: FastifyRequest) => req.member.role === "marketer";
  /** Performance marketers and content strategists: clients' content, without contacts, amounts or integrations. */
  const worksOnContent = (req: FastifyRequest) => isMarketer(req) || req.member.role === "strategist";
  app.addHook("onRequest", async (req, reply) => {
    if (PUBLIC.has(req.url.split("?")[0]!) || req.url.startsWith("/public/photos/") || req.url.startsWith("/public/calendar/") || req.url.startsWith("/public/portal/") || req.url.startsWith("/public/sign/")) return;
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    const claims = token ? await verify(token).catch(() => undefined) : undefined;
    if (!claims?.email || !claims.email_verified) return reply.code(401).send({ error: "Sign in with Google" });
    if (support.has(claims.email.toLowerCase())) {
      req.member = SUPPORT_MEMBER;
      return;
    }
    const member = await members.findOne({ email: claims.email.toLowerCase(), status: { $ne: "removed" } });
    if (!member) return reply.code(403).send({ error: "not_on_team", email: claims.email });
    if (roleOf(member.role) !== member.role) {
      // Renames the old Manager / Member roles (both become Sales) the first time that person is seen.
      member.role = roleOf(member.role);
      await members.updateOne({ _id: member._id }, { $set: { role: member.role } });
    }
    req.member = member;
    if (member.role === "editor" && !EDITOR_MAY.some((r) => r.test(`${req.method} ${req.url.split("?")[0]}`))) return reply.code(403).send({ error: "Editors work from Post production only" });
    if (req.url === "/me") {
      // First sign-in activates the invite and fills name/photo from Google.
      const $set: Partial<Member> = { status: "active", lastSignInAt: new Date().toISOString() };
      if (claims.picture) $set.photoURL = claims.picture;
      if (claims.name && member.name === nameFromEmail(member.email)) $set.name = claims.name;
      req.member = (await members.findOneAndUpdate({ _id: member._id }, { $set }, { returnDocument: "after" }))!;
    }
  });
  const adminOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.member.role !== "admin") return reply.code(403).send({ error: "Admins only" });
  };
  /*
   * Roles (the shared ACCESS table, explained in Settings → Team & access). Each area — sales (leads, Inbox,
   * clients, activity), projects (and their tasks), finance (invoices) — is edit, own, view or none per role.
   * Sales "own": change only records you own, never hand them to someone else, and with "Sales sees everyone's
   * leads" off, see only your own deals. Crew "own": only the projects you're on and the tasks given to you.
   * Lists a role can't see come back empty, so the app loads the same way for everyone.
   */
  const access = (req: FastifyRequest, area: Area) => accessOf(req.member.role, area);
  const AREA_NAME: Record<Area, string> = { sales: "leads and clients", projects: "projects", finance: "invoices" };
  const denied = (req: FastifyRequest, area: Area) => `${ROLE_LABEL[roleOf(req.member.role)]} can't change ${AREA_NAME[area]}`;
  /** preHandler: the role must be able to change this area (fully, or — with `own` — their own part of it). */
  const mayChange = (area: Area, own = true) => async (req: FastifyRequest, reply: FastifyReply) => {
    const a = access(req, area);
    if (a !== "edit" && !(own && a === "own")) return reply.code(403).send({ error: denied(req, area) });
  };
  const NOTHING: Filter<Doc> = { _id: { $in: [] as string[] } };
  /** For Sales who can't see others' deals: the ids of the deals they own. Otherwise undefined (no limit). */
  const ownDealIds = async (req: FastifyRequest): Promise<string[] | undefined> => {
    if (access(req, "sales") !== "own" || (await getWorkspace()).membersSeeAllDeals) return undefined;
    return (await db.collection<Doc>("deals").find({ ownerId: req.member._id }, { projection: { _id: 1 } }).toArray()).map((d) => d._id);
  };
  /** Crew: the projects they're on — as manager, in the crew, or with a task of theirs. Otherwise undefined. */
  const crewProjects = async (req: FastifyRequest) => {
    if (access(req, "projects") !== "own") return undefined;
    const me = req.member._id;
    const viaTasks = (await db.collection<Doc>("tasks").find({ assigneeId: me, projectId: { $exists: true } }, { projection: { projectId: 1 } }).toArray()).map((t) => String(t.projectId));
    return db.collection<Doc>("projects").find({ $or: [{ managerId: me }, { "crew.memberId": me }, { _id: { $in: viaTasks } }] }, { projection: { companyId: 1, dealId: 1 } }).toArray();
  };
  /** For roles that see only their own work: the clients of their projects and of the tasks given to them. */
  const crewCompanies = async (req: FastifyRequest) => {
    const mine = await crewProjects(req);
    if (!mine) return undefined;
    const viaTasks = await db.collection<Doc>("tasks").distinct("companyId", { assigneeId: req.member._id, companyId: { $exists: true } });
    // Content strategists work on every marketing client.
    const all = req.member.role === "strategist" ? await db.collection<Doc>("companies").distinct("_id", { business: "marketing" }) : [];
    return [...new Set([...mine.map((p) => String(p.companyId)), ...viaTasks.map(String), ...all])];
  };
  const isLastAdmin = async (m: Member) => m.role === "admin" && (await members.countDocuments({ role: "admin", status: { $ne: "removed" } })) <= 1;

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: "Invalid input", issues: err.issues });
    if (err instanceof MongoServerError && err.code === 11000) return reply.code(409).send({ error: "Already exists", key: err.keyValue });
    app.log.error(err);
    return reply.code(500).send({ error: "Internal error" });
  });

  app.get("/healthz", async () => ({ ok: true, service: "api", tz: "Asia/Kolkata" }));

  /* ---------- Workspace (one document) ---------- */
  const workspaceCol = db.collection<{ _id: string } & Workspace>("workspace");
  const getWorkspace = async (): Promise<Workspace> => {
    const doc = await workspaceCol.findOne({ _id: "studio" });
    if (!doc) return WorkspaceSchema.parse({ studioName: "The Oyster Studios" });
    const { _id, ...w } = doc;
    return WorkspaceSchema.parse(w); // fills settings added after the document was saved
  };
  // Editors get the studio's name and nothing else (no GSTIN, bank or enquiry addresses).
  app.get("/workspace", async (req) => {
    const w = await getWorkspace();
    if (isEditor(req)) return WorkspaceSchema.parse({ studioName: w.studioName });
    return worksOnContent(req) ? WorkspaceSchema.parse({ studioName: w.studioName, meetingEmail: w.meetingEmail }) : w;
  });
  app.put("/workspace", { preHandler: adminOnly }, async (req) => {
    const w = WorkspaceSchema.parse(req.body);
    await workspaceCol.replaceOne({ _id: "studio" }, w, { upsert: true });
    return w;
  });

  /* ---------- Integration setup: checklist progress + the keys the client pastes in ---------- */
  const setupCol = db.collection<{ _id: string; done?: string[] } & Record<string, unknown>>("setup");
  app.get("/setup/progress", { preHandler: adminOnly }, async () => ({ done: (await setupCol.findOne({ _id: "progress" }))?.done ?? [] }));
  app.put("/setup/progress", { preHandler: adminOnly }, async (req) => {
    const { done } = SetupProgressSchema.parse(req.body);
    await setupCol.replaceOne({ _id: "progress" }, { done: [...new Set(done)] }, { upsert: true });
    return { done: [...new Set(done)] };
  });
  /** IDs come back so the page can show them; secrets never leave the server — only whether one is saved. */
  const keysView = (k: Record<string, unknown> | null) => ({
    googleClientId: String(k?.googleClientId ?? ""),
    googleClientSecretSaved: !!k?.googleClientSecret,
    instagramAppId: String(k?.instagramAppId ?? ""),
    instagramAppSecretSaved: !!k?.instagramAppSecret,
    metaAppSecretSaved: !!k?.metaAppSecret,
    // Not a secret from admins: they paste it into Meta so Meta can prove it's talking to this CRM.
    webhookVerifyToken: String(k?.webhookVerifyToken ?? ""),
    geminiKeySaved: !!k?.geminiKey,
    razorpayKeyId: String(k?.razorpayKeyId ?? ""),
    razorpayKeySecretSaved: !!k?.razorpayKeySecret,
    razorpayWebhookSecretSaved: !!k?.razorpayWebhookSecret,
    whatsappPhoneNumberId: String(k?.whatsappPhoneNumberId ?? ""),
    whatsappMarketingPhoneNumberId: String(k?.whatsappMarketingPhoneNumberId ?? ""),
    whatsappTokenSaved: !!k?.whatsappToken,
    whatsappReminderTemplate: String(k?.whatsappReminderTemplate ?? ""),
    whatsappTemplateLanguage: String(k?.whatsappTemplateLanguage ?? ""),
  });
  const getKeys = async () => ((await setupCol.findOne({ _id: "keys" })) ?? {}) as SetupKeys & RazorpayKeys & WhatsAppKeys & GeminiKeys;
  app.get("/setup/keys", { preHandler: adminOnly }, async () => {
    if (!(await getKeys()).webhookVerifyToken) await setupCol.updateOne({ _id: "keys" }, { $set: { webhookVerifyToken: newVerifyToken() } }, { upsert: true });
    return keysView(await setupCol.findOne({ _id: "keys" }));
  });
  app.put("/setup/keys", { preHandler: adminOnly }, async (req) => {
    // Only the fields typed in change; a blank field keeps what's saved.
    const changes = Object.fromEntries(Object.entries(IntegrationKeysSchema.parse(req.body)).filter(([, v]) => v !== ""));
    if (Object.keys(changes).length) await setupCol.updateOne({ _id: "keys" }, { $set: { ...changes, updatedAt: now(), updatedBy: req.member._id } }, { upsert: true });
    return keysView(await setupCol.findOne({ _id: "keys" }));
  });

  /* ---------- Instagram (the client's own Meta app) ---------- */
  const integrations = db.collection<InstagramIntegration>("integrations");
  const origin = z.string().regex(/^(https:\/\/[a-z0-9.-]+|http:\/\/localhost:\d+)$/i, "Unexpected site address");

  const googleAccounts = db.collection<GoogleAccount>("googleAccounts");
  /** Status of each channel, for the Integrations page and the sidebar. Never includes tokens. */
  app.get("/integrations", async (req) => {
    const igs = await integrations.find({ _id: { $in: Object.values(IG_DOC) } }).toArray();
    const keys = await getKeys();
    const accounts = await googleAccounts.find({}, { projection: { email: 1, connectedBy: 1, connectedAt: 1, lastSyncAt: 1, error: 1 } }).sort({ email: 1 }).toArray();
    // Project managers and performance marketers don't see the studio's integrations: only whether reminders go by WhatsApp, and their own Google account.
    if (isPm(req) || worksOnContent(req))
      return {
        instagram: { connected: false, accounts: [] }, razorpay: { ready: false, webhook: false }, leadads: { connected: false, pages: [] },
        whatsapp: { connected: !!keys.whatsappPhoneNumberId && !!keys.whatsappToken, marketing: false },
        google: { ready: !!(keys as { googleClientId?: string }).googleClientId, accounts: accounts.filter((a) => a.connectedBy === req.member._id).map(({ _id: _, ...a }) => a) },
      };
    return {
      instagram: {
        connected: igs.length > 0,
        accounts: igs.map((ig) => ({ business: ig.business ?? "photography", username: ig.username, lastEventAt: ig.lastEventAt, tokenExpiresAt: ig.tokenExpiresAt, connectedAt: ig.connectedAt, refreshError: ig.refreshError })),
      },
      razorpay: { ready: !!keys.razorpayKeyId && !!keys.razorpayKeySecret, webhook: !!keys.razorpayWebhookSecret },
      leadads: await (async () => {
        const pages = await db.collection<LeadAdsIntegration>("integrations").find({ _id: { $in: Object.values(LEADADS_DOC) } }).toArray();
        return { connected: pages.length > 0, pages: pages.map((p) => ({ business: p.business ?? "photography", pageName: p.pageName, connectedAt: p.connectedAt, lastEventAt: p.lastEventAt })) };
      })(),
      whatsapp: { connected: !!keys.whatsappPhoneNumberId && !!keys.whatsappToken, marketing: !!keys.whatsappMarketingPhoneNumberId && !!keys.whatsappToken, lastEventAt: (await db.collection<Doc>("integrations").findOne({ _id: "whatsapp" }))?.lastEventAt as string | undefined },
      google: { ready: !!(keys as { googleClientId?: string }).googleClientId && !!(keys as { googleClientSecret?: string }).googleClientSecret, accounts: accounts.map(({ _id: _, ...a }) => a) },
    };
  });

  /* ---------- Google (Gmail + Calendar), the client's own Google Cloud project ---------- */
  /** Anyone on the team connects their own Google account; whoever signs in to enquiry@ connects that one. */
  app.post("/integrations/google/start", async (req, reply) => {
    const site = origin.parse((req.body as { origin?: unknown } | undefined)?.origin);
    const keys = (await getKeys()) as { googleClientId?: string; googleClientSecret?: string };
    if (!keys.googleClientId || !keys.googleClientSecret) return reply.code(409).send({ error: "An admin needs to finish the Google setup first" });
    const state = newVerifyToken();
    await setupCol.insertOne({ _id: `goauth:${state}`, site, memberId: req.member._id, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() });
    return { url: googleAuthorizeUrl(keys.googleClientId, `${site}/api/integrations/google/callback`, state) };
  });
  app.get("/integrations/google/callback", async (req, reply) => {
    const q = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).parse(req.query);
    const pending = q.state ? await setupCol.findOneAndDelete({ _id: `goauth:${q.state}` }) : null;
    if (!pending || String(pending.expiresAt) < now()) return reply.code(400).type("text/plain").send("This sign-in link has expired. Go back to the CRM and click Connect again.");
    const back = (status: string, detail?: string) => reply.redirect(`${pending.site}/settings/integrations?google=${encodeURIComponent(status)}${detail ? `&detail=${encodeURIComponent(detail)}` : ""}`);
    if (!q.code) return back(q.error === "access_denied" ? "cancelled" : "error");
    try {
      const keys = (await getKeys()) as { googleClientId: string; googleClientSecret: string };
      const got = await exchangeGoogleCode(f, keys, `${pending.site}/api/integrations/google/callback`, q.code);
      await googleAccounts.replaceOne(
        { _id: got.email },
        { email: got.email, refreshToken: got.refreshToken, accessToken: got.accessToken, accessTokenExpiresAt: got.accessTokenExpiresAt, historyId: got.historyId, connectedBy: String(pending.memberId), connectedAt: now() },
        { upsert: true },
      );
      return back("connected", got.email);
    } catch (e) {
      app.log.error(e);
      return back("error", (e as Error).message.slice(0, 160));
    }
  });
  /** Admins can disconnect any account; anyone can disconnect one they connected. Also withdraws Google access. */
  app.delete<{ Params: { email: string } }>("/integrations/google/:email", async (req, reply) => {
    const acct = await googleAccounts.findOne({ _id: req.params.email.toLowerCase() });
    if (!acct) return reply.code(404).send({ error: "Not connected" });
    if (req.member.role !== "admin" && acct.connectedBy !== req.member._id) return reply.code(403).send({ error: "Only an admin or the person who connected it can disconnect it" });
    await revokeGoogle(f, acct.refreshToken);
    await googleAccounts.deleteOne({ _id: acct._id });
    await db.collection("calendarEvents").deleteMany({ account: acct.email }); // their copied meetings go too
    return reply.code(204).send();
  });
  /** Admins: check every connected account now instead of waiting for the next minute. */
  app.post("/integrations/google/sync", { preHandler: adminOnly }, async () => syncGoogle(db, f));
  app.post("/integrations/instagram/start", { preHandler: adminOnly }, async (req, reply) => {
    const body = (req.body ?? {}) as { origin?: unknown; business?: unknown };
    const site = origin.parse(body.origin);
    const business = BusinessSchema.default("photography").parse(body.business);
    const keys = await getKeys();
    if (!keys.instagramAppId || !keys.instagramAppSecret) return reply.code(409).send({ error: "Save the Instagram App ID and secret first" });
    const state = newVerifyToken();
    await setupCol.insertOne({ _id: `oauth:${state}`, site, business, memberId: req.member._id, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() });
    return { url: authorizeUrl(keys.instagramAppId, `${site}/api/integrations/instagram/callback`, state) };
  });
  /** Instagram sends the browser back here after sign-in. The one-time `state` proves the visit started in the CRM. */
  app.get("/integrations/instagram/callback", async (req, reply) => {
    const q = z.object({ code: z.string().optional(), state: z.string().optional(), error_description: z.string().optional() }).parse(req.query);
    const pending = q.state ? await setupCol.findOneAndDelete({ _id: `oauth:${q.state}` }) : null;
    if (!pending || String(pending.expiresAt) < now()) return reply.code(400).type("text/plain").send("This sign-in link has expired. Go back to the CRM and click Connect Instagram again.");
    const back = (status: string, detail = "") =>
      reply.redirect(`${pending.site}/settings/integrations?setup=meta&instagram=${encodeURIComponent(status)}${detail ? `&detail=${encodeURIComponent(detail)}` : ""}`);
    if (!q.code) return back(q.error_description ? "cancelled" : "error");
    try {
      const keys = await getKeys();
      const got = await exchangeCode(f, { instagramAppId: keys.instagramAppId!, instagramAppSecret: keys.instagramAppSecret! }, `${pending.site}/api/integrations/instagram/callback`, q.code);
      const business = BusinessSchema.catch("photography").parse(pending.business);
      // Instagram signs in whichever account the browser is on — refuse the wrong one rather than silently
      // re-pointing a business's DMs (they'd be lost without an error).
      const others = await integrations.find({ _id: { $in: Object.values(IG_DOC) } }).toArray();
      const elsewhere = others.find((o) => o.igUserId === got.igUserId && o._id !== IG_DOC[business]);
      if (elsewhere) return back("in-use", `@${got.username}`);
      const current = others.find((o) => o._id === IG_DOC[business]);
      if (current && current.igUserId !== got.igUserId) return back("wrong-account", `@${got.username}`);
      await subscribeMessages(f, got.token);
      const at = now();
      await integrations.replaceOne(
        { _id: IG_DOC[business] },
        { business, igUserId: got.igUserId, username: got.username, accessToken: got.token, tokenIssuedAt: at, tokenExpiresAt: new Date(Date.now() + got.expiresIn * 1000).toISOString(), connectedAt: at, connectedBy: String(pending.memberId) },
        { upsert: true },
      );
      return back("connected", `@${got.username}`);
    } catch (e) {
      app.log.error(e);
      return back("error", (e as Error).message.slice(0, 200)); // Meta's own reason, shown in Settings
    }
  });
  app.post("/integrations/instagram/disconnect", { preHandler: adminOnly }, async (req) => {
    const business = BusinessSchema.default("photography").parse((req.body as { business?: unknown } | undefined)?.business);
    await integrations.deleteOne({ _id: IG_DOC[business] });
    return { connected: false };
  });
  /** Meta checks the address once ("subscribe" + our verify token) and then posts each new message, signed. */
  app.get("/integrations/instagram/webhook", async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const token = (await getKeys()).webhookVerifyToken;
    if (q["hub.mode"] === "subscribe" && token && q["hub.verify_token"] === token) return reply.type("text/plain").send(q["hub.challenge"] ?? "");
    return reply.code(403).send({ error: "Verify token doesn't match" });
  });
  app.post("/integrations/instagram/webhook", async (req, reply) => {
    const keys = await getKeys();
    const raw = (req.raw as { rawBody?: string | Buffer }).rawBody;
    if (!validSignature(raw, req.headers["x-hub-signature-256"] as string | undefined, [keys.metaAppSecret, keys.instagramAppSecret])) return reply.code(401).send({ error: "Bad signature" });
    return handleWebhook(db, f, req.body as Parameters<typeof handleWebhook>[2]);
  });
  /** My meetings from my connected Google Calendar (yesterday onwards), for my Calendar and Home. */
  // Your own connected calendar, plus any meeting you're invited to on another one — the shared studio
  // meetings account shows each person only the meetings they're in.
  app.get("/calendar/mine", async (req) => {
    const shared = (await getWorkspace()).meetingEmail;
    const mine = { $or: [{ memberId: req.member._id, ...(shared ? { account: { $ne: shared } } : {}) }, { people: req.member.email.toLowerCase() }] };
    const events = await db.collection<CalendarEvent>("calendarEvents").find({ ...mine, start: { $gte: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) } }).sort({ start: 1 }).limit(1000).toArray();
    const seen = new Set<string>(); // one meeting on two calendars shows once
    return events.filter((e) => !seen.has(e.eventId) && !!seen.add(e.eventId)).map(({ _id, memberId: _m, account: _a, ...e }) => ({ id: _id, ...e }));
  });

  /* ---------- Google Meet: schedule a meeting with a client from the CRM, on your own Google Calendar ---------- */
  app.post("/meetings", async (req, reply) => {
    const m = z
      .object({
        title: z.string().trim().min(1, "Give the meeting a title").max(200),
        start: z.iso.datetime({ offset: true }),
        minutes: z.number().int().min(15).max(480),
        guests: z.array(z.string().trim().toLowerCase().pipe(z.email("Check the guest's email address"))).min(1, "Add the client's email").max(20),
        notes: z.string().trim().max(2000).optional(),
        dealId: z.string().optional(),
        companyId: z.string().optional(),
      })
      .parse(req.body);
    if (+new Date(m.start) < Date.now() - 5 * 60_000) return reply.code(422).send({ error: "Pick a time in the future" });
    // Performance marketers book only for the clients and projects they work on (booking moves the lead's follow-up).
    if (worksOnContent(req) && ((m.companyId && !(await crewCompanies(req))?.includes(m.companyId)) || (m.dealId && !(await crewProjects(req))?.some((p) => p.dealId === m.dealId))))
      return reply.code(403).send({ error: "That's a client you don't work on" });
    const keys = (await getKeys()) as { googleClientId?: string; googleClientSecret?: string };
    // Booked from the studio's meetings account when one is set, otherwise from your own connected account.
    const shared = (await getWorkspace()).meetingEmail;
    const acct = (shared && (await googleAccounts.findOne({ _id: shared }))) || (await googleAccounts.findOne({ connectedBy: req.member._id }));
    if (!keys.googleClientId || !keys.googleClientSecret || !acct)
      return reply.code(409).send({
        error: shared
          ? `The studio's meetings account (${shared}) isn't connected. An admin connects it in Settings → Integrations → Google Calendar.`
          : "No Google account to book from. An admin sets the studio's meetings account in Settings → Workspace and connects it in Settings → Integrations.",
      });
    // On someone else's calendar, the person booking is invited too, so it's on their calendar and in their CRM.
    const me = req.member.email.toLowerCase();
    const ownCalendar = acct.connectedBy === req.member._id && acct.email !== shared;
    if (!ownCalendar && acct.email !== me && !m.guests.includes(me)) m.guests.push(me);
    const team = (await db.collection<Doc>("members").find({ email: { $in: m.guests }, status: { $ne: "removed" } }, { projection: { _id: 1 } }).toArray()).map((x) => x._id);
    try {
      const token = await googleAccessToken(db, f, { googleClientId: keys.googleClientId, googleClientSecret: keys.googleClientSecret }, acct);
      const ev = await scheduleMeet(db, f, token, m);
      const label = new Date(m.start).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
      // The meeting is the lead's next follow-up: the given lead, or the client's open one.
      const deals = db.collection<Doc>("deals");
      const deal = m.dealId
        ? await deals.findOne({ _id: m.dealId })
        : m.companyId
          ? await deals.findOne({ companyId: m.companyId, stage: { $nin: ["won", "lost"] } }, { sort: { createdAt: -1 } })
          : null;
      const updated = deal && deal.stage !== "lost"
        ? await deals.findOneAndUpdate({ _id: deal._id }, { $set: { nextFollowUpAt: new Date(m.start).toISOString(), nextStep: `Google Meet: ${m.title} · ${label}`.slice(0, 240) } }, { returnDocument: "after" })
        : null;
      const activity: Doc = {
        _id: new ObjectId().toHexString(),
        type: "meeting",
        ...(deal && { dealId: deal._id }),
        ...(m.companyId && { companyId: m.companyId }),
        actorId: req.member._id,
        text: `scheduled a Google Meet: ${m.title} · ${label}`,
        meetingAt: new Date(m.start).toISOString(),
        meetLink: ev.meetLink,
        eventId: ev.id,
        memberIds: [...new Set([req.member._id, ...team])],
        at: now(),
      };
      await db.collection<Doc>("activities").insertOne(activity);
      return reply.code(201).send({ ...ev, activity: out(activity), ...(updated && !worksOnContent(req) && { deal: out(updated) }) });
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode ?? 502;
      return reply.code(status).send({ error: (e as Error).message });
    }
  });

  /* ---------- Meta Lead Ads (the studio's own Meta app and Facebook Page) ---------- */
  app.post("/integrations/leadads/connect", { preHandler: adminOnly }, async (req, reply) => {
    const { pageId, token, business } = z
      .object({ pageId: z.string().trim().regex(/^\d{5,25}$/, "The Page ID is a long number"), token: z.string().trim().regex(/^EA[A-Za-z0-9]{40,}$/, "A Meta access token starts with EA"), business: BusinessSchema.default("photography") })
      .parse(req.body);
    if (!(await getKeys()).metaAppSecret) return reply.code(409).send({ error: "Save the Meta App secret first (it checks that leads really come from Meta)" });
    try {
      const pagesCol = db.collection<LeadAdsIntegration>("integrations");
      const other = await pagesCol.findOne({ _id: { $in: Object.values(LEADADS_DOC).filter((d) => d !== LEADADS_DOC[business]) }, pageId });
      if (other) return reply.code(409).send({ error: `That Page (${other.pageName}) is already connected for the other business` });
      const page = await connectPage(f, pageId, token);
      await pagesCol.replaceOne({ _id: LEADADS_DOC[business] }, { ...page, business, connectedAt: now(), connectedBy: req.member._id }, { upsert: true });
      return { connected: true, pageName: page.pageName };
    } catch (e) {
      return reply.code(422).send({ error: `Meta said: ${(e as Error).message}` });
    }
  });
  app.post("/integrations/leadads/disconnect", { preHandler: adminOnly }, async (req) => {
    const business = BusinessSchema.default("photography").parse((req.body as { business?: unknown } | undefined)?.business);
    await db.collection("integrations").deleteOne({ _id: LEADADS_DOC[business] } as never);
    return { connected: false };
  });
  /** Meta checks the address once, then posts each new lead's id, signed with the app secret. */
  app.get("/integrations/leadads/webhook", async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const token = (await getKeys()).webhookVerifyToken;
    if (q["hub.mode"] === "subscribe" && token && q["hub.verify_token"] === token) return reply.type("text/plain").send(q["hub.challenge"] ?? "");
    return reply.code(403).send({ error: "Verify token doesn't match" });
  });
  app.post("/integrations/leadads/webhook", async (req, reply) => {
    const keys = await getKeys();
    const raw = (req.raw as { rawBody?: string | Buffer }).rawBody;
    if (!validSignature(raw, req.headers["x-hub-signature-256"] as string | undefined, [keys.metaAppSecret])) return reply.code(401).send({ error: "Bad signature" });
    return handleLeadgen(db, f, req.body as Parameters<typeof handleLeadgen>[2]);
  });

  /* ---------- WhatsApp Cloud API (the studio's own Meta app and number) ---------- */
  app.get("/integrations/whatsapp/webhook", async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const token = (await getKeys()).webhookVerifyToken;
    if (q["hub.mode"] === "subscribe" && token && q["hub.verify_token"] === token) return reply.type("text/plain").send(q["hub.challenge"] ?? "");
    return reply.code(403).send({ error: "Verify token doesn't match" });
  });
  app.post("/integrations/whatsapp/webhook", async (req, reply) => {
    const keys = await getKeys();
    const raw = (req.raw as { rawBody?: string | Buffer }).rawBody;
    if (!validSignature(raw, req.headers["x-hub-signature-256"] as string | undefined, [keys.metaAppSecret])) return reply.code(401).send({ error: "Bad signature" });
    return handleWhatsAppWebhook(db, keys, req.body as Parameters<typeof handleWhatsAppWebhook>[2]);
  });

  /* ---------- Razorpay (the studio's own account): paid links record themselves ---------- */
  app.post("/integrations/razorpay/webhook", async (req, reply) => {
    const keys = await getKeys();
    const raw = (req.raw as { rawBody?: string | Buffer }).rawBody;
    if (!validRazorpaySignature(raw, req.headers["x-razorpay-signature"] as string | undefined, keys.razorpayWebhookSecret)) return reply.code(401).send({ error: "Bad signature" });
    return handleRazorpayWebhook(db, req.body as Parameters<typeof handleRazorpayWebhook>[1]);
  });

  /* ---------- Website enquiries: a public form that drops straight into Inbox as a routed lead ---------- */
  const enquiryHits = new Map<string, number[]>(); // shortcut: per-instance rate limit; enough for a studio's site
  app.get("/public/enquiry-info", async () => {
    const w = await getWorkspace();
    return { studioName: w.studioName, email: w.enquiryEmail || undefined, whatsapp: w.whatsappNumber || undefined };
  });
  app.post("/public/enquiry", async (req, reply) => {
    const ip = String(req.headers["x-forwarded-for"] ?? "").split(",")[0]!.trim() || req.ip;
    const recent = (enquiryHits.get(ip) ?? []).filter((t) => Date.now() - t < 600_000);
    if (recent.length >= 5) return reply.code(429).send({ error: "Too many enquiries from here — please try again in a few minutes" });
    enquiryHits.set(ip, [...recent, Date.now()]);
    const e = EnquirySchema.parse(req.body);
    if (e.website) return { ok: true }; // honeypot filled: a bot — say thanks, store nothing
    const at = now();
    const details = [e.service && `Service: ${e.service}`, e.budget && `Budget: ${e.budget}`, e.eventDate && `Event date: ${e.eventDate}`, e.location && `Location: ${e.location}`, e.phone && `Phone: ${e.phone}`, e.email && `Email: ${e.email}`].filter(Boolean).join(" · ");
    const message = { id: new ObjectId().toHexString(), direction: "in", body: `Website form · ${details}\n\n${e.message}`, at };
    const key = e.email ?? e.phone!.replace(/\D/g, "");
    const conversations = db.collection<Doc>("conversations");
    const existing = await conversations.findOne({ channel: "web", externalId: key });
    if (existing) {
      await conversations.updateOne({ _id: existing._id }, { $push: { messages: message } as never, $set: { lastMessageAt: at, unread: true } });
    } else {
      const rules = (await db.collection<{ _id: string; rules: RoutingRule[] }>("routing").findOne({ _id: "rules" }))?.rules ?? [];
      const active = new Set((await members.find({ status: { $ne: "removed" } }, { projection: { _id: 1 } }).toArray()).map((x) => x._id));
      const contact = e.email ? await db.collection<Doc>("contacts").findOne({ email: e.email }) : null;
      await conversations.insertOne({
        _id: new ObjectId().toHexString(),
        channel: "web",
        externalId: key,
        name: e.name,
        handle: e.email ?? e.phone!,
        city: e.location ?? "",
        unread: true,
        lastMessageAt: at,
        createdAt: at,
        ...(e.business && { business: e.business }),
        ...(contact && { contactId: contact._id }),
        assigneeId: routeLead(rules, { channel: "web", city: e.location }, (id) => active.has(id)),
        messages: [message],
      });
    }
    return reply.code(201).send({ ok: true });
  });

  /** What the public privacy page needs: who the studio is and how to reach them. */
  app.get("/public/privacy-info", async () => {
    const w = await getWorkspace();
    return { studioName: w.studioName, legalName: w.legalName, address: w.address, contactEmail: w.enquiryEmail };
  });

  /* ---------- Inbox conversations (filled by the channel integrations) ---------- */
  const conversationsCol = db.collection<Doc>("conversations");
  app.get("/conversations", async (req) => {
    if (access(req, "sales") === "none") return [];
    // Sales limited to their own deals sees the conversations assigned to them.
    const mine = (await ownDealIds(req)) ? { assigneeId: req.member._id } : {};
    return (await conversationsCol.find(mine).sort({ lastMessageAt: -1 }).limit(2000).toArray()).map(conversationOut);
  });
  app.patch<{ Params: { id: string } }>("/conversations/:id", { preHandler: mayChange("sales") }, async (req, reply) => {
    const changes = UpdateConversationSchema.parse(req.body);
    // null clears a link (e.g. undoing "Create deal"); anything else is set.
    const update: UpdateFilter<Doc> = {};
    const set = Object.entries(changes).filter(([, v]) => v !== null && v !== undefined);
    const unset = Object.entries(changes).filter(([, v]) => v === null);
    if (set.length) update.$set = Object.fromEntries(set);
    if (unset.length) update.$unset = Object.fromEntries(unset.map(([k]) => [k, true as const]));
    const doc = await conversationsCol.findOneAndUpdate({ _id: req.params.id }, update, { returnDocument: "before" });
    if (!doc) return reply.code(404).send({ error: "Not found" });
    if (changes.assigneeId && changes.assigneeId !== doc.assigneeId)
      await notify(db, [changes.assigneeId], { kind: "lead", text: `${req.member.name} gave you the conversation with ${doc.name}`, link: `/inbox/${doc._id}` }, req.member._id);
    Object.assign(doc, changes);
    for (const [k, v] of Object.entries(changes)) if (v === null) delete (doc as Record<string, unknown>)[k];
    return conversationOut(doc);
  });

  /** Reply from the Inbox: goes out on WhatsApp or Instagram (within their 24-hour window) and joins the thread. */
  app.post<{ Params: { id: string } }>("/conversations/:id/reply", { preHandler: mayChange("sales") }, async (req, reply) => {
    const { body } = z.object({ body: z.string().trim().min(1, "Write a reply").max(4000) }).parse(req.body);
    const c = await conversationsCol.findOne({ _id: req.params.id });
    if (!c) return reply.code(404).send({ error: "Not found" });
    const keys = await getKeys();
    let id: string;
    try {
      if (c.channel === "whatsapp") {
        // From the number the chat came in on (older chats: Photography's).
        const from = waFrom(keys, c.waNumberId as string | undefined);
        if (!from) return reply.code(409).send({ error: c.waNumberId ? "The WhatsApp number this chat came in on isn't set up any more — check Settings → Integrations" : "WhatsApp isn't connected yet — set it up in Settings → Integrations" });
        id = await sendText(f, from, String(c.externalId).split(":").pop()!, body);
      } else if (c.channel === "instagram") {
        // The account the chat came in on; chats from before there were two accounts are TheOysterStudios'.
        const via = c.igAccount as { id: string; username: string } | undefined;
        const ig = await integrations.findOne(via ? { igUserId: via.id } : { _id: IG_DOC.photography });
        if (!ig) return reply.code(409).send({ error: via ? `@${via.username} isn't connected any more — reconnect it in Settings → Integrations` : "Instagram isn't connected" });
        id = await sendInstagram(f, ig.accessToken, String(c.externalId), body);
        // Meta echoes our reply back through the webhook; mark it so it isn't stored a second time.
        await db.collection("seenMessages").insertOne({ _id: `instagram:${id}`, at: now() } as never).catch(() => {});
      } else return reply.code(409).send({ error: "Reply to emails and bookings from Gmail or Calendar" });
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
    const message = { id, direction: "out", body, at: now(), authorId: req.member._id };
    const saved = await conversationsCol.findOneAndUpdate({ _id: c._id }, { $push: { messages: message } as never, $set: { lastMessageAt: message.at, unread: false } }, { returnDocument: "after" });
    return conversationOut(saved!);
  });

  /**
   * For performance marketers, who don't see the pipeline or Inbox: who enquired through Lead Ads and how far that got,
   * and where every lead came from and how it ended. No amounts, phone numbers, emails or form answers.
   */
  app.get("/ad-leads", async (req, reply) => {
    if (!isMarketer(req)) return reply.code(403).send({ error: "Only performance marketers use this list" });
    const forms = await conversationsCol.find({ channel: "facebook" }).sort({ createdAt: -1 }).limit(2000).toArray();
    const deals = await db.collection<Doc>("deals").find({}, { projection: { channel: 1, business: 1, createdAt: 1, stage: 1 } }).toArray();
    const pipelines = await getPipelines();
    const outcomeOf = (d: Doc) => stageIn(pipelines, d.business as Business | undefined, String(d.stage)).kind;
    return {
      enquiries: forms.map((c) => {
        const deal = c.dealId ? deals.find((d) => d._id === c.dealId) : undefined;
        const messages = (c.messages as { direction: string; body: string }[] | undefined) ?? [];
        const from = messages.map((m) => /^Lead form \((.+)\)\n/.exec(m.body)?.[1]).findLast(Boolean); // "campaign X, ad Y" (see leadads.ts)
        return {
          id: c._id,
          name: /@|\d{5}/.test(String(c.name)) ? "Name not given" : c.name, // without a name, the form's email or phone stands in
          city: c.city ?? "",
          business: c.business,
          at: c.createdAt,
          ...(from && { from }),
          status: leadStatusOf(c as Parameters<typeof leadStatusOf>[0]),
          ...(deal && { outcome: outcomeOf(deal) }),
        };
      }),
      leads: deals.map((d) => ({ channel: d.channel, business: d.business, at: d.createdAt, outcome: outcomeOf(d) })),
    };
  });

  /* ---------- Lead routing (one ordered list of rules) ---------- */
  const routingCol = db.collection<{ _id: string } & z.infer<typeof RoutingSchema>>("routing");
  app.get("/routing", async (req) => ({ rules: isPm(req) || worksOnContent(req) ? [] : (await routingCol.findOne({ _id: "rules" }))?.rules ?? [] }));
  app.put("/routing", { preHandler: adminOnly }, async (req, reply) => {
    const { rules } = RoutingSchema.parse(req.body);
    const owners = new Set((await members.find({ status: { $ne: "removed" } }, { projection: { _id: 1 } }).toArray()).map((m) => m._id));
    const bad = rules.findIndex((r) => !owners.has(r.ownerId));
    if (bad >= 0) return reply.code(422).send({ error: `Rule ${bad + 1} assigns leads to someone who isn't on the team` });
    await routingCol.replaceOne({ _id: "rules" }, { rules }, { upsert: true });
    return { rules };
  });

  /* ---------- Team & access ---------- */
  app.get("/me", async (req) => out(req.member));
  app.get("/members", async (req) => {
    const list = (await members.find({ status: { $ne: "removed" }, ...(isEditor(req) && { _id: req.member._id }) }).sort({ name: 1 }).toArray()).map(out);
    // How people are paid is for admins and Finance.
    return access(req, "finance") === "edit" ? list : list.map((m) => ({ ...m, pay: undefined, freelancerId: undefined }));
  });
  /** The fields for how someone is paid; as a freelancer, linked to their entry in the list (or a new one). */
  const payUpdate = async (memberId: string | undefined, name: string, pay?: PayType, freelancerId?: string) => {
    if (!pay) return { set: {} };
    if (pay !== "freelancer") return { set: { pay }, unset: true };
    const people = db.collection<Doc>("freelancers");
    if (!freelancerId) {
      const doc: Doc = { _id: new ObjectId().toHexString(), name, createdAt: now() };
      await people.insertOne(doc);
      return { set: { pay, freelancerId: doc._id } };
    }
    if (!(await people.findOne({ _id: freelancerId, employee: { $ne: true } }))) return { error: "That freelancer isn't in the list any more" };
    const other = await members.findOne({ freelancerId, status: { $ne: "removed" }, ...(memberId && { _id: { $ne: memberId } }) });
    return other ? { error: `That freelancer entry is already linked to ${other.name}` } : { set: { pay, freelancerId } };
  };
  app.post("/members", { preHandler: adminOnly }, async (req, reply) => {
    const { email, name, role, pay, freelancerId } = AddMemberSchema.parse(req.body);
    const existing = await members.findOne({ email });
    if (existing && existing.status !== "removed") return reply.code(409).send({ error: `${email} already has access` });
    // Re-adding a removed person reuses their record (and id), so their old deals still point at them.
    const called = name || existing?.name || nameFromEmail(email);
    const paid = await payUpdate(existing?._id, called, pay, freelancerId);
    if (paid.error) return reply.code(409).send({ error: paid.error });
    const doc = await members.findOneAndUpdate(
      { email },
      { $set: { name: called, role, status: "invited", addedAt: new Date().toISOString(), ...paid.set }, ...(paid.unset && { $unset: { freelancerId: "" } }), $setOnInsert: { _id: new ObjectId().toHexString(), email, title: "—" } },
      { upsert: true, returnDocument: "after" },
    );
    return reply.code(201).send(out(doc!));
  });
  app.patch<{ Params: { id: string } }>("/members/:id", { preHandler: adminOnly }, async (req, reply) => {
    const { role, pay, freelancerId } = UpdateMemberSchema.parse(req.body);
    const m = await members.findOne({ _id: req.params.id, status: { $ne: "removed" } });
    if (!m) return reply.code(404).send({ error: "Not found" });
    if (role && role !== "admin" && (await isLastAdmin(m))) return reply.code(409).send({ error: "Add another admin first" });
    const paid = await payUpdate(m._id, m.name, pay, freelancerId);
    if (paid.error) return reply.code(409).send({ error: paid.error });
    return out((await members.findOneAndUpdate({ _id: m._id }, { $set: { ...(role && { role }), ...paid.set }, ...(paid.unset && { $unset: { freelancerId: "" } }) }, { returnDocument: "after" }))!);
  });
  app.delete<{ Params: { id: string } }>("/members/:id", { preHandler: adminOnly }, async (req, reply) => {
    const m = await members.findOne({ _id: req.params.id, status: { $ne: "removed" } });
    if (!m) return reply.code(404).send({ error: "Not found" });
    if (m._id === req.member._id) return reply.code(409).send({ error: "You can't remove yourself" });
    if (await isLastAdmin(m)) return reply.code(409).send({ error: "The last admin can't be removed" });
    await members.updateOne({ _id: m._id }, { $set: { status: "removed" } });
    return reply.code(204).send();
  });

  /**
   * List / get / create / patch / delete for a plain collection in one area. Who may change what follows the
   * role's access to that area; `owned` collections (deals, companies, contacts) let Sales change their own
   * records. `scope` narrows what someone sees (undefined = no limit); a role with no access sees nothing.
   * `write` replaces the change rule (tasks: people update the ones given to them).
   */
  function records(
    name: string,
    create: ZodType<Record<string, unknown>>,
    update: ZodType<Record<string, unknown>>,
    defaults: () => Record<string, unknown> | Promise<Record<string, unknown>> = () => ({}),
    {
      area,
      owned = false,
      scope,
      write,
      check,
      after,
      beforeDelete,
      afterDelete,
      deleteBy,
      view,
    }: {
      area: Area;
      owned?: boolean;
      scope?: (req: FastifyRequest) => Promise<Filter<Doc> | undefined>;
      write?: (req: FastifyRequest, next: Record<string, unknown>, existing?: Doc) => string | undefined;
      /** Validates (and may complete) a create or change against the record as it would end up; returns an error message. */
      check?: (next: Record<string, unknown>, existing: Doc | undefined, req: FastifyRequest) => Promise<string | undefined>;
      /** Runs after a create or change is saved (e.g. a confirmed deal makes its company a client). */
      after?: (saved: Doc, req: FastifyRequest, existing?: Doc) => Promise<void>;
      /** Says why a record can't be deleted yet (e.g. it has invoices); nothing returned = go ahead. */
      beforeDelete?: (existing: Doc) => Promise<string | undefined>;
      /** Runs after a record is deleted (e.g. its photo goes too). */
      afterDelete?: (deleted: Doc) => Promise<void>;
      /** Who may delete, if narrower than who may change (e.g. only admins delete tasks); says why not. */
      deleteBy?: (req: FastifyRequest) => string | undefined;
      /** What this reader may see of a record (e.g. an ID number masked). */
      view?: (doc: Doc, req: FastifyRequest) => Doc;
    },
  ) {
    const col = db.collection<Doc>(name);
    const show = (doc: Doc, req: FastifyRequest) => out(view ? view(doc, req) : doc);
    const visible = async (req: FastifyRequest): Promise<Filter<Doc>> => (await scope?.(req)) ?? (access(req, area) === "none" ? NOTHING : {});
    const writeError =
      write ??
      ((req: FastifyRequest, next: Record<string, unknown>, existing?: Doc) => {
        const a = access(req, area);
        if (a === "edit") return undefined;
        if (a !== "own" || !owned) return denied(req, area);
        if (existing && existing.ownerId !== req.member._id) return "You can only change records you own";
        if (next.ownerId !== undefined && next.ownerId !== req.member._id) return "Only admins can assign records to someone else";
        return undefined;
      });
    app.get(`/${name}`, async (req) => {
      const { limit, ...filter } = ListQuery.parse(req.query);
      return (await col.find({ ...filter, ...(await visible(req)) }).sort({ _id: -1 }).limit(limit).toArray()).map((d) => show(d, req));
    });
    app.get<{ Params: { id: string } }>(`/${name}/:id`, async (req, reply) => {
      const doc = await col.findOne({ $and: [{ _id: req.params.id }, await visible(req)] });
      return doc ? show(doc, req) : reply.code(404).send({ error: "Not found" });
    });
    app.post(`/${name}`, async (req, reply) => {
      const body = create.parse(req.body);
      const no = writeError(req, body);
      if (no) return reply.code(403).send({ error: no });
      const invalid = check && (await check(body, undefined, req));
      if (invalid) return reply.code(422).send({ error: invalid });
      const doc: Doc = { _id: new ObjectId().toHexString(), ...(await defaults()), ...body };
      await col.insertOne(doc);
      await after?.(doc, req);
      return reply.code(201).send(show(doc, req));
    });
    app.patch<{ Params: { id: string } }>(`/${name}/:id`, async (req, reply) => {
      const changes = update.parse(req.body);
      const existing = await col.findOne({ _id: req.params.id });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      const no = writeError(req, changes, existing);
      if (no) return reply.code(403).send({ error: no });
      const invalid = check && (await check(changes, existing, req));
      if (invalid) return reply.code(422).send({ error: invalid });
      // null clears an optional field (e.g. the next follow-up once it's done).
      const mod: UpdateFilter<Doc> = {};
      const set = Object.entries(changes).filter(([, v]) => v !== null);
      const unset = Object.entries(changes).filter(([, v]) => v === null);
      if (set.length) mod.$set = Object.fromEntries(set);
      if (unset.length) mod.$unset = Object.fromEntries(unset.map(([k]) => [k, true as const]));
      const saved = (await col.findOneAndUpdate({ _id: existing._id }, mod, { returnDocument: "after" }))!;
      await after?.(saved, req, existing);
      return show(saved, req);
    });
    app.delete<{ Params: { id: string } }>(`/${name}/:id`, async (req, reply) => {
      const existing = await col.findOne({ _id: req.params.id });
      if (!existing) return reply.code(404).send({ error: "Not found" });
      const no = writeError(req, {}, existing) ?? deleteBy?.(req);
      if (no) return reply.code(403).send({ error: no });
      const blocked = await beforeDelete?.(existing);
      if (blocked) return reply.code(409).send({ error: blocked });
      await col.deleteOne({ _id: existing._id });
      await afterDelete?.(existing);
      return reply.code(204).send();
    });
    return { visible };
  }

  const now = () => new Date().toISOString();
  // Crew see the clients (and their people) of the projects they're on — no leads, no money.
  records("companies", CreateCompanySchema, UpdateCompanySchema, () => ({ lastActivityAt: now() }), {
    area: "sales",
    owned: true,
    // Account managers (projects: edit) run marketing clients' workspaces; the sales record stays with Sales.
    write: (req, next, existing) => {
      const keys = Object.keys(next);
      if (existing && keys.length && keys.every((k) => (WORKSPACE_FIELDS as readonly string[]).includes(k)) && access(req, "projects") === "edit") return undefined;
      const a = access(req, "sales");
      if (a === "edit") return undefined;
      if (a !== "own") return denied(req, "sales");
      if (existing && existing.ownerId !== req.member._id) return "You can only change records you own";
      if (next.ownerId !== undefined && next.ownerId !== req.member._id) return "Only admins can assign records to someone else";
      return undefined;
    },
    // A replaced or removed photo is deleted, and a deleted client takes their photo with them.
    after: async (saved, _req, existing) => {
      if (existing?.photo && existing.photo !== saved.photo) await deletePhoto(db, existing.photo);
    },
    afterDelete: async (c) => deletePhoto(db, c.photo),
    // Roles without sales access see only the clients they work on (sales "view", e.g. project managers, see all).
    // Editors see the clients of their videos, by name only.
    scope: async (req) => {
      if (isEditor(req)) return { _id: { $in: (await db.collection<Doc>("content").distinct("companyId", { editorId: req.member._id })).map(String) } };
      if (access(req, "sales") !== "none") return undefined;
      const mine = await crewCompanies(req);
      return mine && { _id: { $in: mine } };
    },
    view: (c, req) => {
      if (isEditor(req)) return { _id: c._id, name: c.name, business: c.business, domain: "", industry: "", city: "", tags: [], ownerId: "", lastActivityAt: "" };
      // Performance marketers: the brand and its content workspace, not billing details, retainer or documents.
      return worksOnContent(req) ? ({ _id: c._id, ...Object.fromEntries(MARKETER_CLIENT_FIELDS.filter((k) => c[k] !== undefined).map((k) => [k, c[k]])) } as Doc) : c;
    },
  });
  /* ---------- Content calendar (marketing clients): one record per post, shared by the table, calendar and kanban ---------- */
  const content = records("content", CreateContentSchema, UpdateContentSchema, () => ({ createdAt: now() }), {
    area: "projects",
    check: async (next, existing, req) => {
      // Column by column, so two people filling in different columns of one post don't undo each other.
      if (existing && next.extra) next.extra = Object.fromEntries(Object.entries({ ...(existing.extra as object), ...next.extra }).filter(([, v]) => v));
      if (next.editorId && next.editorId !== existing?.editorId) {
        if (!(await members.findOne({ _id: next.editorId as string, role: "editor", status: { $ne: "removed" } }))) return "Choose someone with the Editor role";
        Object.assign(next, { assignedAt: istDay(now()), assignedBy: req.member._id });
        // Given to an editor for the first time: it joins Post production under the next PP number.
        if (!existing?.postNo) {
          const c = await db.collection<{ _id: string; seq: number }>("counters").findOneAndUpdate({ _id: "postproduction" }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" });
          next.postNo = `PP-${String(c!.seq).padStart(4, "0")}`;
        }
      } else if (next.editorId === null) Object.assign(next, { assignedAt: null, assignedBy: null });
      // When it was uploaded, for each person's finished work.
      if (next.status && next.status !== existing?.status) {
        if (next.status === "published") next.publishedAt = now();
        else if (existing?.publishedAt) next.publishedAt = null;
      }
      if (isEditor(req)) return undefined; // `write` already kept it to their own videos
      if (!existing && !(await db.collection<Doc>("companies").countDocuments({ _id: next.companyId as string }, { limit: 1 }))) return "That client doesn't exist";
      const mine = await crewCompanies(req);
      if (mine && !mine.includes(String(existing?.companyId ?? next.companyId))) return "That's a client you don't work on";
      return undefined;
    },
    after: async (c, req, existing) => {
      const say = (to: unknown[], kind: "task" | "approval", text: string) => notify(db, to as (string | undefined)[], { kind, text: `${req.member.name} ${text}: ${c.title}`, link: "/post" }, req.member._id);
      if (c.editorId && c.editorId !== existing?.editorId) await say([c.editorId], "task", "gave you a video to edit");
      if (!existing || !c.postNo || c.status === existing.status) return;
      if (c.status === "approval") await say([c.assignedBy, (await db.collection<Doc>("companies").findOne({ _id: String(c.companyId) }))?.ownerId], "approval", "sent a video for approval");
      if (c.status === "correction") await say([c.editorId], "approval", "asked for a correction");
      if (c.status === "ready") await say([c.editorId], "approval", "approved your video");
    },
    afterDelete: async (c) => {
      await deleteStaffFiles(db, { staffId: `content:${c._id}` });
      await db.collection<Doc>("scripts").deleteOne({ _id: c._id });
    },
    // Marketers and crew see and update the content of the clients they work on; they can't delete it.
    // Editors see only the videos given to them, and change only where each one stands and its output link.
    scope: async (req) => {
      if (isEditor(req)) return { editorId: req.member._id };
      const mine = await crewCompanies(req);
      return mine && { companyId: { $in: mine } };
    },
    write: (req, next, existing) => {
      const a = access(req, "projects");
      if (a === "edit") return undefined;
      const keys = Object.keys(next);
      if (isEditor(req)) return existing?.editorId === req.member._id && keys.length && keys.every((k) => k === "status" || k === "driveUrl") ? undefined : "Editors change only the status and output of their own videos";
      if (a !== "own") return denied(req, "projects");
      if (keys.includes("editorId") || keys.includes("postNo")) return "Only admins and project managers choose the editor";
      return existing && !Object.keys(next).length ? "Only project managers and owners can delete content" : undefined;
    },
  });
  records("contacts", CreateContactSchema, UpdateContactSchema, () => ({ lastActivityAt: now() }), {
    area: "sales",
    owned: true,
    scope: async (req) => {
      if (access(req, "sales") !== "none" || worksOnContent(req)) return undefined; // marketers: none at all, by their access
      const mine = await crewCompanies(req);
      return mine && { companyId: { $in: mine } };
    },
  });
  /* ---------- Client photos ---------- */
  /** Upload (or replace) a client's card photo: anyone who may change the client. The browser sends a small WebP. */
  app.post<{ Params: { id: string } }>("/companies/:id/photo", { bodyLimit: 1_000_000 }, async (req, reply) => {
    const { dataUrl } = z.object({ dataUrl: z.string().max(600_000) }).parse(req.body);
    const companies = db.collection<Doc>("companies");
    const c = await companies.findOne({ _id: req.params.id });
    if (!c) return reply.code(404).send({ error: "Not found" });
    const a = access(req, "sales");
    if (!(a === "edit" || (a === "own" && c.ownerId === req.member._id) || access(req, "projects") === "edit")) return reply.code(403).send({ error: denied(req, "sales") });
    const bytes = fromDataUrl(dataUrl);
    if (!bytes) return reply.code(400).send({ error: "Use a JPEG, PNG or WebP photo" });
    let photo: string;
    try {
      photo = await savePhoto(db, bytes);
    } catch (e) {
      return reply.code(400).send({ error: (e as Error).message });
    }
    await deletePhoto(db, c.photo);
    return out((await companies.findOneAndUpdate({ _id: c._id }, { $set: { photo } }, { returnDocument: "after" }))!);
  });
  app.get<{ Params: { file: string } }>("/public/photos/:file", async (req, reply) => {
    const p = /^[\w-]{20,80}$/.test(req.params.file) ? await db.collection<Photo>("photos").findOne({ _id: req.params.file }) : null;
    if (!p) return reply.code(404).send({ error: "Not found" });
    // A new upload gets a new address, so this one never changes: cache it for good (browser and CDN).
    return reply.type(p.type).header("cache-control", "public, max-age=31536000, immutable").header("x-content-type-options", "nosniff").send(Buffer.from(p.data.buffer));
  });

  /* ---------- Pipelines: each business's stages ---------- */
  const pipelinesCol = db.collection<{ _id: string } & Pipelines>("pipelines");
  const getPipelines = async (): Promise<Pipelines> => {
    const doc = await pipelinesCol.findOne({ _id: "pipelines" });
    return doc ? { photography: doc.photography, marketing: doc.marketing } : DEFAULT_PIPELINES;
  };
  app.get("/pipelines", getPipelines);
  app.put("/pipelines", { preHandler: adminOnly }, async (req, reply) => {
    const next = PipelinesSchema.parse(req.body);
    // A stage can't disappear while deals sit in it: they'd have nowhere to show.
    for (const business of ["photography", "marketing"] as const) {
      const ids = new Set(next[business].map((s) => s.id));
      const stranded = await db.collection<Doc>("deals").find({ ...(business === "photography" ? { $or: [{ business }, { business: { $exists: false } }] } : { business }), stage: { $nin: [...ids] } }, { projection: { stage: 1 } }).toArray();
      if (stranded.length) {
        const old = (await getPipelines())[business].find((s) => s.id === stranded[0]!.stage)?.label ?? String(stranded[0]!.stage);
        return reply.code(409).send({ error: `${stranded.length} ${business} deal${stranded.length === 1 ? " is" : "s are"} still in "${old}" — move ${stranded.length === 1 ? "it" : "them"} before removing that stage` });
      }
    }
    await pipelinesCol.replaceOne({ _id: "pipelines" }, next, { upsert: true });
    return next;
  });

  records("deals", CreateDealSchema, UpdateDealSchema, () => ({ createdAt: now(), position: 0 }), {
    area: "sales",
    owned: true,
    scope: async (req) => ((await ownDealIds(req)) ? { ownerId: req.member._id } : undefined),
    // The stage must exist in the deal's business pipeline; reaching the won stage records when.
    check: async (next, existing) => {
      // Automation: a new lead always has a next follow-up (tomorrow 11 am IST unless one was chosen), so none is forgotten.
      if (!existing && next.nextFollowUpAt === undefined && next.stage !== "won" && next.stage !== "lost") next.nextFollowUpAt = `${addDays(istDay(new Date()), 1)}T11:00:00+05:30`;
      if (next.stage === undefined && next.business === undefined) return undefined;
      const business = (next.business ?? existing?.business ?? "photography") as Business;
      const stageId = (next.stage ?? existing?.stage) as string;
      const stage = (await getPipelines())[business].find((s) => s.id === stageId);
      if (!stage) return `"${stageId}" isn't a stage in the ${business} pipeline`;
      if (stage.kind === "won" && !next.wonAt && !existing?.wonAt) next.wonAt = now();
      if (stage.kind === "lost" && !existing?.lostAt) next.lostAt = now(); // for "lost this month"
      return undefined;
    },
    // A lead that's confirmed makes its company (or couple) a client — no need to create the client again.
    after: async (deal, req, existing) => {
      await onConfirmed(deal);
      if (deal.ownerId !== existing?.ownerId) await notify(db, [String(deal.ownerId)], { kind: "assigned", text: `${req.member.name} gave you the lead “${deal.title}”`, link: `/deals/${deal._id}` }, req.member._id);
      if (deal.stage === "won" && existing?.stage !== "won") {
        const admins = await members.find({ role: "admin", status: { $ne: "removed" } }, { projection: { _id: 1 } }).toArray();
        await notify(db, [String(deal.ownerId), ...admins.map((m) => m._id)], { kind: "won", text: `${deal.title} was confirmed`, link: `/deals/${deal._id}` }, req.member._id);
      }
    },
    // A service can be removed while details are still being collected; billed or running work must be undone first.
    beforeDelete: async (deal) => {
      const invoices = await db.collection("invoices").countDocuments({ dealId: deal._id, cancelled: { $ne: true } });
      if (invoices) return `It has ${invoices} ${invoices === 1 ? "invoice" : "invoices"} — cancel ${invoices === 1 ? "it" : "them"} first`;
      if (await db.collection("projects").countDocuments({ dealId: deal._id })) return "It has a project — delete the project first";
      return undefined;
    },
    // Its tasks and history go with it; quotations and conversations stay with the client.
    afterDelete: async (deal) => {
      await db.collection("tasks").deleteMany({ dealId: deal._id });
      await db.collection("activities").deleteMany({ dealId: deal._id });
      for (const c of ["quotes", "conversations", "invoices"]) await db.collection(c).updateMany({ dealId: deal._id }, { $unset: { dealId: "" } });
    },
  });
  /** A confirmed deal makes its company a client (once) and starts its project. */
  async function onConfirmed(deal: Doc) {
    if (deal.stage !== "won" || !deal.companyId) return;
    await db.collection<Doc>("companies").updateOne({ _id: String(deal.companyId), clientSince: { $exists: false } }, { $set: { clientSince: String(deal.wonAt ?? now()) } });
    await startProject(deal);
  }

  /* ---------- Projects: started from a template when a lead is confirmed ---------- */
  const templatesCol = db.collection<{ _id: string } & Templates>("templates");
  const getTemplates = async (): Promise<Templates> => {
    const doc = await templatesCol.findOne({ _id: "templates" });
    return doc ? { photography: doc.photography, marketing: doc.marketing } : DEFAULT_TEMPLATES;
  };
  app.get("/project-templates", getTemplates);
  app.put("/project-templates", { preHandler: mayChange("projects", false) }, async (req) => {
    const next = TemplatesSchema.parse(req.body);
    await templatesCol.replaceOne({ _id: "templates" }, next, { upsert: true });
    return next;
  });

  /** One project per confirmed deal (a unique index makes a second confirmation a no-op), with its checklist. */
  async function startProject(deal: Doc) {
    // Checklist items meant for a role (an editor, a performance marketer) go to the least busy person in it.
    const team = (await members.find({ status: { $ne: "removed" } }).toArray()).map((m) => ({ id: m._id, role: m.role, status: m.status }));
    const open = await db.collection<Doc>("tasks").find({ done: false }, { projection: { assigneeId: 1 } }).toArray();
    const { project, tasks } = projectFromDeal(deal, await getTemplates(), now(), (role) => leastBusy(team, open.map((t) => ({ assigneeId: String(t.assigneeId) })), role));
    const projectId = new ObjectId().toHexString();
    try {
      await db.collection<Doc>("projects").insertOne({ _id: projectId, ...project });
    } catch (e) {
      if (e instanceof MongoServerError && e.code === 11000) return; // this deal already has its project
      throw e;
    }
    await db.collection<Doc>("tasks").insertMany(tasks.map((t) => ({ _id: new ObjectId().toHexString(), ...t, projectId })));
    try {
      await ensureProjectDriveFolder(projectId, String(project.managerId ?? ""));
    } catch (e) {
      // A missing/revoked Google account must not stop a confirmed deal becoming a project.
      await db.collection<Doc>("projects").updateOne({ _id: projectId }, { $set: { driveFolderError: (e as Error).message.slice(0, 200) } });
    }
  }

  /** Creates the project's one Drive folder, preferring the project manager's connected Google account. */
  async function ensureProjectDriveFolder(projectId: string, preferredMemberId?: string) {
    const projects = db.collection<Doc>("projects");
    const project = await projects.findOne({ _id: projectId });
    if (!project) throw Object.assign(new Error("Project not found"), { statusCode: 404 });
    const existing = ((project.links as { label: string; url: string }[] | undefined) ?? []).find((l) => l.label === "Google Drive folder");
    if (existing) return project;
    const keys = (await getKeys()) as { googleClientId?: string; googleClientSecret?: string };
    if (!keys.googleClientId || !keys.googleClientSecret) throw new Error("Finish Google setup in Settings → Integrations first");
    const accounts = db.collection<GoogleAccount>("googleAccounts");
    const account = (preferredMemberId ? await accounts.findOne({ connectedBy: preferredMemberId }) : null) ?? await accounts.findOne({});
    if (!account) throw new Error("Connect a Google account in Settings → Integrations first");
    const token = await googleAccessToken(db, f, { googleClientId: keys.googleClientId, googleClientSecret: keys.googleClientSecret }, account);
    const folder = await createDriveFolder(f, token, String(project.name));
    // Share it with the studio's Workspace domain so the whole team can open it (personal Gmail: left private).
    const domain = (await getWorkspace()).googleDomain || account.email.split("@")[1];
    let shareError: string | undefined;
    if (domain && !/^(gmail|googlemail)\.com$/i.test(domain))
      await shareWithDomain(f, token, folder.id, domain).catch((e: Error) => void (shareError = `Folder made, but not shared with ${domain}: ${e.message}`.slice(0, 200)));
    return (await projects.findOneAndUpdate(
      { _id: projectId },
      { $push: { links: { label: "Google Drive folder", url: folder.url } } as never, $set: { driveFolderId: folder.id, ...(shareError && { driveFolderError: shareError }) }, ...(!shareError && { $unset: { driveFolderError: "" } }) },
      { returnDocument: "after" },
    ))!;
  }
  records("projects", CreateProjectSchema, UpdateProjectSchema, () => ({ createdAt: now() }), {
    area: "projects",
    // Tell people when they're put on a project (in the crew or as its manager).
    after: async (p, req, existing) => {
      const was = new Set([existing?.managerId, ...((existing?.crew as { memberId: string }[] | undefined) ?? []).map((c) => c.memberId)]);
      const now_ = [p.managerId as string | undefined, ...((p.crew as { memberId?: string }[] | undefined) ?? []).map((c) => c.memberId)];
      await notify(db, now_.filter((m): m is string => !!m && !was.has(m)), { kind: "project", text: `${req.member.name} put you on the project “${p.name}”`, link: `/projects/${p._id}` }, req.member._id);
    },
    scope: async (req) => {
      const mine = await crewProjects(req);
      return mine && { _id: { $in: mine.map((p) => p._id) } };
    },
    // Performance marketers don't see the retainer or what freelancers are paid.
    view: ({ retainerPaise, ...p }, req) =>
      worksOnContent(req) ? { ...p, crew: ((p.crew as Record<string, unknown>[] | undefined) ?? []).map(({ feePaise: _, ...c }) => c) } : { ...p, ...(retainerPaise !== undefined && { retainerPaise }) },
    // A deleted project takes its checklist and the client's portal link with it; the deal and invoices stay.
    afterDelete: async (p) => {
      await db.collection("tasks").deleteMany({ projectId: p._id });
      // Its costs stay with the client, no longer under a service that's gone.
      await db.collection("expenses").updateMany({ projectId: p._id }, { $unset: { projectId: "" } });
      await db.collection("portalLinks").deleteMany({ projectId: p._id });
    },
  });
  /** Starts the project of a service confirmed before the CRM made projects; its checklist counts from today. */
  app.post<{ Params: { id: string } }>("/deals/:id/project", { preHandler: mayChange("projects", false) }, async (req, reply) => {
    const deal = await db.collection<Doc>("deals").findOne({ _id: req.params.id });
    if (!deal) return reply.code(404).send({ error: "Not found" });
    if (deal.stage !== "won" || !deal.companyId) return reply.code(409).send({ error: "Confirm the booking first" });
    if (await db.collection("projects").countDocuments({ dealId: deal._id })) return reply.code(409).send({ error: "It already has a project" });
    await startProject({ ...deal, wonAt: now() });
    return reply.code(201).send(out((await db.collection<Doc>("projects").findOne({ dealId: deal._id }))!));
  });
  app.post<{ Params: { id: string } }>("/projects/:id/drive-folder", { preHandler: mayChange("projects", false) }, async (req, reply) => {
    try {
      return out(await ensureProjectDriveFolder(req.params.id, req.member._id));
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode ?? 409;
      return reply.code(status).send({ error: (e as Error).message });
    }
  });

  /** An update for the client, shown newest first in their portal (and kept on the project). */
  app.post<{ Params: { id: string } }>("/projects/:id/updates", { preHandler: mayChange("projects", false) }, async (req, reply) => {
    const { body } = ClientUpdateSchema.parse(req.body);
    const update = { id: new ObjectId().toHexString(), body, at: now(), by: req.member.name };
    const saved = await db.collection<Doc>("projects").findOneAndUpdate({ _id: req.params.id }, { $push: { clientUpdates: { $each: [update], $position: 0, $slice: 50 } } } as never, { returnDocument: "after" });
    return saved ? reply.code(201).send(out(saved)) : reply.code(404).send({ error: "Not found" });
  });

  /**
   * Retainers repeat: start a month on a marketing project — the marketing checklist and deliverables again, dated
   * from that month's 1st and labelled with the month. Each month only once.
   */
  app.post<{ Params: { id: string } }>("/projects/:id/next-month", { preHandler: mayChange("projects", false) }, async (req, reply) => {
    const { month } = z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.body ?? {});
    const projects = db.collection<Doc>("projects");
    const p = await projects.findOne({ _id: req.params.id });
    if (!p) return reply.code(404).send({ error: "Not found" });
    if (p.business !== "marketing") return reply.code(409).send({ error: "Monthly cycles are for marketing retainers" });
    const cycles = (p.cycles as string[] | undefined) ?? [];
    const next = month ?? (() => {
      const last = cycles.at(-1) ?? istDay(new Date()).slice(0, 7);
      const [y, m] = last.split("-").map(Number) as [number, number];
      return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
    })();
    if (cycles.includes(next)) return reply.code(409).send({ error: "That month has already been started" });
    const label = new Date(`${next}-15T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric" });
    const { tasks: planned, deliverables } = planProject((await getTemplates()).marketing, { confirmedAt: `${next}-01T06:00:00Z` });
    const managerId = String(p.managerId ?? req.member._id);
    const team = (await members.find({ status: { $ne: "removed" } }).toArray()).map((m) => ({ id: m._id, role: m.role, status: m.status }));
    const open = (await db.collection<Doc>("tasks").find({ done: false }, { projection: { assigneeId: 1 } }).toArray()).map((t) => ({ assigneeId: String(t.assigneeId) }));
    if (planned.length)
      await db.collection<Doc>("tasks").insertMany(
        planned.map(({ role, ...t }) => ({ _id: new ObjectId().toHexString(), ...t, title: `${t.title} — ${label}`, status: "todo", done: false, remind: false, links: [], comments: [], business: "marketing", projectId: p._id, dealId: p.dealId, companyId: p.companyId, assigneeId: (role && leastBusy(team, open, role)) || managerId })),
      );
    const saved = await projects.findOneAndUpdate(
      { _id: p._id },
      { $push: { deliverables: { $each: deliverables.map((d) => ({ ...d, id: `${next}-${d.id}`, name: `${d.name} — ${label}` })) }, cycles: next } as never },
      { returnDocument: "after" },
    );
    return reply.code(201).send({ project: out(saved!), tasksCreated: planned.length, month: next });
  });

  const tasks = records("tasks", CreateTaskSchema, UpdateTaskSchema, () => ({ done: false, comments: [] }), {
    area: "projects",
    deleteBy: (req) => (roleOf(req.member.role) === "admin" ? undefined : "Only admins can delete tasks"),
    scope: async (req) => {
      const me = req.member._id;
      const mine = await crewProjects(req);
      if (mine) return { $or: [{ assigneeId: me }, { projectId: { $in: mine.map((p) => p._id) } }] };
      const own = await ownDealIds(req);
      return own && { $or: [{ assigneeId: me }, { dealId: { $in: own } }] };
    },
    after: async (t, req, existing) => {
      // Completing a task goes on the client's timeline too, so the history shows who did what, when.
      if (t.done && !existing?.done && (t.dealId || t.projectId || t.companyId)) {
        const project = t.projectId ? await db.collection<Doc>("projects").findOne({ _id: String(t.projectId) }) : null;
        const dealId = (t.dealId ?? project?.dealId) as string | undefined;
        const companyId = (t.companyId ?? project?.companyId) as string | undefined;
        await db.collection<Doc>("activities").insertOne({
          _id: new ObjectId().toHexString(),
          type: "task",
          ...(dealId && { dealId }),
          ...(companyId && { companyId }),
          actorId: req.member._id,
          text: `completed “${t.title}”`,
          at: String(t.doneAt ?? now()),
        });
      }
      if (t.assigneeId !== existing?.assigneeId)
        await notify(db, [String(t.assigneeId)], { kind: "task", text: `${req.member.name} gave you a task: ${t.title}`, link: t.projectId ? `/projects/${t.projectId}` : "/tasks" }, req.member._id);
      // Handed in for review: the project's manager (or the client's owner) is asked to look.
      if (existing && t.status === "review" && existing.status !== "review") {
        const project = t.projectId ? await db.collection<Doc>("projects").findOne({ _id: String(t.projectId) }) : null;
        const company = !project && t.companyId ? await db.collection<Doc>("companies").findOne({ _id: String(t.companyId) }) : null;
        const reviewer = (project?.managerId ?? company?.ownerId) as string | undefined;
        if (reviewer) await notify(db, [reviewer], { kind: "approval", text: `${req.member.name} sent “${t.title}” for review`, link: t.projectId ? `/projects/${t.projectId}` : "/tasks" }, req.member._id);
      }
    },
    // Admins and project managers run every task; everyone else updates the ones given to them.
    write: (req, next, existing) => {
      if (access(req, "projects") === "edit") return undefined;
      if (existing && existing.assigneeId !== req.member._id) return "You can only update tasks given to you";
      if (next.assigneeId !== undefined && next.assigneeId !== req.member._id) return "Only admins and project managers can give tasks to someone else";
      return undefined;
    },
    // Ticking a task done and moving it to "Done" are the same thing. Who finished it and when is recorded here,
    // by the server (not the device's clock); reopening clears both.
    check: async (next, existing, req) => {
      // Having a task on a project or client opens it, so people who see only their own work can't point one elsewhere.
      const mine = next.projectId || next.companyId || next.dealId ? await crewProjects(req) : undefined;
      if (mine) {
        const foreign =
          (next.projectId && !mine.some((p) => p._id === next.projectId)) ||
          (next.companyId && !(await crewCompanies(req))!.includes(String(next.companyId))) ||
          (next.dealId && next.dealId !== existing?.dealId && access(req, "sales") === "none" && !mine.some((p) => p.dealId === next.dealId));
        if (foreign) return "You can only add tasks for the projects and clients you work on";
      }
      if (next.assigneeId && next.assigneeId !== existing?.assigneeId && (await members.countDocuments({ _id: String(next.assigneeId), role: "editor" }, { limit: 1 })))
        return "Editors don't see tasks. Give them the video on Post production instead";
      // Adding a link to work in progress hands it in for review (unless the change says otherwise).
      const added = Array.isArray(next.links) && next.links.length > ((existing?.links as unknown[] | undefined)?.length ?? 0);
      if (added && existing && !existing.done && next.status === undefined && next.done === undefined && existing.status !== "review") next.status = "review";
      if (next.status !== undefined) next.done = next.status === "done";
      else if (next.done !== undefined) next.status = next.done ? "done" : "todo";
      if (next.done === true && !existing?.done) Object.assign(next, { doneAt: now(), doneBy: req.member._id });
      else if (next.done === false && existing?.done) Object.assign(next, { doneAt: null, doneBy: null });
      else if (next.done === undefined) { delete next.doneAt; delete next.doneBy; } // not settable on their own
      return undefined;
    },
  });
  app.post<{ Params: { id: string } }>("/tasks/:id/comments", async (req, reply) => {
    const { body } = TaskCommentSchema.parse(req.body);
    const comment = { id: new ObjectId().toHexString(), authorId: req.member._id, body, at: now() };
    const saved = await db.collection<Doc>("tasks").findOneAndUpdate({ $and: [{ _id: req.params.id }, await tasks.visible(req)] }, { $push: { comments: comment } } as never, { returnDocument: "after" });
    if (!saved) return reply.code(404).send({ error: "Not found" });
    await notify(db, [String(saved.assigneeId)], { kind: "comment", text: `${req.member.name} commented on “${saved.title}”: ${body.slice(0, 120)}`, link: saved.projectId ? `/projects/${saved.projectId}` : "/tasks" }, req.member._id);
    return reply.code(201).send(out(saved));
  });

  /* ---------- Calendar feed: a private address per person for Google/Apple Calendar ---------- */
  const feeds = db.collection<{ _id: string; memberId: string; createdAt: string }>("calendarFeeds");
  const feedUrl = (site: string, token: string) => `${site}/api/public/calendar/${token}.ics`;
  app.post("/calendar/feed", async (req) => {
    const { origin: site, reset } = z.object({ origin, reset: z.boolean().optional() }).parse(req.body);
    if (reset) await feeds.deleteMany({ memberId: req.member._id });
    let feed = await feeds.findOne({ memberId: req.member._id });
    if (!feed) await feeds.insertOne((feed = { _id: newVerifyToken() + newVerifyToken(), memberId: req.member._id, createdAt: now() }));
    return { url: feedUrl(site, feed._id) };
  });
  app.get<{ Params: { file: string } }>("/public/calendar/:file", async (req, reply) => {
    const feed = await feeds.findOne({ _id: req.params.file.replace(/\.ics$/, "") });
    const member = feed && (feed.memberId === "support" ? { ...SUPPORT_MEMBER } : await members.findOne({ _id: feed.memberId, status: { $ne: "removed" } }));
    if (!member) return reply.code(404).type("text/plain").send("This calendar address is no longer valid.");
    const site = `https://${req.headers["x-forwarded-host"] ?? req.headers.host}`;
    return reply.type("text/calendar; charset=utf-8").header("cache-control", "private, max-age=900").send(toIcs(`Oyster CRM — ${member.name}`, await feedFor(db, member as Doc, site)));
  });

  /* ---------- Client portal: one private link per project, no client account ---------- */
  const portalLinks = db.collection<PortalLink>("portalLinks");
  const portalUrl = (site: string, token: string) => `${site}/portal/${token}`;
  const visibleProject = async (req: FastifyRequest, id: string) => {
    const mine = access(req, "projects") === "own" ? await crewProjects(req) : undefined;
    if (access(req, "projects") === "none" || (mine && !mine.some((p) => p._id === id))) return null;
    return db.collection<Doc>("projects").findOne({ _id: id });
  };
  app.get<{ Params: { id: string } }>("/projects/:id/portal", async (req, reply) => {
    if (!(await visibleProject(req, req.params.id))) return reply.code(404).send({ error: "Not found" });
    if (access(req, "projects") === "own") return {}; // the client's page shows invoices and payments
    const link = await portalLinks.findOne({ projectId: req.params.id });
    return link ? { token: link._id, createdAt: link.createdAt, lastViewedAt: link.lastViewedAt } : {};
  });
  // Admins and project managers share, replace or turn off the link.
  app.post<{ Params: { id: string } }>("/projects/:id/portal", { preHandler: mayChange("projects", false) }, async (req, reply) => {
    const { origin: site, reset } = z.object({ origin, reset: z.boolean().optional() }).parse(req.body);
    if (!(await db.collection<Doc>("projects").countDocuments({ _id: req.params.id }, { limit: 1 }))) return reply.code(404).send({ error: "Not found" });
    if (reset) await portalLinks.deleteMany({ projectId: req.params.id });
    let link = await portalLinks.findOne({ projectId: req.params.id });
    if (!link) await portalLinks.insertOne((link = { _id: newVerifyToken() + newVerifyToken(), projectId: req.params.id, createdAt: now(), createdBy: req.member._id }));
    return { token: link._id, url: portalUrl(site, link._id), createdAt: link.createdAt, lastViewedAt: link.lastViewedAt };
  });
  app.delete<{ Params: { id: string } }>("/projects/:id/portal", { preHandler: mayChange("projects", false) }, async (req, reply) => {
    await portalLinks.deleteMany({ projectId: req.params.id });
    return reply.code(204).send();
  });

  const portalToken = z.string().regex(/^[\w-]{40,80}$/);
  app.get<{ Params: { token: string } }>("/public/portal/:token", async (req, reply) => {
    const token = portalToken.safeParse(req.params.token);
    const link = token.success ? await portalLinks.findOne({ _id: token.data }) : null;
    const view = link && (await portalView(db, link.projectId, await getWorkspace()));
    if (!link || !view) return reply.code(404).send({ error: "This link is no longer active. Ask the studio for a new one." });
    // Remember when the client last looked (at most every 10 minutes).
    if (!link.lastViewedAt || Date.now() - +new Date(link.lastViewedAt) > 600_000) await portalLinks.updateOne({ _id: link._id }, { $set: { lastViewedAt: now() } });
    return reply.header("cache-control", "private, no-store").send(view);
  });
  app.post<{ Params: { token: string; taskId: string } }>("/public/portal/:token/approvals/:taskId", async (req, reply) => {
    const token = portalToken.safeParse(req.params.token);
    const link = token.success ? await portalLinks.findOne({ _id: token.data }) : null;
    if (!link) return reply.code(404).send({ error: "This link is no longer active. Ask the studio for a new one." });
    const { decision, note, name } = z
      .object({ decision: z.enum(["approved", "changes"]), note: z.string().trim().max(1000).optional(), name: z.string().trim().max(80).optional() })
      .refine((x) => x.decision === "approved" || !!x.note, { message: "Say what you'd like changed", path: ["note"] })
      .parse(req.body);
    const tasksCol = db.collection<Doc>("tasks");
    const task = await tasksCol.findOne({ _id: req.params.taskId, projectId: link.projectId });
    if (!task || !task.approval || task.approval === "none") return reply.code(404).send({ error: "Not found" });
    if (task.approval === "approved") return reply.code(409).send({ error: "This is already approved" });
    const project = await db.collection<Doc>("projects").findOne({ _id: link.projectId });
    const client = (await db.collection<Doc>("companies").findOne({ _id: String(project?.companyId) }))?.name as string | undefined;
    const by = name || client || "Client";
    const comment = { id: new ObjectId().toHexString(), authorId: "client", authorName: by, body: decision === "approved" ? `Approved${note ? `: ${note}` : ""}` : `Changes requested: ${note}`, at: now() };
    await tasksCol.updateOne({ _id: task._id }, { $set: { approval: decision }, $push: { comments: comment } as never });
    await notify(db, [task.assigneeId as string | undefined, project?.managerId as string | undefined], {
      kind: "approval",
      text: decision === "approved" ? `${by} approved “${task.title}”` : `${by} asked for changes on “${task.title}”: ${note!.slice(0, 120)}`,
      link: `/projects/${link.projectId}`,
    });
    return { ok: true, approval: decision };
  });

  /* ---------- Notifications (mine) ---------- */
  const notifications = db.collection<Notification>("notifications");
  const notificationPreferences = db.collection<NotificationPreferencesDoc>("notificationPreferences");
  app.get("/notifications", async (req) => (await notifications.find({ memberId: req.member._id, ...(isEditor(req) && { link: "/post" }) }).sort({ at: -1 }).limit(50).toArray()).map(out));
  app.post("/notifications/read", async (req) => {
    const { ids } = z.object({ ids: z.array(z.string()).max(200).optional() }).parse(req.body ?? {});
    await notifications.updateMany({ memberId: req.member._id, read: false, ...(ids && { _id: { $in: ids } }) }, { $set: { read: true } });
    return { ok: true };
  });
  app.get("/notification-preferences", async (req): Promise<NotificationPreferences> => {
    const saved = await notificationPreferences.findOne({ _id: req.member._id });
    return saved ? { app: { ...DEFAULT_NOTIFICATION_PREFERENCES.app, ...saved.app } } : DEFAULT_NOTIFICATION_PREFERENCES;
  });
  app.put("/notification-preferences", async (req) => {
    const next = NotificationPreferencesSchema.parse(req.body);
    await notificationPreferences.updateOne({ _id: req.member._id }, { $set: next }, { upsert: true });
    return next;
  });

  /* ---------- Sticky notes (mine): every query is limited to the signed-in person, admins included ---------- */
  // shortcut: no index on memberId, add one when there are thousands of notes (each index is slow to build on Firestore).
  const notes = db.collection<Doc>("notes");
  app.get("/notes", async (req) => (await notes.find({ memberId: req.member._id }).sort({ createdAt: -1 }).limit(200).toArray()).map(out));
  app.post("/notes", async (req, reply) => {
    const note = { _id: new ObjectId().toHexString(), ...NoteSchema.parse(req.body), memberId: req.member._id, createdAt: now() };
    await notes.insertOne(note);
    return reply.code(201).send(out(note));
  });
  app.patch<{ Params: { id: string } }>("/notes/:id", async (req, reply) => {
    const saved = await notes.findOneAndUpdate({ _id: req.params.id, memberId: req.member._id }, { $set: { ...UpdateNoteSchema.parse(req.body), updatedAt: now() } }, { returnDocument: "after" });
    return saved ? out(saved) : reply.code(404).send({ error: "Not found" });
  });
  app.delete<{ Params: { id: string } }>("/notes/:id", async (req, reply) => {
    const { deletedCount } = await notes.deleteOne({ _id: req.params.id, memberId: req.member._id });
    return deletedCount ? reply.code(204).send() : reply.code(404).send({ error: "Not found" });
  });

  /* ---------- Finance: packages, payment plans, quotations, schedules, expenses ---------- */
  const settingsCol = db.collection<{ _id: string } & FinanceSettings>("financeSettings");
  const getFinance = async (): Promise<FinanceSettings> => {
    const doc = await settingsCol.findOne({ _id: "finance" });
    return doc ? { packages: doc.packages, plans: doc.plans, terms: doc.terms } : DEFAULT_FINANCE;
  };
  app.get("/finance-settings", async (req) => ({ ...(await getFinance()), ...(worksOnContent(req) && { packages: [] }) }));
  app.put("/finance-settings", { preHandler: mayChange("finance", false) }, async (req) => {
    const next = FinanceSettingsSchema.parse(req.body);
    await settingsCol.replaceOne({ _id: "finance" }, next, { upsert: true });
    return next;
  });

  // Quotations are Sales' documents: same rules as deals. Numbered TOS/Q/<FY>/<NNN>; gaps don't matter here.
  const quoteNumber = async () => nextNumber(db, "quote", "TOS/Q", financialYear(new Date()));
  records("quotes", CreateQuoteSchema, UpdateQuoteSchema, async () => ({ number: await quoteNumber(), createdAt: now() }), {
    area: "sales",
    owned: true,
    scope: async (req) => ((await ownDealIds(req)) ? { ownerId: req.member._id } : undefined),
    check: async (_next, existing) => (existing?.status === "accepted" ? "An accepted quotation can't change — make a new one" : undefined),
    // Once it has gone to the client it's a record of what was offered (and may be signed).
    beforeDelete: async (q) => (q.status === "draft" ? undefined : "Only a draft quotation can be deleted"),
    after: async (q, req, existing) => {
      if (q.status === "sent" && existing?.status !== "sent") await followUpAfterQuote(q);
      await applyAcceptedQuote(q, req.member._id);
    },
  });

  /** Automation: once a proposal goes out, the lead gets a follow-up 3 days later (unless an earlier one is set). */
  async function followUpAfterQuote(q: Doc) {
    if (!q.dealId) return;
    const when = `${addDays(istDay(new Date()), 3)}T11:00:00+05:30`;
    await db.collection<Doc>("deals").updateOne(
      { _id: String(q.dealId), stage: { $nin: ["won", "lost"] }, $or: [{ nextFollowUpAt: { $exists: false } }, { nextFollowUpAt: null }, { nextFollowUpAt: { $gt: when } }] },
      { $set: { nextFollowUpAt: when } },
    );
  }

  /**
   * Accepting confirms the booking: the deal takes the quoted value and payment schedule, and becomes won (client,
   * project). Runs once per quotation, whether a teammate marked it accepted or the client signed it online.
   */
  async function applyAcceptedQuote(q: Doc, actorId?: string) {
    if (q.status !== "accepted" || q.appliedAt || !q.dealId) return;
    const deals = db.collection<Doc>("deals");
    const deal = await deals.findOne({ _id: String(q.dealId) });
    if (!deal) return;
    const subtotal = totalsOf({ supply: q.supply as "intra" | "inter", lines: q.lines as { qty: number; ratePaise: number }[], payments: [] }).subtotal;
    const invoiced = ((deal.schedule as { invoiceId?: string }[] | undefined) ?? []).some((m) => m.invoiceId);
    // Services added after confirming stay on top of a newly accepted quotation.
    const added = ((deal.extras as { amountPaise: number }[] | undefined) ?? []).reduce((a, x) => a + x.amountPaise, 0);
    const $set: Record<string, unknown> = { valuePaise: subtotal + added, ...(!invoiced && { schedule: q.schedule }) };
    if (deal.stage !== "won") Object.assign($set, { stage: "won", wonAt: now() });
    const saved = (await deals.findOneAndUpdate({ _id: deal._id }, { $set }, { returnDocument: "after" }))!;
    await onConfirmed(saved);
    // Monthly items become the client's retainer, billed from the month after the ones on this quotation. One already
    // running isn't touched: only a person knows whether this replaces it or adds to it.
    let monthly = "";
    const retainer = q.business === "marketing" ? retainerFrom(q.lines as Parameters<typeof retainerFrom>[0], istDay(new Date())) : undefined;
    if (retainer) {
      const companies = db.collection<Doc>("companies");
      const c = await companies.findOne({ _id: String(q.companyId) }, { projection: { subscription: 1 } });
      const { modifiedCount } = await companies.updateOne(
        { _id: String(q.companyId), $or: [{ "subscription.retainerPaise": { $exists: false } }, { "subscription.retainerPaise": 0 }] },
        { $set: { subscription: { ...(c?.subscription as object | undefined), ...retainer } } },
      );
      monthly = modifiedCount ? `. Monthly retainer ${formatFull(retainer.retainerPaise)} set, next invoice ${toDmy(retainer.renewalDate)}` : ". They already have a retainer: check their Subscription";
    }
    await db.collection<Doc>("quotes").updateOne({ _id: q._id }, { $set: { appliedAt: now() } });
    const signed = q.signature as { name: string } | undefined;
    await notify(
      db,
      [String(deal.ownerId), ...(await db.collection<Doc>("members").find({ role: { $in: ["admin", "finance"] }, status: { $ne: "removed" } }).toArray()).map((m) => m._id)],
      { kind: "accepted", text: signed ? `${deal.title}: ${signed.name} signed quotation ${q.number} online — booking confirmed${monthly}` : `${deal.title}: quotation ${q.number} accepted — booking confirmed${monthly}`, link: `/deals/${deal._id}` },
      actorId,
    );
  }

  /* ---------- Online signing: the client accepts a quotation as a service agreement ---------- */
  const signLinks = db.collection<{ _id: string; quoteId: string; createdAt: string; createdBy: string }>("signLinks");
  const quotesCol = db.collection<Doc>("quotes");
  /** Same rule as changing the quotation: full sales access, or Sales on their own quotations. */
  const mayShareQuote = (req: FastifyRequest, q: Doc) => {
    const a = access(req, "sales");
    return a === "edit" || (a === "own" && q.ownerId === req.member._id);
  };
  app.post<{ Params: { id: string } }>("/quotes/:id/sign-link", async (req, reply) => {
    const { origin: site, reset } = z.object({ origin, reset: z.boolean().optional() }).parse(req.body);
    const q = await quotesCol.findOne({ _id: req.params.id });
    if (!q) return reply.code(404).send({ error: "Not found" });
    if (!mayShareQuote(req, q)) return reply.code(403).send({ error: denied(req, "sales") });
    if (q.status === "accepted" || q.status === "declined") return reply.code(409).send({ error: `This quotation is already ${q.status}` });
    if (!(q.lines as unknown[]).length) return reply.code(409).send({ error: "Add at least one package or item first" });
    if (reset) await signLinks.deleteMany({ quoteId: q._id });
    let link = await signLinks.findOne({ quoteId: q._id });
    if (!link) await signLinks.insertOne((link = { _id: newVerifyToken() + newVerifyToken(), quoteId: q._id, createdAt: now(), createdBy: req.member._id }));
    if (q.status === "draft") {
      await quotesCol.updateOne({ _id: q._id }, { $set: { status: "sent" } });
      await followUpAfterQuote(q);
    }
    return { url: `${site}/sign/${link._id}`, createdAt: link.createdAt };
  });
  app.delete<{ Params: { id: string } }>("/quotes/:id/sign-link", async (req, reply) => {
    const q = await quotesCol.findOne({ _id: req.params.id });
    if (!q) return reply.code(404).send({ error: "Not found" });
    if (!mayShareQuote(req, q)) return reply.code(403).send({ error: denied(req, "sales") });
    await signLinks.deleteMany({ quoteId: q._id });
    return reply.code(204).send();
  });

  const signToken = z.string().regex(/^[\w-]{40,80}$/);
  const quoteBySignToken = async (token: string) => {
    const t = signToken.safeParse(token);
    const link = t.success ? await signLinks.findOne({ _id: t.data }) : null;
    return link ? quotesCol.findOne({ _id: link.quoteId }) : null;
  };
  app.get<{ Params: { token: string } }>("/public/sign/:token", async (req, reply) => {
    const q = await quoteBySignToken(req.params.token);
    if (!q) return reply.code(404).send({ error: "This link is no longer active. Ask the studio for a new one." });
    const w = await getWorkspace();
    const company = await db.collection<Doc>("companies").findOne({ _id: String(q.companyId) });
    const deal = q.dealId ? await db.collection<Doc>("deals").findOne({ _id: String(q.dealId) }) : null;
    const signature = q.signature as { name: string; at: string } | undefined;
    return reply.header("cache-control", "private, no-store").send({
      studio: { name: w.studioName, legalName: w.legalName, gstin: w.gstin, address: w.address, email: w.enquiryEmail || undefined, whatsapp: w.whatsappNumber || undefined },
      client: { name: company?.name ?? "", address: company?.address ?? "", gstin: company?.gstin ?? "", city: company?.city ?? "" },
      deal: deal ? { title: deal.title, eventDate: deal.eventDate } : undefined,
      quote: { id: q._id, number: q.number, business: q.business, createdAt: q.createdAt, validUntil: q.validUntil, supply: q.supply, lines: q.lines, terms: q.terms, schedule: q.schedule, status: q.status },
      fingerprint: quoteFingerprint(q),
      ...(signature && { signature: { name: signature.name, at: signature.at } }),
    });
  });
  app.post<{ Params: { token: string } }>("/public/sign/:token", async (req, reply) => {
    const q = await quoteBySignToken(req.params.token);
    if (!q) return reply.code(404).send({ error: "This link is no longer active. Ask the studio for a new one." });
    const input = z
      .object({
        name: z.string().trim().min(3, "Type your full name").max(80),
        email: z.string().trim().toLowerCase().email("Check the email address").max(120).optional(),
        phone: z.string().trim().max(20).optional(),
        agree: z.literal(true, { error: "Tick the box to agree" }),
        fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .parse(req.body);
    if (q.signature) return reply.code(409).send({ error: "This agreement is already signed" });
    if (q.status === "accepted" || q.status === "declined") return reply.code(409).send({ error: `This quotation is already ${q.status}. Ask the studio for a new one.` });
    if (String(q.validUntil) < istDay(new Date())) return reply.code(409).send({ error: "This quotation has expired. Ask the studio for an updated one." });
    // The client signs exactly what they read: a change since the page loaded stops the signature.
    if (input.fingerprint !== quoteFingerprint(q)) return reply.code(409).send({ error: "The studio has changed this quotation since you opened it. Reload the page to see the latest version." });
    const forwarded = String(req.headers["x-forwarded-for"] ?? "").split(",")[0]!.trim();
    const signature = {
      name: input.name,
      ...(input.email && { email: input.email }),
      ...(input.phone && { phone: input.phone }),
      at: now(),
      ip: forwarded || req.ip,
      userAgent: String(req.headers["user-agent"] ?? "").slice(0, 300),
      fingerprint: input.fingerprint,
      method: "Online acceptance (typed name + consent), IT Act 2000 §10A",
    };
    // Only one signature can win, even if the page is submitted twice.
    const saved = await quotesCol.findOneAndUpdate({ _id: q._id, signature: { $exists: false }, status: { $nin: ["accepted", "declined"] } }, { $set: { signature, status: "accepted" } }, { returnDocument: "after" });
    if (!saved) return reply.code(409).send({ error: "This agreement is already signed" });
    if (saved.dealId)
      await db.collection<Doc>("activities").insertOne({ _id: new ObjectId().toHexString(), type: "note", dealId: saved.dealId, companyId: saved.companyId, actorId: "client", at: signature.at, text: `signed quotation ${saved.number} online as ${signature.name}` });
    await applyAcceptedQuote(saved);
    await signLinks.deleteMany({ quoteId: q._id }); // a signed link can't be reused
    return { ok: true, signature: { name: signature.name, at: signature.at } };
  });

  /** Payment schedule of a deal: Sales on their own deals, or Finance. Stages already invoiced stay as they are. */
  app.put<{ Params: { id: string } }>("/deals/:id/schedule", async (req, reply) => {
    const { schedule } = ScheduleSchema.parse(req.body);
    const deal = await db.collection<Doc>("deals").findOne({ _id: req.params.id });
    if (!deal) return reply.code(404).send({ error: "Not found" });
    const sales = access(req, "sales");
    if (!(access(req, "finance") === "edit" || sales === "edit" || (sales === "own" && deal.ownerId === req.member._id))) return reply.code(403).send({ error: denied(req, "sales") });
    for (const m of (deal.schedule as { id: string; amountPaise: number; invoiceId?: string }[] | undefined) ?? [])
      if (m.invoiceId && !schedule.some((x) => x.id === m.id && x.invoiceId === m.invoiceId && x.amountPaise === m.amountPaise))
        return reply.code(409).send({ error: "A stage that has been invoiced can't be changed or removed" });
    return out((await db.collection<Doc>("deals").findOneAndUpdate({ _id: deal._id }, { $set: { schedule } }, { returnDocument: "after" }))!);
  });

  /** Services added after the booking was confirmed. The deal's value moves with them, so every total includes them. */
  app.put<{ Params: { id: string } }>("/deals/:id/extras", { preHandler: adminOnly }, async (req, reply) => {
    const { extras } = ExtrasSchema.parse(req.body);
    const sum = extras.reduce((a, x) => a + x.amountPaise, 0);
    const saved = await db.collection<Doc>("deals").findOneAndUpdate(
      { _id: req.params.id, stage: "won" },
      [{ $set: { valuePaise: { $max: [0, { $add: [{ $ifNull: ["$valuePaise", 0] }, sum, { $multiply: [-1, { $sum: "$extras.amountPaise" }] }] }] }, extras: { $literal: extras } } }],
      { returnDocument: "after" },
    );
    return saved ? out(saved) : reply.code(409).send({ error: "Services can be added once the booking is confirmed" });
  });

  /** Raises the invoice for one stage of a deal's payment schedule (Finance and admins). */
  app.post<{ Params: { id: string; item: string } }>("/deals/:id/schedule/:item/invoice", { preHandler: mayChange("finance", false) }, async (req, reply) => {
    const { kind } = z.object({ kind: z.enum(["tax", "cash"]).optional() }).parse(req.body ?? {});
    const { legalName, gstin } = await getWorkspace();
    if (!legalName || (kind !== "cash" && !gstin)) return reply.code(422).send({ error: "Add the studio's legal name and GSTIN in Settings → Workspace first" });
    const deals = db.collection<Doc>("deals");
    const deal = await deals.findOne({ _id: req.params.id });
    const schedule = (deal?.schedule as { id: string; label: string; amountPaise: number; dueDate?: string; invoiceId?: string }[] | undefined) ?? [];
    const item = schedule.find((m) => m.id === req.params.item);
    if (!deal || !item) return reply.code(404).send({ error: "Not found" });
    if (item.invoiceId) return reply.code(409).send({ error: "This stage already has an invoice" });
    if (!item.amountPaise) return reply.code(422).send({ error: "This stage has no amount" });
    const business = (deal.business ?? "photography") as Business;
    const p = await parties(String(deal.companyId), kind);
    // Inter-state only when the client's GSTIN is from another state; unregistered clients are billed as local.
    const supply = p.buyer.gstin && gstState(p.buyer.gstin) && p.buyer.gstin.slice(0, 2) !== gstin.slice(0, 2) ? "inter" : "intra";
    const today = istDay(new Date());
    const dueDay = item.dueDate && item.dueDate > today ? item.dueDate : today;
    const invoice = await createInvoice(db, client, {
      ...(kind && { kind }),
      companyId: String(deal.companyId),
      dealId: deal._id,
      business,
      dueAt: `${dueDay}T18:00:00+05:30`,
      supply,
      lines: [{ desc: `${item.label} — ${String(deal.service || deal.title)}`, sac: DEFAULT_SAC[business], qty: 1, ratePaise: item.amountPaise }],
      ...p,
    });
    const next = schedule.map((m) => (m.id === item.id ? { ...m, invoiceId: invoice._id } : m));
    const saved = (await deals.findOneAndUpdate({ _id: deal._id }, { $set: { schedule: next } }, { returnDocument: "after" }))!;
    return reply.code(201).send({ invoice: out(invoice), deal: out(saved) });
  });

  /** A Razorpay link for what's still due on a sent invoice; the client pays online and it records itself. */
  app.post<{ Params: { id: string } }>("/invoices/:id/payment-link", { preHandler: mayChange("finance", false) }, async (req, reply) => {
    const keys = await getKeys();
    if (!keys.razorpayKeyId || !keys.razorpayKeySecret) return reply.code(409).send({ error: "Connect Razorpay first in Settings → Integrations" });
    const inv = await db.collection<Doc>("invoices").findOne({ _id: req.params.id });
    if (!inv) return reply.code(404).send({ error: "Not found" });
    if (!inv.sent || inv.cancelled) return reply.code(409).send({ error: "Mark the invoice as sent first" });
    const due = totalsOf(inv as unknown as Parameters<typeof totalsOf>[0]).due;
    if (due <= 0) return reply.code(409).send({ error: "Nothing is due on this invoice" });
    const old = inv.paymentLink as { url: string; amountPaise: number; status: string } | undefined;
    if (old && old.status === "created" && old.amountPaise === due) return { paymentLink: old };
    const deal = inv.dealId ? await db.collection<Doc>("deals").findOne({ _id: String(inv.dealId) }) : null;
    const person = await db.collection<Doc>("contacts").findOne(deal?.contactId ? { _id: String(deal.contactId) } : { companyId: String(inv.companyId) });
    try {
      const link = await createPaymentLink(f, { razorpayKeyId: keys.razorpayKeyId, razorpayKeySecret: keys.razorpayKeySecret }, {
        invoiceId: inv._id,
        number: String(inv.number),
        amountPaise: due,
        name: String((inv.buyer as { name?: string } | undefined)?.name || person?.name || "Client"),
        email: person?.email as string | undefined,
        phone: person?.phone ? String(person.phone).replace(/[^\d+]/g, "") : undefined,
      });
      const paymentLink = { ...link, amountPaise: due, status: "created", createdAt: now() };
      await db.collection<Doc>("invoices").updateOne({ _id: inv._id }, { $set: { paymentLink } });
      return { paymentLink };
    } catch (e) {
      return reply.code(502).send({ error: `Razorpay: ${(e as Error).message}` });
    }
  });

  /** Sends a payment stage's reminder as the approved WhatsApp template, to the deal's contact. */
  app.post<{ Params: { id: string; item: string } }>("/deals/:id/schedule/:item/remind", async (req, reply) => {
    const keys = await getKeys();
    const deal = await db.collection<Doc>("deals").findOne({ _id: req.params.id });
    // A Marketing deal's reminder goes from Pinnacle's number when it has one.
    const from = waFrom(keys, waNumberFor(keys, deal?.business));
    if (!from) return reply.code(409).send({ error: "WhatsApp isn't connected yet" });
    const item = ((deal?.schedule as { id: string; label: string; amountPaise: number; dueDate?: string; invoiceId?: string }[] | undefined) ?? []).find((m) => m.id === req.params.item);
    if (!deal || !item) return reply.code(404).send({ error: "Not found" });
    const sales = access(req, "sales");
    if (!(access(req, "finance") === "edit" || sales === "edit" || (sales === "own" && deal.ownerId === req.member._id))) return reply.code(403).send({ error: denied(req, "sales") });
    const person = await db.collection<Doc>("contacts").findOne(deal.contactId ? { _id: String(deal.contactId) } : { companyId: String(deal.companyId), phone: { $exists: true } });
    if (!person?.phone) return reply.code(422).send({ error: "Add the client's phone number first" });
    const inv = item.invoiceId ? await db.collection<Doc>("invoices").findOne({ _id: item.invoiceId }) : null;
    const owed = inv ? totalsOf(inv as unknown as Parameters<typeof totalsOf>[0]).due : Math.round(item.amountPaise * 1.18);
    const studio = (await getWorkspace()).studioName;
    const due = item.dueDate ? new Date(`${item.dueDate}T12:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) : "soon";
    try {
      // What's been received, TDS and credits so far ride along in {{3}}; the template itself asks for the TDS certificate.
      const soFar = inv ? ` (${invoiceSoFar(inv as unknown as Parameters<typeof invoiceSoFar>[0])})` : "";
      await sendReminder(f, from, String(person.phone), [String(person.name).split(" ")[0] || "there", studio, `${item.label} for ${deal.title}${soFar}`, formatFull(owed), due]);
    } catch (e) {
      return reply.code(502).send({ error: (e as Error).message });
    }
    await db.collection<Doc>("activities").insertOne({ _id: new ObjectId().toHexString(), type: "note", dealId: deal._id, companyId: deal.companyId, actorId: req.member._id, at: now(), text: `sent a WhatsApp payment reminder: ${item.label}, ${formatFull(owed)}` });
    return { ok: true };
  });

  // Expenses and profit are for Owners and Finance only.
  records("expenses", CreateExpenseSchema, UpdateExpenseSchema, () => ({ createdAt: now() }), {
    area: "finance",
    // An expense on a project always belongs to that project's client and business, whatever else was sent:
    // a client picked separately from the project once filed costs under one client and the service of another.
    check: async (next, existing) => {
      const projectId = (next.projectId === undefined ? existing?.projectId : next.projectId) as string | null | undefined;
      if (!projectId || (existing && next.projectId === undefined && next.companyId === undefined && next.business === undefined)) return undefined;
      const p = await db.collection<Doc>("projects").findOne({ _id: projectId });
      if (!p) return "That project doesn't exist";
      next.companyId = p.companyId;
      next.business = p.business;
      return undefined;
    },
    // Project managers see what freelancers were paid (their projects' fees); never salaries or the studio's other costs.
    scope: async (req) => {
      if (access(req, "finance") === "edit") return undefined;
      if (!isPm(req)) return NOTHING;
      const people = await db.collection<Doc>("freelancers").find({ employee: { $ne: true } }, { projection: { name: 1 } }).toArray();
      const ids = new Set(people.map((f) => f._id));
      const names = new Set(people.map((f) => String(f.name).trim().toLowerCase()));
      const paid = await db.collection<Doc>("expenses").find({ category: { $ne: "Salaries" } }, { projection: { freelancerId: 1, vendor: 1, category: 1 } }).toArray();
      return { _id: { $in: paid.filter((e) => (e.freelancerId ? ids.has(String(e.freelancerId)) : PEOPLE_COST_CATEGORIES.includes(String(e.category)) && names.has(String(e.vendor ?? "").trim().toLowerCase()))).map((e) => e._id) } };
    },
  });

  /* ---------- Freelancers: outside crew, with their ID and payments across projects ---------- */
  records("freelancers", CreateFreelancerSchema, UpdateFreelancerSchema, () => ({ createdAt: now() }), {
    area: "projects", // owners and project managers keep the list; Finance and Sales can look; crew can't
    scope: async (req) => (access(req, "projects") === "own" ? NOTHING : undefined),
    // An ID number is personal data: only owners see it in full.
    view: (f, req) => (roleOf(req.member.role) === "admin" || typeof f.idNumber !== "string" ? f : { ...f, idNumber: `•••• ${f.idNumber.slice(-4)}` }),
    // A masked number sent back unchanged isn't a new number.
    check: async (next) => {
      if (typeof next.idNumber === "string" && next.idNumber.startsWith("•")) delete next.idNumber;
      return undefined;
    },
    // Their KYC details and documents go with them.
    afterDelete: async (f) => {
      await db.collection<Doc>("staffDetails").deleteOne({ _id: `freelancer:${f._id}` });
      await db.collection<Doc>("salaries").deleteOne({ _id: f._id });
      await deleteStaffFiles(db, { staffId: `freelancer:${f._id}` });
      await members.updateMany({ freelancerId: f._id }, { $unset: { freelancerId: "", pay: "" } });
    },
  });

  /* ---------- Salaries (owners and Finance): a monthly amount per team member; payments are Salary expenses ---------- */
  const salaries = db.collection<{ _id: string; monthlyPaise: number; updatedAt: string }>("salaries");
  app.get("/salaries", { preHandler: mayChange("finance") }, async () => (await salaries.find().toArray()).map(({ _id, monthlyPaise }) => ({ memberId: _id, monthlyPaise })));
  app.put<{ Params: { memberId: string } }>("/salaries/:memberId", { preHandler: mayChange("finance") }, async (req, reply) => {
    const { monthlyPaise } = SalarySchema.parse(req.body);
    // A team member, or an employee on the payroll without a CRM login.
    const exists = (await db.collection<Doc>("members").countDocuments({ _id: req.params.memberId }, { limit: 1 })) || (await db.collection<Doc>("freelancers").countDocuments({ _id: req.params.memberId, employee: true }, { limit: 1 }));
    if (!exists) return reply.code(404).send({ error: "Not found" });
    await salaries.updateOne({ _id: req.params.memberId }, { $set: { monthlyPaise, updatedAt: now() } }, { upsert: true });
    // Giving a CRM user a salary answers how they're paid, if nobody has said yet.
    if (monthlyPaise) await members.updateOne({ _id: req.params.memberId, pay: { $exists: false } }, { $set: { pay: "salary" } });
    return { memberId: req.params.memberId, monthlyPaise };
  });

  /* ---------- Staff documents (owners and Finance): KYC numbers, bank/UPI details and ID proofs, viewed in the CRM ---------- */
  type StaffParams = { kind: string; id: string };
  const staffDetails = db.collection<Doc>("staffDetails");
  const staffFiles = db.collection<StaffFile>("staffFiles");
  /** "freelancer:<id>" or "member:<id>" for someone who exists; undefined otherwise. */
  const staffKey = async ({ kind, id }: StaffParams) => {
    const col = kind === "freelancer" ? "freelancers" : kind === "member" ? "members" : undefined;
    return col && (await db.collection<Doc>(col).countDocuments({ _id: id }, { limit: 1 })) ? `${kind}:${id}` : undefined;
  };
  const fileOut = ({ _id, staffId: _s, chunks: _c, ...f }: StaffFile) => ({ id: _id, ...f });
  app.get<{ Params: StaffParams }>("/staff/:kind/:id", { preHandler: mayChange("finance", false) }, async (req, reply) => {
    const key = await staffKey(req.params);
    if (!key) return reply.code(404).send({ error: "Not found" });
    const { _id, ...details } = (await staffDetails.findOne({ _id: key })) ?? { _id: key };
    const files = await staffFiles.find({ staffId: key }).sort({ uploadedAt: -1 }).toArray();
    return { details, files: files.map(fileOut) };
  });
  app.put<{ Params: StaffParams }>("/staff/:kind/:id", { preHandler: mayChange("finance", false) }, async (req, reply) => {
    const body = StaffDetailsSchema.parse(req.body);
    const key = await staffKey(req.params);
    if (!key) return reply.code(404).send({ error: "Not found" });
    // "" clears a field.
    const set = Object.fromEntries(Object.entries(body).filter(([, v]) => v));
    const unset = Object.fromEntries(Object.entries(body).filter(([, v]) => v === "").map(([k]) => [k, true as const]));
    const saved = (await staffDetails.findOneAndUpdate({ _id: key }, { $set: { ...set, updatedAt: now(), updatedBy: req.member._id }, ...(Object.keys(unset).length && { $unset: unset }) }, { upsert: true, returnDocument: "after" }))!;
    const { _id, ...details } = saved;
    return details;
  });
  app.post<{ Params: StaffParams }>("/staff/:kind/:id/files", { preHandler: mayChange("finance", false), bodyLimit: 8_000_000 }, async (req, reply) => {
    const { kind, name, data } = StaffFileSchema.parse(req.body);
    const key = await staffKey(req.params);
    if (!key) return reply.code(404).send({ error: "Not found" });
    try {
      return reply.code(201).send(fileOut(await saveStaffFile(db, { staffId: key, kind, name, uploadedBy: req.member._id }, Buffer.from(data, "base64"))));
    } catch (e) {
      return reply.code(422).send({ error: (e as Error).message });
    }
  });
  // The file itself, only to a signed-in owner or Finance; never cached, never guessed from its name.
  app.get<{ Params: { file: string } }>("/staff/files/:file", { preHandler: mayChange("finance", false) }, async (req, reply) => {
    const file = await staffFiles.findOne({ _id: req.params.file });
    if (!file) return reply.code(404).send({ error: "Not found" });
    return reply.header("content-type", file.type).header("cache-control", "private, no-store").header("x-content-type-options", "nosniff").header("content-disposition", "inline").send(await readStaffFile(db, file));
  });
  app.delete<{ Params: { file: string } }>("/staff/files/:file", { preHandler: mayChange("finance", false) }, async (req, reply) =>
    (await deleteStaffFiles(db, { _id: req.params.file })) ? reply.code(204).send() : reply.code(404).send({ error: "Not found" }),
  );

  /* ---------- Files on content posts ("Files & media" columns): for whoever sees that post, stored like staff documents ---------- */
  type PostFile = { id: string; file: string };
  const seesPost = async (req: FastifyRequest<{ Params: { id: string } }>) => !!(await db.collection<Doc>("content").findOne({ $and: [{ _id: req.params.id }, await content.visible(req)] }, { projection: { _id: 1 } }));
  app.post<{ Params: { id: string } }>("/content/:id/files", { preHandler: mayChange("projects"), bodyLimit: 8_000_000 }, async (req, reply) => {
    const { kind, name, data } = ContentFileSchema.parse(req.body);
    if (!(await seesPost(req))) return reply.code(404).send({ error: "Not found" });
    try {
      return reply.code(201).send(fileOut(await saveStaffFile(db, { staffId: `content:${req.params.id}`, kind, name, uploadedBy: req.member._id }, Buffer.from(data, "base64"))));
    } catch (e) {
      return reply.code(422).send({ error: (e as Error).message });
    }
  });
  // Looked up by post and file together: a staff document's id never opens here.
  app.get<{ Params: PostFile }>("/content/:id/files/:file", async (req, reply) => {
    const file = (await seesPost(req)) && (await staffFiles.findOne({ _id: req.params.file, staffId: `content:${req.params.id}` }));
    if (!file) return reply.code(404).send({ error: "Not found" });
    return reply.header("content-type", file.type).header("cache-control", "private, no-store").header("x-content-type-options", "nosniff").header("content-disposition", "inline").send(await readStaffFile(db, file));
  });
  app.delete<{ Params: PostFile }>("/content/:id/files/:file", { preHandler: mayChange("projects") }, async (req, reply) => {
    const file = (await seesPost(req)) && (await staffFiles.findOne({ _id: req.params.file, staffId: `content:${req.params.id}` }));
    if (!file) return reply.code(404).send({ error: "Not found" });
    await deleteStaffFiles(db, { _id: file._id });
    return reply.code(204).send();
  });

  scriptRoutes(app, { db, visible: content.visible, fetch: f, keys: getKeys });

  /* ---------- Import (admins): CSV rows already mapped to field names ---------- */
  type Skipped = { row: number; reason: string };
  const why = (e: ZodError) => e.issues.map((i) => `${i.path.join(".") || "row"}: ${i.message}`).join("; ");
  const companiesCol = db.collection<Doc>("companies");
  const nameKey = (n: string) => n.trim().toLowerCase();

  app.post("/import/companies", { preHandler: adminOnly }, async (req) => {
    const { rows } = ImportRequestSchema.parse(req.body);
    const seen = new Set((await companiesCol.find({}, { projection: { name: 1 } }).toArray()).map((c) => nameKey(String(c.name))));
    const docs: Doc[] = [];
    const skipped: Skipped[] = [];
    rows.forEach((raw, i) => {
      const r = CreateCompanySchema.safeParse(raw);
      if (!r.success) return skipped.push({ row: i + 1, reason: why(r.error) });
      if (seen.has(nameKey(r.data.name))) return skipped.push({ row: i + 1, reason: `${r.data.name} already exists` });
      seen.add(nameKey(r.data.name));
      docs.push({ _id: new ObjectId().toHexString(), lastActivityAt: now(), ...r.data });
    });
    if (docs.length) await companiesCol.insertMany(docs);
    return { created: docs.length, skipped };
  });

  app.post("/import/contacts", { preHandler: adminOnly }, async (req) => {
    const { rows } = ImportRequestSchema.parse(req.body);
    const contactsCol = db.collection<Doc>("contacts");
    const emails = new Set((await contactsCol.find({ email: { $type: "string" } }, { projection: { email: 1 } }).toArray()).map((c) => String(c.email)));
    const companyIds = new Map((await companiesCol.find({}, { projection: { name: 1 } }).toArray()).map((c) => [nameKey(String(c.name)), c._id]));
    const newCompanies: Doc[] = [];
    const docs: Doc[] = [];
    const skipped: Skipped[] = [];
    rows.forEach((raw, i) => {
      const r = ImportContactRowSchema.safeParse(raw);
      if (!r.success) return skipped.push({ row: i + 1, reason: why(r.error) });
      const { companyName, ...contact } = r.data;
      if (contact.email && emails.has(contact.email)) return skipped.push({ row: i + 1, reason: `${contact.email} already exists` });
      if (contact.email) emails.add(contact.email);
      let companyId: string | undefined;
      if (companyName) {
        companyId = companyIds.get(nameKey(companyName));
        if (!companyId) {
          companyId = new ObjectId().toHexString();
          companyIds.set(nameKey(companyName), companyId);
          newCompanies.push({ _id: companyId, name: companyName, domain: "", industry: "", city: contact.city, ownerId: contact.ownerId, tags: [], lastActivityAt: now() });
        }
      }
      docs.push({ _id: new ObjectId().toHexString(), lastActivityAt: now(), ...contact, ...(companyId && { companyId }) });
    });
    if (newCompanies.length) await companiesCol.insertMany(newCompanies);
    if (docs.length) await contactsCol.insertMany(docs);
    return { created: docs.length, companiesCreated: newCompanies.length, skipped };
  });

  /* ---------- Activity: an append-only log (notes, calls, stage changes…) ---------- */
  const activities = db.collection<Doc>("activities");
  app.get("/activities", async (req) => {
    const { dealId } = z.object({ dealId: z.string().optional() }).parse(req.query);
    const me = req.member._id;
    // Meetings someone is in (booked by them, or on their connected calendar) always reach them.
    const myMeetings = { type: "meeting", $or: [{ actorId: me }, { memberIds: me }] };
    const own = await ownDealIds(req);
    // Sales limited to their own deals see those deals' activity, plus their own entries without a deal; roles
    // without sales access see only their meetings.
    const scope = access(req, "sales") === "none" ? myMeetings : own ? { $or: [{ dealId: { $in: own } }, { dealId: { $exists: false }, actorId: me }, myMeetings] } : {};
    // shortcut: the newest 2000 are loaded at sign-in; page older history when a deal's timeline needs it.
    return (await activities.find({ ...(dealId ? { dealId } : {}), ...scope }).sort({ at: -1 }).limit(2000).toArray()).map(out);
  });
  app.post("/activities", { preHandler: mayChange("sales") }, async (req, reply) => {
    const doc: Doc = { _id: new ObjectId().toHexString(), ...CreateActivitySchema.parse(req.body), actorId: req.member._id, at: now() };
    await activities.insertOne(doc);
    return reply.code(201).send(out(doc));
  });
  /** Only the author can remove an entry — used by Undo (e.g. undoing a stage change). */
  app.delete<{ Params: { id: string } }>("/activities/:id", async (req, reply) => {
    const { deletedCount } = await activities.deleteOne({ _id: req.params.id, actorId: req.member._id });
    return deletedCount ? reply.code(204).send() : reply.code(404).send({ error: "Not found, or not yours to remove" });
  });

  type InvoiceDoc = InvoiceMath & { _id: string; companyId: string; sent: boolean; cancelled?: boolean; payments: { at: string; amountPaise: number }[] };
  const invoices = db.collection<InvoiceDoc>("invoices");
  /** A cancelled invoice frees its payment stage: the stage is due again and can be billed afresh. */
  async function freeStages(invoiceIds: string[]) {
    if (!invoiceIds.length) return;
    const deals = db.collection<Doc>("deals");
    for (const d of await deals.find({ "schedule.invoiceId": { $in: invoiceIds } }).toArray())
      await deals.updateOne({ _id: d._id }, { $set: { schedule: (d.schedule as { invoiceId?: string }[]).map(({ invoiceId, ...m }) => (invoiceId && !invoiceIds.includes(invoiceId) ? { ...m, invoiceId } : m)) } });
  }
  // Invoices cancelled before stages were freed on cancel. shortcut: runs on every cold start; drop once all are freed.
  void invoices.find({ cancelled: true }, { projection: { _id: 1 } }).toArray().then((xs) => freeStages(xs.map((x) => x._id))).catch(() => {});
  app.get("/invoices", async (req) => {
    const { limit, companyId } = ListQuery.parse(req.query);
    if (access(req, "finance") === "none") return [];
    const own = await ownDealIds(req);
    return (await invoices.find({ ...(companyId ? { companyId } : {}), ...(own ? { dealId: { $in: own } } : {}) }).sort({ issuedAt: -1 }).limit(limit).toArray()).map(out);
  });
  app.post("/invoices", { preHandler: mayChange("finance") }, async (req, reply) => {
    const { stageIds = [], ...input } = CreateInvoiceSchema.parse(req.body);
    const { legalName, gstin } = await getWorkspace();
    if (!legalName) return reply.code(422).send({ error: "Add the studio's legal name in Settings → Workspace first" });
    if (input.kind !== "cash" && !gstin) return reply.code(422).send({ error: "Add the studio's GSTIN in Settings → Workspace first" });
    const company = await db.collection<Doc>("companies").findOne({ _id: input.companyId }, { projection: { business: 1 } });
    if (!company) return reply.code(422).send({ error: "That company doesn't exist" });
    const deal = input.dealId ? await db.collection<Doc>("deals").findOne({ _id: input.dealId, companyId: input.companyId }) : null;
    if (input.dealId && !deal) return reply.code(422).send({ error: "That deal doesn't belong to this company" });
    const schedule = (deal?.schedule as { id: string; invoiceId?: string }[] | undefined) ?? [];
    if (!stageIds.every((sid) => schedule.some((m) => m.id === sid && !m.invoiceId))) return reply.code(409).send({ error: "That payment is already invoiced or no longer in the plan. Reload the page and check" });
    // The business comes from the deal when there is one, else the client's (one legal entity and number series
    // either way) — so a Marketing retainer billed without a deal still counts as Marketing in Profit & loss.
    const business = (deal ? (deal.business ?? "photography") : (input.business ?? company.business)) as typeof input.business;
    // Our and the client's details are copied onto the invoice, so later edits don't change issued invoices.
    const invoice = await createInvoice(db, client, { ...input, ...(business && { business }), ...(await parties(input.companyId, input.kind)) });
    if (deal && stageIds.length) await db.collection<Doc>("deals").updateOne({ _id: deal._id }, { $set: { schedule: schedule.map((m) => (stageIds.includes(m.id) ? { ...m, invoiceId: invoice._id } : m)) } });
    return reply.code(201).send(out(invoice));
  });

  /** Our and the client's details as they are now — copied onto an invoice when it's created and when it's issued. */
  const parties = async (companyId: string, kind?: unknown) => {
    const { legalName, gstin, address } = await getWorkspace();
    const company = await db.collection<Doc>("companies").findOne({ _id: companyId });
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    // A cash bill carries no GSTINs.
    const cash = kind === "cash";
    return { seller: { legalName, gstin: cash ? "" : gstin, address }, buyer: { name: str(company?.name), gstin: cash ? "" : str(company?.gstin), address: str(company?.address), city: str(company?.city) } };
  };
  app.post<{ Params: { id: string } }>("/invoices/:id/send", { preHandler: mayChange("finance") }, async (req, reply) => {
    const inv = await invoices.findOne({ _id: req.params.id, cancelled: { $ne: true } });
    if (!inv) return reply.code(404).send({ error: "Not found, or cancelled" });
    // Issuing is the moment that counts: refresh the copies in case details were corrected while it was a draft.
    const snapshot = inv.sent ? {} : await parties(String(inv.companyId), inv.kind);
    return out((await invoices.findOneAndUpdate({ _id: inv._id }, { $set: { sent: true, ...snapshot } }, { returnDocument: "after" }))!);
  });
  /** Edit a draft. Sent invoices can't change — that's what credit notes are for. */
  app.patch<{ Params: { id: string } }>("/invoices/:id", { preHandler: mayChange("finance") }, async (req, reply) => {
    const changes = UpdateDraftInvoiceSchema.parse(req.body);
    const inv = await invoices.findOne({ _id: req.params.id });
    if (!inv) return reply.code(404).send({ error: "Not found" });
    if (inv.sent || inv.cancelled) return reply.code(409).send({ error: "Only a draft can be edited; use a credit note for a sent invoice" });
    if (changes.dealId && !(await db.collection<Doc>("deals").countDocuments({ _id: changes.dealId, companyId: inv.companyId }, { limit: 1 })))
      return reply.code(422).send({ error: "That deal doesn't belong to this company" });
    // Linking a deal brings its business along.
    const deal = changes.dealId ? await db.collection<Doc>("deals").findOne({ _id: changes.dealId }, { projection: { business: 1 } }) : null;
    const set = { ...changes, ...(deal && { business: deal.business ?? "photography" }) };
    return out((await invoices.findOneAndUpdate({ _id: inv._id }, { $set: set }, { returnDocument: "after" }))!);
  });
  app.post<{ Params: { id: string } }>("/invoices/:id/credit-notes", { preHandler: mayChange("finance") }, async (req, reply) => {
    const result = await createCreditNote(db, client, req.params.id, CreditNoteSchema.parse(req.body), req.member._id);
    if ("error" in result) return reply.code(result.error === "Not found" ? 404 : 409).send({ error: result.error });
    return reply.code(201).send({ creditNote: out(result.note), invoice: out(result.invoice) });
  });
  app.get("/credit-notes", async (req) => {
    if (access(req, "finance") === "none") return [];
    const own = await ownDealIds(req);
    return (await db.collection<Doc>("creditNotes").find(own ? { dealId: { $in: own } } : {}).sort({ issuedAt: -1 }).limit(5000).toArray()).map(out);
  });
  /**
   * Cancels a draft. The invoice stays (marked cancelled) so the number series has no gaps; a sent invoice
   * needs a credit note instead, so it can't be cancelled here.
   */
  app.post<{ Params: { id: string } }>("/invoices/:id/cancel", { preHandler: mayChange("finance") }, async (req, reply) => {
    const { reason } = z.object({ reason: z.string().trim().min(1, "Say why it's being cancelled").max(200) }).parse(req.body);
    const doc = await invoices.findOneAndUpdate(
      { _id: req.params.id, sent: false, cancelled: { $ne: true } },
      { $set: { cancelled: true, cancelledAt: now(), cancelReason: reason, cancelledBy: req.member._id } },
      { returnDocument: "after" },
    );
    if (!doc) return reply.code(409).send({ error: "Only a draft that hasn't been sent can be cancelled" });
    await freeStages([doc._id]);
    return out(doc);
  });
  /** In a transaction so two payments recorded at once can't together exceed the balance. */
  app.post<{ Params: { id: string } }>("/invoices/:id/payments", { preHandler: mayChange("finance") }, async (req, reply) => {
    const { amountPaise, tdsPaise = 0, at = now() } = RecordPaymentSchema.parse(req.body);
    const session = client.startSession();
    try {
      const result = await session.withTransaction(async () => {
        const inv = await invoices.findOne({ _id: req.params.id }, { session });
        if (!inv) return { code: 404, body: { error: "Not found" } };
        if (inv.cancelled) return { code: 409, body: { error: "This invoice was cancelled" } };
        if (!inv.sent) return { code: 409, body: { error: "Send the invoice before recording a payment" } };
        const { due } = invoiceTotals(inv);
        if (amountPaise + tdsPaise > due) return { code: 409, body: { error: `Payment${tdsPaise ? " and TDS together are" : " is"} more than the balance due (${formatFull(due)})` } };
        return { code: 200, body: out((await invoices.findOneAndUpdate({ _id: inv._id }, { $push: { payments: { at, amountPaise, ...(tdsPaise && { tdsPaise }) } } }, { returnDocument: "after", session }))!) };
      });
      return reply.code(result.code).send(result.body);
    } finally {
      await session.endSession();
    }
  });

  return app;
}
