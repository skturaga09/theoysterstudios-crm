/**
 * zod schemas shared by api + worker. Kept out of the main entry so the
 * web bundle doesn't ship zod until forms need it (M1+).
 */
import { z } from "zod";
import { ACCOUNT_STATUSES, CLIENT_CATEGORIES, COLUMN_TYPES, CONTENT_STATUSES, CONTENT_TYPES, NOTE_COLORS, PAYMENT_STATUSES, APPROVALS, EXPENSE_CATEGORIES, BUSINESSES, CHANNELS, DELIVERABLE_STATUSES, HEALTHS, LEAD_STATUSES, NOTIFICATION_KINDS, PAY_TYPES, PRIORITIES, PROJECT_STATUSES, ROLES, TASK_STATUSES } from "./domain";
import { gstState, GSTIN_RE } from "./gst";

/** A stage id from the deal's business pipeline (checked against it by the API). */
export const StageSchema = z.string().trim().regex(/^[a-z0-9-]{1,30}$/, "Invalid stage");
export const ChannelSchema = z.enum(CHANNELS);
export const HealthSchema = z.enum(HEALTHS);
export const RoleSchema = z.enum(ROLES);
export const BusinessSchema = z.enum(BUSINESSES);

/**
 * Team & access (admin-only). Sign-in is allowed only for addresses on this list.
 * Any Google account works — Workspace or personal @gmail.com.
 */
export const MemberStatusSchema = z.enum(["invited", "active", "removed"]);

/** How they're paid; as a freelancer, their entry in the freelancers list (left out = make one). */
const payFields = { pay: z.enum(PAY_TYPES).optional(), freelancerId: z.string().trim().min(1).max(64).optional() };
export const AddMemberSchema = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ message: "Enter a valid Google or Gmail address" })),
  name: z.string().trim().min(1).max(80).optional(),
  role: RoleSchema.default("crew"),
  ...payFields,
});
export type AddMemberInput = z.infer<typeof AddMemberSchema>;

export const UpdateMemberSchema = z.object({ role: RoleSchema.optional(), ...payFields }).refine((m) => m.role || m.pay, "Nothing to change");

export const NotificationPreferencesSchema = z.object({
  app: z.object(Object.fromEntries(NOTIFICATION_KINDS.map((kind) => [kind, z.boolean()])) as Record<(typeof NOTIFICATION_KINDS)[number], z.ZodBoolean>),
});

/* ---------- CRM records (API input) ---------- */
const id = z.string().trim().min(1).max(64);
const iso = z.iso.datetime({ offset: true });
const paise = z.number().int().nonnegative();
/**
 * Like `.partial()`, but without the create-time defaults: zod's partial keeps them, so every PATCH would
 * quietly reset fields it didn't mention (e.g. a task's reminder) to their default.
 */
function patchOf<T extends z.ZodRawShape>(schema: z.ZodObject<T>) {
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([k, v]) => [k, ((v instanceof z.ZodDefault ? v.unwrap() : v) as z.ZodType).optional()]));
  return z.object(shape) as unknown as ReturnType<z.ZodObject<T>["partial"]>;
}
const optionalText = (max: number) => z.string().trim().max(max).optional();

export const CreateCompanySchema = z.object({
  name: z.string().trim().min(1).max(120),
  domain: z.string().trim().toLowerCase().max(120).default(""),
  industry: z.string().trim().max(80).default(""),
  city: z.string().trim().max(80).default(""),
  ownerId: id,
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  // "" clears it (the client isn't GST-registered).
  gstin: z.string().trim().toUpperCase().pipe(z.union([z.literal(""), z.string().regex(GSTIN_RE, "Invalid GSTIN")])).optional(),
  /** Billing address, printed under "Bill to" on invoices. */
  address: z.string().trim().max(300).optional(),
  employees: z.number().int().positive().optional(),
  business: BusinessSchema.optional(),
  /** The client's photo on their card: an address the CRM issued (upload, or their Instagram picture). */
  photo: z.string().regex(/^\/api\/public\/photos\/[\w-]{20,80}$/).nullable().optional(),
  /** Files and documents kept elsewhere (Google Drive folders, contracts, shot lists…). */
  links: z
    .array(z.object({ label: z.string().trim().min(1, "Name the link").max(80), url: z.string().trim().url("Enter a full web address, starting https://").max(2000) }))
    .max(50)
    .optional(),
  /** Marketing clients: the workspace (category, where the account stands, brand files) and the subscription. */
  category: z.enum(CLIENT_CATEGORIES).optional(),
  accountStatus: z.enum(ACCOUNT_STATUSES).optional(),
  brandAssetsUrl: z.string().trim().url("Enter a full web address, starting https://").max(2000).nullable().optional(),
  subscription: z
    .object({
      plan: z.enum(["monthly", "quarterly"]),
      services: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      renewalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      /** Before GST. */
      retainerPaise: z.number().int().nonnegative().optional(),
      /** Superseded by the status of their invoices; kept so older records still load. */
      paymentStatus: z.enum(PAYMENT_STATUSES).default("pending"),
      /** On renewalDate (the next billing day) a draft invoice is made for the retainer, and the date moves on. */
      autoInvoice: z.boolean().optional(),
    })
    .optional(),
  /** The content table's own columns for this client, and the order of every column (built-in keys and ids). */
  contentColumns: z.array(z.object({ id: z.string().trim().min(1).max(40), label: z.string().trim().min(1, "Name the column").max(40), type: z.enum(COLUMN_TYPES).optional(), /** Select, multi-select and status: what can be chosen. No commas: a multi-select is stored joined with them. */ options: z.array(z.string().trim().min(1).max(40).regex(/^[^,]+$/, "Options can't contain commas")).max(30).optional() })).max(15).optional(),
  contentOrder: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
});
export const UpdateCompanySchema = patchOf(CreateCompanySchema);
/** What account managers (project managers) may change on a client: the workspace, not the sales record. */
export const WORKSPACE_FIELDS = ["category", "accountStatus", "brandAssetsUrl", "subscription", "contentColumns", "contentOrder"] as const;

/** What performance marketers see of a client: the brand and its content workspace, never billing, retainer or documents. */
export const MARKETER_CLIENT_FIELDS = ["name", "business", "domain", "industry", "city", "tags", "photo", "ownerId", "clientSince", "lastActivityAt", "category", "accountStatus", "brandAssetsUrl", "contentColumns", "contentOrder"] as const;

/** One piece of content on a marketing client's calendar. Table, calendar and kanban all read these. */
const optionalDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date").nullable().optional();
const optionalUrl = z.string().trim().url("Enter a full web address, starting https://").max(2000).nullable().optional();
export const CreateContentSchema = z.object({
  companyId: id,
  title: z.string().trim().min(1, "Give it a title").max(200),
  person: z.string().trim().max(80).optional(),
  type: z.enum(CONTENT_TYPES).default("Reel"),
  shootDate: optionalDay,
  publishDate: optionalDay,
  status: z.enum(CONTENT_STATUSES).default("planning"),
  /** The finished video ("Output" on Post production). */
  driveUrl: optionalUrl,
  /** Post production: who edits it, by when, and what they work from. The API adds the PP number and the day it was given. */
  editorId: id.nullable().optional(),
  deadline: optionalDay,
  rawUrl: optionalUrl,
  scriptUrl: optionalUrl,
  referenceUrl: optionalUrl,
  /** Only ever cleared from here: takes the video off Post production. */
  postNo: z.null().optional(),
  caption: z.string().trim().max(4000).optional(),
  position: z.number().optional(),
  /** The month whose plan it belongs to ("2026-11"); follows the publish date when there is one. */
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  /** Values of the client's own content columns, by column id. On a change, only the ones sent change; "" clears one. */
  extra: z.record(z.string().max(40), z.string().trim().max(2000)).refine((o) => Object.keys(o).length <= 15, "Too many columns").optional(),
});
export const UpdateContentSchema = patchOf(CreateContentSchema.omit({ companyId: true }));

/* ---------- Scripts: one per post. `rev` is the copy being changed, so two people can't silently overwrite each other ---------- */
const rev = z.number().int().nonnegative();
const longText = (max: number) => z.string().trim().min(1, "Write something first").max(max);
export const SaveScriptSchema = z.object({
  rev,
  parts: z.array(z.object({ id: z.string().trim().min(1).max(40), label: z.string().trim().min(1, "Name every part").max(60), text: z.string().trim().max(10_000) })).min(1).max(15),
});
export const ScriptInputSchema = z.object({
  text: longText(5000),
  links: z.array(z.string().trim().regex(/^https?:\/\/\S+$/i, "Paste full links, starting https://").max(2000)).max(10).default([]),
  givenBy: z.string().trim().max(80).default(""),
  givenOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date"),
});
export const ScriptCommentSchema = z.object({ text: longText(2000) });
export const SendScriptSchema = z.object({ rev, to: z.array(id).min(1, "Choose who should review it").max(30) });
export const DecideScriptSchema = z.object({ rev, decision: z.enum(["approved", "changes"]), note: z.string().trim().max(2000).default("") }).refine((d) => d.decision === "approved" || d.note, "Say what should change");
/** Asks Gemini for a draft of what's on screen; `ask` is what the writer wants different. Saves nothing. */
export const DraftScriptSchema = z.object({ parts: SaveScriptSchema.shape.parts, ask: z.string().trim().max(500).default("") });
const pref = z.string().trim().max(500).default("");
export const ScriptPrefsSchema = z.object({ tone: pref, language: pref, avoid: pref, naming: pref });

export const CreateContactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  companyId: id.optional(),
  title: z.string().trim().max(80).default(""),
  email: z.string().trim().toLowerCase().pipe(z.email()).optional(),
  phone: optionalText(20),
  handle: optionalText(80),
  city: z.string().trim().max(80).default(""),
  ownerId: id,
  source: ChannelSchema,
  business: BusinessSchema.optional(),
});
// null clears the email (contacts are matched by it, so it can't be saved as "").
export const UpdateContactSchema = patchOf(CreateContactSchema).extend({ email: z.string().trim().toLowerCase().pipe(z.email()).nullable().optional() });

export const CreateDealSchema = z.object({
  title: z.string().trim().min(1).max(160),
  companyId: id,
  contactId: id.optional(),
  stage: StageSchema.default("new"),
  valuePaise: paise,
  closeAt: iso,
  ownerId: id,
  channel: ChannelSchema,
  health: HealthSchema.default("ok"),
  nextStep: optionalText(240),
  position: z.number().int().nonnegative().optional(),
  business: BusinessSchema.optional(),
  /** Lead details from the client's brief. */
  service: optionalText(120),
  location: optionalText(120),
  /** Wedding / event date (photography), YYYY-MM-DD. */
  eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date").optional(),
  requirements: optionalText(2000),
  /** When to follow up next; null clears it. */
  nextFollowUpAt: iso.nullable().optional(),
  /** The date of the enquiry, when it came in before it was entered (defaults to now). Reports count leads by it. */
  createdAt: iso.optional(),
  /** A quotation made outside the CRM (a PDF on Drive, Canva…); null clears it. */
  quoteUrl: z.string().trim().url("Paste a full link, starting https://").max(2000).nullable().optional(),
});
export const UpdateDealSchema = patchOf(CreateDealSchema).extend({
  /** null clears them while the details are still being worked out. */
  eventDate: CreateDealSchema.shape.eventDate.unwrap().nullable().optional(),
  contactId: id.nullable().optional(),
  lostReason: optionalText(240),
  wonAt: iso.optional(),
});

/** Issued invoices are immutable — corrections go through a credit note, so there is no update schema. */
export const CreditNoteSchema = z.object({
  /** Taxable value to credit, before GST; GST is added at the invoice's rate. */
  amountPaise: z.number().int().positive("Enter an amount above ₹0"),
  reason: z.string().trim().min(1, "Say why the credit is being given").max(200),
});

export const CreateInvoiceSchema = z.object({
  companyId: id,
  dealId: id.optional(),
  issuedAt: iso.optional(),
  dueAt: iso,
  supply: z.enum(["intra", "inter"]),
  /** Which business the work was for; taken from the deal when there is one. One legal entity and series either way. */
  business: BusinessSchema.optional(),
  /** A GST tax invoice (default) or a cash bill without GST, numbered in its own series. Fixed once created. */
  kind: z.enum(["tax", "cash"]).optional(),
  lines: z
    .array(z.object({ desc: z.string().trim().min(1).max(240), sac: z.string().trim().regex(/^\d{4,8}$/), qty: z.number().positive(), ratePaise: paise }))
    .min(1)
    .max(100),
  /** The stages of the deal's payment plan this invoice bills; they're marked invoiced, so nobody bills them again. */
  stageIds: z.array(id).max(36).optional(),
});
/** A draft can change everything except who it's for and when it was issued (its number belongs to that year). */
export const UpdateDraftInvoiceSchema = patchOf(CreateInvoiceSchema.pick({ dealId: true, dueAt: true, supply: true, lines: true }));

/** A payment, and the TDS the client deducted from it (income tax they pay on our behalf; it settles the invoice). */
export const RecordPaymentSchema = z
  .object({ amountPaise: paise, tdsPaise: paise.optional(), at: iso.optional() })
  .refine((p) => p.amountPaise + (p.tdsPaise ?? 0) > 0, "Amount must be positive");

/* ---------- Workspace (Settings → Workspace) ---------- */
/** Blank is allowed ("not set yet"); anything else must match `schema`. */
const optionalField = <T extends z.ZodType<string, string>>(schema: T) => z.string().trim().pipe(z.union([z.literal(""), schema])).default("");

export const WorkspaceSchema = z.object({
  studioName: z.string().trim().min(1, "Add the studio's name").max(80),
  /** Seller details printed on tax invoices. */
  legalName: z.string().trim().max(120).default(""),
  gstin: optionalField(
    z.string().toUpperCase().regex(GSTIN_RE, "That isn't a valid GSTIN (15 characters, e.g. 29ABCDE1234F1Z5)").refine((v) => !!gstState(v), "Unknown GST state code"),
  ),
  address: z.string().trim().max(300).default(""),
  /** Connections used by the integrations. */
  googleDomain: optionalField(z.string().toLowerCase().regex(/^([a-z0-9-]+\.)+[a-z]{2,}$/, "Enter a domain like theoysterstudios.com")),
  enquiryEmail: optionalField(z.string().toLowerCase().pipe(z.email("Enter a full email address"))),
  /** The studio Google account that books meetings made in the CRM; each person sees only the meetings they're in. */
  meetingEmail: optionalField(z.string().toLowerCase().pipe(z.email("Enter a full email address"))),
  instagramHandle: optionalField(z.string().regex(/^@?[A-Za-z0-9._]{1,30}$/, "Instagram usernames use letters, numbers, . and _").transform((v) => (v.startsWith("@") ? v : `@${v}`))),
  whatsappNumber: optionalField(z.string().transform((v) => v.replace(/[\s-]/g, "")).pipe(z.string().regex(/^\+\d{10,15}$/, "Use international format, e.g. +91 98765 43210"))),
  /** Off: Members see only their own deals (and those deals' tasks, activity and invoices). Admins and Managers always see everything. */
  membersSeeAllDeals: z.boolean().default(true),
  /** Minutes a lead's message may wait before the assignee and owners are alerted. */
  replyTargetMinutes: z.number().int().min(5).max(1440).default(30),
});
export type Workspace = z.output<typeof WorkspaceSchema>;

/* ---------- Tasks and activity ---------- */
export const CreateTaskSchema = z.object({
  title: z.string().trim().min(1, "Add a task title").max(200),
  dueAt: iso,
  assigneeId: id,
  dealId: id.optional(),
  companyId: id.optional(),
  /** Create a Google Calendar reminder at the due time (once Calendar is connected). */
  remind: z.boolean().default(false),
  business: BusinessSchema.optional(),
  /** Project work: which project, how urgent, when it starts, where it is, and whether the client must approve. */
  projectId: id.optional(),
  priority: z.enum(PRIORITIES).default("normal"),
  startAt: iso.optional(),
  status: z.enum(TASK_STATUSES).default("todo"),
  approval: z.enum(APPROVALS).default("none"),
  links: z.array(z.object({ label: z.string().trim().min(1).max(80), url: z.string().trim().url().max(2000) })).max(20).default([]),
});
export const UpdateTaskSchema = patchOf(CreateTaskSchema).extend({
  done: z.boolean().optional(),
  doneAt: iso.nullable().optional(),
  /** null clears them: no start date, or moved to another client (or to none). */
  startAt: iso.nullable().optional(),
  dealId: id.nullable().optional(),
  companyId: id.nullable().optional(),
  business: BusinessSchema.nullable().optional(),
});

export const ACTIVITY_TYPES = ["stage", "email", "call", "meeting", "note", "task", "lead", "won", "invoice"] as const;
/** Who and when are set by the API from the signed-in person, never taken from the request. */
export const CreateActivitySchema = z.object({
  type: z.enum(ACTIVITY_TYPES),
  dealId: id.optional(),
  companyId: id.optional(),
  text: z.string().trim().min(1).max(300),
  body: optionalText(5000),
});

/* ---------- Lead routing ---------- */
export const RoutingRuleSchema = z
  .object({
    id: id,
    channel: ChannelSchema.optional(),
    city: z.string().trim().min(1).max(80).optional(),
    minPaise: z.number().int().positive().optional(),
    ownerId: id,
  })
  .refine((r) => r.channel || r.city || r.minPaise, "A rule needs at least one condition");
export const RoutingSchema = z.object({ rules: z.array(RoutingRuleSchema).max(50) });

/* ---------- Import (CSV rows, already mapped to field names) ---------- */
export const ImportRequestSchema = z.object({ rows: z.array(z.record(z.string(), z.unknown())).min(1).max(2000) });
/** A contact row may name its company instead of pointing at an id; the API finds or creates it. */
export const ImportContactRowSchema = CreateContactSchema.omit({ companyId: true }).extend({ companyName: z.string().trim().max(120).optional() });

/* ---------- Integration setup (Settings → Integration setup, admins) ---------- */
export const SetupProgressSchema = z.object({ done: z.array(z.string().trim().min(1).max(40)).max(100) });
/** Keys the client pastes in. Blank = leave as is; secrets are write-only (the API never returns them). */
export const IntegrationKeysSchema = z.object({
  googleClientId: optionalField(z.string().regex(/^[\w.-]+\.apps\.googleusercontent\.com$/, "A Google Client ID ends in .apps.googleusercontent.com")),
  googleClientSecret: z.string().trim().max(200).default(""),
  instagramAppId: optionalField(z.string().regex(/^\d{6,25}$/, "An Instagram App ID is a long number")),
  instagramAppSecret: optionalField(z.string().regex(/^[a-f0-9]{32}$/i, "An Instagram App secret is 32 letters and numbers")),
  metaAppSecret: optionalField(z.string().regex(/^[a-f0-9]{32}$/i, "A Meta App secret is 32 letters and numbers")),
  geminiKey: optionalField(z.string().regex(/^[\w.-]{20,200}$/, "Paste the whole Gemini key, without spaces")),
  razorpayKeyId: optionalField(z.string().regex(/^rzp_(test|live)_[A-Za-z0-9]{8,32}$/, "A Razorpay Key ID starts rzp_live_ (or rzp_test_)")),
  razorpayKeySecret: optionalField(z.string().regex(/^[A-Za-z0-9]{16,64}$/, "A Razorpay Key secret is letters and numbers")),
  razorpayWebhookSecret: optionalField(z.string().min(8, "Use at least 8 characters").max(200)),
  whatsappPhoneNumberId: optionalField(z.string().regex(/^\d{8,25}$/, "The Phone number ID is a long number (not the phone number itself)")),
  whatsappMarketingPhoneNumberId: optionalField(z.string().regex(/^\d{8,25}$/, "The Phone number ID is a long number (not the phone number itself)")),
  whatsappToken: optionalField(z.string().regex(/^EA[A-Za-z0-9]{40,}$/, "A WhatsApp access token starts with EA")),
  whatsappReminderTemplate: optionalField(z.string().regex(/^[a-z0-9_]{1,100}$/, "Template names are lowercase letters, numbers and _")),
  whatsappTemplateLanguage: optionalField(z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "A language code like en or en_US")),
});

export const UpdateConversationSchema = z.object({
  unread: z.boolean().optional(),
  business: BusinessSchema.nullable().optional(),
  assigneeId: id.nullable().optional(),
  dealId: id.nullable().optional(),
  contactId: id.nullable().optional(),
  leadStatus: z.enum(LEAD_STATUSES).nullable().optional(),
});

/* ---------- Pipelines (Settings → Pipelines & stages, admins) ---------- */
export const PipelineStageSchema = z.object({
  id: StageSchema,
  label: z.string().trim().min(1, "Every stage needs a name").max(40),
  kind: z.enum(["open", "won", "lost"]),
  probability: z.number().min(0).max(1),
});
export const PipelineSchema = z
  .array(PipelineStageSchema)
  .min(3)
  .max(20)
  .refine((st) => new Set(st.map((s) => s.id)).size === st.length, "Two stages share an id")
  .refine((st) => st.filter((s) => s.kind === "won").length === 1 && st.filter((s) => s.kind === "lost").length === 1, "Keep exactly one Confirmed (won) and one Lost stage")
  // Their ids are fixed ("won", "lost") so "is this deal still open?" never needs the pipeline; only their names change.
  .refine((st) => st.every((s) => (s.kind === "won" ? s.id === "won" : s.kind === "lost" ? s.id === "lost" : s.id !== "won" && s.id !== "lost")), "The Confirmed and Lost stages keep their ids")
  .refine((st) => st.some((s) => s.kind === "open"), "Keep at least one open stage");
export const PipelinesSchema = z.object({ photography: PipelineSchema, marketing: PipelineSchema });

/* ---------- Projects ---------- */
const link = z.object({
  label: z.string().trim().min(1, "Name the link").max(80),
  url: z.string().trim().url("Enter a full web address, starting https://").max(2000),
  /** Shown to the client in their portal (contracts, shot lists, galleries); internal files stay off. */
  client: z.boolean().optional(),
});
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date");
const smallId = z.string().trim().min(1).max(40);

const MAX_COLUMNS = 12;
const crewNames = z.array(z.string().trim().min(1).max(60)).max(20).optional();
const crewCount = z.number().int().min(0).max(20).optional();
/** A function (haldi, wedding, reception…) and who covers it: photo and video crew by name, add-ons, duration. */
export const ProjectEventSchema = z.object({
  id: smallId,
  name: z.string().trim().min(1).max(80),
  date: day.optional(),
  venue: optionalText(160),
  duration: optionalText(60),
  photo: crewCount,
  photoCrew: crewNames,
  video: crewCount,
  videoCrew: crewNames,
  addOns: optionalText(200),
  /** Values for the studio's own columns, by column id. */
  extra: z.record(smallId, z.string().trim().max(200)).refine((o) => Object.keys(o).length <= MAX_COLUMNS, "Too many columns").optional(),
});
/** Someone on a project: a team member (who can sign in) or an outside freelancer, with what they're paid for it. */
export const CrewSchema = z
  .object({ memberId: id.optional(), freelancerId: id.optional(), role: z.string().trim().min(1).max(60), feePaise: z.number().int().nonnegative().optional() })
  .refine((c) => !!c.memberId !== !!c.freelancerId, "Pick a team member or a freelancer");
export const DeliverableSchema = z.object({
  id: smallId,
  name: z.string().trim().min(1).max(120),
  dueDate: day.optional(),
  status: z.enum(DELIVERABLE_STATUSES).default("pending"),
  url: z.string().trim().url().max(2000).optional(),
});

export const CreateProjectSchema = z.object({
  name: z.string().trim().min(1, "Name the project").max(160),
  business: BusinessSchema,
  companyId: id,
  dealId: id.optional(),
  status: z.enum(PROJECT_STATUSES).default("active"),
  managerId: id.optional(),
  startDate: day.optional(),
  dueDate: day.optional(),
  events: z.array(ProjectEventSchema).max(30).default([]),
  crew: z.array(CrewSchema).max(40).default([]),
  deliverables: z.array(DeliverableSchema).max(40).default([]),
  /** Marketing: monthly retainer and the content calendar (e.g. a Notion link). */
  retainerPaise: z.number().int().nonnegative().optional(),
  calendarUrl: z.string().trim().url().max(2000).optional(),
  notes: optionalText(4000),
  links: z.array(link).max(50).default([]),
  /** Marketing: campaign details — objectives, platforms, budgets, dates. */
  campaign: optionalText(4000),
  /** Weddings: expected guests, and the day the couple finished choosing their photos (delivery follows in 3–5 weeks). */
  guests: z.number().int().min(0).max(100000).optional(),
  selectionDate: day.optional(),
});
export const UpdateProjectSchema = patchOf(CreateProjectSchema);
export const ClientUpdateSchema = z.object({ body: z.string().trim().min(1, "Write the update").max(2000) });
/** A website enquiry (public form): what a visitor types, plus an empty honeypot field bots tend to fill. */
export const EnquirySchema = z.object({
  name: z.string().trim().min(2, "Your name, please").max(80),
  email: z.string().trim().toLowerCase().email("Check the email address").max(120).optional(),
  phone: z.string().trim().regex(/^[+\d][\d\s-]{7,18}$/, "Check the phone number").optional(),
  business: BusinessSchema.optional(),
  service: optionalText(120),
  eventDate: day.optional(),
  location: optionalText(120),
  budget: optionalText(60),
  message: z.string().trim().min(5, "Tell us a little about what you need").max(2000),
  website: z.string().max(0).optional(),
}).refine((x) => x.email || x.phone, { message: "Leave an email or a phone number so we can reply", path: ["email"] });

/** One of a person's own sticky notes. */
export const NoteSchema = z.object({ text: z.string().trim().min(1, "Write the note").max(2000), color: z.enum(NOTE_COLORS).default("yellow"), pinned: z.boolean().default(false) });
export const UpdateNoteSchema = patchOf(NoteSchema);
export const TaskCommentSchema = z.object({ body: z.string().trim().min(1, "Write a comment").max(2000) });

const TemplateSchema = z.object({
  tasks: z.array(z.object({ title: z.string().trim().min(1).max(160), from: z.enum(["event", "confirmed"]), days: z.number().int().min(-365).max(365), priority: z.enum(PRIORITIES), approval: z.boolean().optional(), role: z.enum(ROLES).optional() })).max(60),
  deliverables: z.array(z.object({ name: z.string().trim().min(1).max(120), from: z.enum(["event", "confirmed"]), days: z.number().int().min(-365).max(365) })).max(30),
  columns: z.array(z.object({ id: smallId, label: z.string().trim().min(1, "Name the column").max(40) })).max(MAX_COLUMNS).optional(),
});
export const TemplatesSchema = z.object({ photography: TemplateSchema, marketing: TemplateSchema });

/* ---------- Finance ---------- */
const money = z.number().int().nonnegative();
const plan = z
  .array(z.object({ label: z.string().trim().min(1).max(80), percent: z.number().min(0).max(100), from: z.enum(["event", "confirmed"]), days: z.number().int().min(-365).max(730) }))
  .min(1)
  .max(12)
  .refine((steps) => Math.abs(steps.reduce((a, x) => a + x.percent, 0) - 100) < 0.01, "The stages must add up to 100%");
export const FinanceSettingsSchema = z.object({
  packages: z
    .array(z.object({ id: smallId, business: BusinessSchema, name: z.string().trim().min(1).max(120), description: optionalText(400), pricePaise: money, monthly: z.boolean().optional(), addOn: z.boolean().optional() }))
    .max(200),
  plans: z.object({ photography: plan, marketing: plan }),
  terms: z.object({ photography: z.string().trim().max(6000), marketing: z.string().trim().max(6000) }),
});

export const ScheduleItemSchema = z.object({ id: smallId, label: z.string().trim().min(1).max(120), amountPaise: money, dueDate: day.optional(), invoiceId: id.optional() });
/** Something the client added after confirming (extra hours, travel, a website), before GST; part of the deal's value. */
export const ExtraSchema = z.object({ id: smallId, name: z.string().trim().min(1, "Name the service").max(120), amountPaise: money.positive("Add the amount"), date: day });
export const ExtrasSchema = z.object({ extras: z.array(ExtraSchema).max(50) });
export const ScheduleSchema = z.object({ schedule: z.array(ScheduleItemSchema).max(36) });

/** `monthly`: a retainer. Its quantity is the months this quotation bills; accepting sets the client's Subscription after those. */
const quoteLine = z.object({ desc: z.string().trim().min(1).max(400), sac: z.string().trim().regex(/^\d{4,8}$/), qty: z.number().positive(), ratePaise: money, monthly: z.boolean().optional() });
export const CreateQuoteSchema = z.object({
  companyId: id,
  dealId: id.optional(),
  ownerId: id,
  business: BusinessSchema,
  validUntil: day,
  supply: z.enum(["intra", "inter"]).default("intra"),
  lines: z.array(quoteLine).max(60).default([]),
  terms: z.string().trim().max(6000).default(""),
  schedule: z.array(ScheduleItemSchema).max(36).default([]),
  status: z.enum(["draft", "sent", "accepted", "declined"]).default("draft"),
});
export const UpdateQuoteSchema = patchOf(CreateQuoteSchema);

export const CreateExpenseSchema = z.object({
  date: day,
  business: BusinessSchema.optional(),
  category: z.enum(EXPENSE_CATEGORIES),
  description: z.string().trim().min(1, "Say what it was for").max(240),
  vendor: optionalText(120),
  /** Before GST; the GST paid (input credit) is kept separately. */
  amountPaise: z.number().int().positive("Enter an amount above ₹0"),
  gstPaise: money.default(0),
  projectId: id.optional(),
  /** The client it was spent for, when there is one (taken from the project when not chosen). */
  companyId: id.optional(),
  /** A payment to a freelancer, or a team member's salary for a month ("2026-10"). */
  freelancerId: id.optional(),
  memberId: id.optional(),
  salaryMonth: z.string().regex(/^\d{4}-\d{2}$/).optional(),
  receiptUrl: z.string().trim().url("Enter a full web address, starting https://").max(2000).optional(),
});
/** null takes an expense off its project (it stays with the client). */
export const UpdateExpenseSchema = patchOf(CreateExpenseSchema).extend({ projectId: id.nullable().optional() });

/* ---------- Freelancers and salaries ---------- */
export const ID_TYPES = ["Aadhaar", "PAN", "Driving licence", "Voter ID", "Passport", "Other"] as const;
export const CreateFreelancerSchema = z.object({
  name: z.string().trim().min(1, "Add their name").max(80),
  phone: optionalText(20),
  /** What they do: Photographer, Cinematographer, Editor, Drone… */
  skill: optionalText(60),
  idType: z.enum(ID_TYPES).optional(),
  idNumber: z.string().trim().max(30).optional(),
  notes: optionalText(1000),
  /** A salaried employee without a CRM login (kept with freelancers so they can be on a project's team). */
  employee: z.boolean().optional(),
});
export const UpdateFreelancerSchema = patchOf(CreateFreelancerSchema);
/**
 * KYC details of a freelancer or team member (owners and Finance only). Aadhaar keeps just the last 4 digits:
 * UIDAI rules don't let a business store full Aadhaar numbers — upload the masked Aadhaar from DigiLocker instead.
 */
const blankable = <T extends z.ZodTypeAny>(t: T) => z.union([t, z.literal("")]).optional();
export const StaffDetailsSchema = z.object({
  pan: blankable(z.string().trim().toUpperCase().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, "PAN looks like ABCDE1234F")),
  aadhaarLast4: blankable(z.string().trim().regex(/^\d{4}$/, "Only the last 4 digits of the Aadhaar")),
  passportNumber: blankable(z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,12}$/, "Check the passport number")),
  passportExpiry: blankable(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date")),
  bankHolder: blankable(z.string().trim().max(80)),
  bankAccount: blankable(z.string().trim().regex(/^\d{9,18}$/, "Account numbers are 9 to 18 digits")),
  bankIfsc: blankable(z.string().trim().toUpperCase().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, "IFSC looks like HDFC0001234")),
  bankName: blankable(z.string().trim().max(80)),
  upiId: blankable(z.string().trim().regex(/^[\w.-]{2,256}@[a-zA-Z]{2,64}$/, "UPI IDs look like name@okhdfcbank")),
});
export const STAFF_DOC_KINDS = ["PAN card", "Aadhaar (masked)", "Passport", "Bank proof", "Other"] as const;
export const StaffFileSchema = z.object({
  kind: z.enum(STAFF_DOC_KINDS),
  name: z.string().trim().min(1).max(120),
  /** The file, base64 (PDF, JPEG, PNG or WebP, up to 5 MB). */
  data: z.string().min(1).max(7_000_000),
});

/** A file for a "Files & media" column of a content post; the same kinds and size as staff documents. */
export const ContentFileSchema = StaffFileSchema.extend({ kind: z.string().trim().min(1).max(40) });

/** A team member's monthly salary (owners and Finance only). */
export const SalarySchema = z.object({ monthlyPaise: z.number().int().nonnegative() });
