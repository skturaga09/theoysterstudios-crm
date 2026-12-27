import { DecideScriptSchema, DraftScriptSchema, SaveScriptSchema, ScriptCommentSchema, ScriptInputSchema, ScriptPrefsSchema, SendScriptSchema } from "@pinnacle/shared/schemas";
import { istDay, NEW_SCRIPT_PARTS, roleOf, SCRIPT_APPROVERS, SCRIPT_ROLES, type ScriptPart, type ScriptPrefs, type ScriptStatus } from "@pinnacle/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { MongoServerError, ObjectId, type Db, type Filter, type UpdateFilter } from "mongodb";
import type { Member } from "./auth";
import type { Doc } from "./db";
import { AI_DRAFTS_A_DAY, DraftError, draftScript, type GeminiKeys } from "./gemini";
import type { Fetch } from "./instagram";
import { notify } from "./notifications";

/** Names are kept with each entry, so the history still reads right after someone leaves. */
type By = { by: string; byName: string; at: string };
type Version = { n: number; parts: ScriptPart[]; sent: By; decision?: "approved" | "changes"; decided?: By };
/** One script per post, under the post's id. */
type Script = {
  _id: string;
  companyId: string;
  rev: number;
  status: ScriptStatus;
  parts: ScriptPart[];
  inputs: ({ id: string; text: string; links: string[]; givenBy: string; givenOn: string } & By)[];
  comments: ({ id: string; text: string } & By)[];
  versions: Version[];
  reviewers: string[];
  edited?: By;
  /** Who last asked Gemini for a draft: whoever approves should know, and check the facts. */
  ai?: By;
};

const same = (a: ScriptPart[], b?: ScriptPart[]) => JSON.stringify(a) === JSON.stringify(b);
const newId = () => new ObjectId().toHexString();

/**
 * Scripts for content posts. Admins, project managers and content strategists write them, take the client's input and
 * comment; only admins and project managers approve. Anyone else who sees the post (its editor, crew) gets the latest
 * approved script and nothing more. `visible` is the content calendar's own rule for who sees which posts.
 */
export function scriptRoutes(app: FastifyInstance, { db, visible, fetch: f, keys }: { db: Db; visible: (req: FastifyRequest) => Promise<Filter<Doc>>; fetch: Fetch; keys: () => Promise<GeminiKeys> }) {
  const scripts = db.collection<Script>("scripts");
  const content = db.collection<Doc>("content");
  const companies = db.collection<Doc>("companies");
  type Req = FastifyRequest<{ Params: { id: string } }>;

  const writes = (req: FastifyRequest) => SCRIPT_ROLES.includes(roleOf(req.member.role));
  const approves = (req: FastifyRequest) => SCRIPT_APPROVERS.includes(roleOf(req.member.role));
  const writersOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!writes(req)) return reply.code(403).send({ error: "Only admins, project managers and content strategists work on scripts" });
  };
  const by = (req: FastifyRequest): By => ({ by: req.member._id, byName: req.member.name, at: new Date().toISOString() });
  const postOf = async (req: Req) => content.findOne({ $and: [{ _id: req.params.id }, await visible(req)] });
  const blank = (post: Doc): Script => ({ _id: post._id, companyId: String(post.companyId), rev: 0, status: "draft", parts: NEW_SCRIPT_PARTS, inputs: [], comments: [], versions: [], reviewers: [] });
  const prefsOf = async (companyId: string) => ((await companies.findOne({ _id: companyId }, { projection: { scriptPrefs: 1 } }))?.scriptPrefs ?? {}) as ScriptPrefs;
  const out = ({ _id, ...s }: Script) => ({ id: _id, ...s });

  /** The post's script, made on its first use. */
  const open = async (post: Doc) => {
    const { _id, ...rest } = blank(post);
    try {
      await scripts.updateOne({ _id }, { $setOnInsert: rest }, { upsert: true });
    } catch (e) {
      if (!(e instanceof MongoServerError && e.code === 11000)) throw e; // someone else made it at the same moment
    }
    return (await scripts.findOne({ _id }))!;
  };
  /** Changes the copy the person was looking at; undefined when someone saved a newer one meanwhile. */
  const change = async (post: Doc, rev: number, update: UpdateFilter<Script>) => {
    const saved = await scripts.findOneAndUpdate({ _id: post._id, rev }, { ...update, $inc: { rev: 1 } }, { returnDocument: "after" });
    // The calendar and Post production show where the script stands without reading every script.
    if (saved) {
      const ok = saved.versions.findLast((v) => v.decision === "approved")?.n;
      await content.updateOne({ _id: post._id }, { $set: { scriptStatus: saved.status, ...(ok && { scriptOk: ok }) } });
    }
    return saved;
  };
  const stale = async (post: Doc, reply: FastifyReply) => {
    const e = (await scripts.findOne({ _id: post._id }))?.edited;
    return reply.code(409).send({ error: `${e?.byName ?? "Someone"} changed this script while you had it open` });
  };
  const tell = (req: FastifyRequest, post: Doc, to: (string | undefined)[], kind: "approval" | "comment", text: string) =>
    notify(db, to, { kind, text: `${req.member.name} ${text}`, link: `/scripts/${post._id}` }, req.member._id);
  const team = (s: Script) => [...s.reviewers, s.versions.at(-1)?.sent.by, s.edited?.by, ...s.comments.map((c) => c.by)];

  app.get<{ Querystring: { companyId?: string } }>("/scripts", { preHandler: writersOnly }, async (req) => {
    const ids = (await content.find({ $and: [{ companyId: String(req.query.companyId ?? "") }, await visible(req)] }, { projection: { _id: 1 } }).toArray()).map((c) => c._id);
    // For the month's PDF: the scripts themselves, without the client's input or the discussion.
    return (await scripts.find({ _id: { $in: ids } }).toArray()).map(({ inputs: _i, comments: _c, reviewers: _r, ...s }) => ({ ...s, id: s._id, _id: undefined }));
  });

  app.get<{ Params: { id: string } }>("/scripts/:id", async (req, reply) => {
    const post = await postOf(req);
    if (!post) return reply.code(404).send({ error: "Not found" });
    const s = (await scripts.findOne({ _id: post._id })) ?? blank(post);
    if (writes(req)) return { ...out(s), prefs: await prefsOf(s.companyId), canDraft: !!(await keys()).geminiKey };
    const ok = s.versions.findLast((v) => v.decision === "approved");
    if (!ok) return reply.code(404).send({ error: "This script isn't approved yet" });
    return { id: s._id, companyId: s.companyId, status: "approved", parts: ok.parts, versions: [ok], changing: s.status !== "approved" };
  });

  app.put<{ Params: { id: string } }>("/scripts/:id", { preHandler: writersOnly }, async (req, reply) => {
    const { rev, parts } = SaveScriptSchema.parse(req.body);
    const post = await postOf(req);
    if (!post) return reply.code(404).send({ error: "Not found" });
    const s = await open(post);
    if (s.rev === rev && same(parts, s.parts)) return out(s);
    // An approved script that changes has to be approved again; the approved copy stays with the editor until then.
    const saved = await change(post, rev, { $set: { parts, edited: by(req), ...(s.status === "approved" && { status: "draft" }) } });
    return saved ? out(saved) : stale(post, reply);
  });

  /** A draft from Gemini for the writer to use or not. Only who asked is kept. */
  app.post<{ Params: { id: string } }>("/scripts/:id/draft", { preHandler: writersOnly }, async (req, reply) => {
    const { parts, ask } = DraftScriptSchema.parse(req.body);
    const post = await postOf(req);
    if (!post) return reply.code(404).send({ error: "Not found" });
    const { geminiKey } = await keys();
    if (!geminiKey) return reply.code(409).send({ error: "Draft with AI isn't set up yet" });
    const s = await open(post);
    const used = await db.collection<{ _id: string; seq: number }>("counters").findOneAndUpdate({ _id: `ai:${istDay(new Date())}` }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: "after" });
    if (used!.seq > AI_DRAFTS_A_DAY) return reply.code(429).send({ error: `The studio has used today's ${AI_DRAFTS_A_DAY} AI drafts. Try again tomorrow.` });
    const client = await companies.findOne({ _id: s.companyId }, { projection: { name: 1 } });
    const approved = (await scripts.find({ companyId: s.companyId }).toArray())
      .filter((x) => x._id !== s._id)
      .flatMap((x) => x.versions.findLast((v) => v.decision === "approved") ?? [])
      .sort((a, b) => b.decided!.at.localeCompare(a.decided!.at));
    try {
      const draft = await draftScript(f, geminiKey, {
        client: String(client?.name ?? ""), title: String(post.title), type: String(post.type ?? ""), person: String(post.person ?? ""),
        prefs: await prefsOf(s.companyId), inputs: s.inputs, examples: approved.slice(0, 3).map((v) => v.parts), parts, ask,
      });
      const ai = by(req);
      await scripts.updateOne({ _id: s._id }, { $set: { ai } });
      return { ...draft, ai };
    } catch (e) {
      if (!(e instanceof DraftError)) throw e;
      return reply.code(502).send({ error: e.message });
    }
  });

  app.post<{ Params: { id: string } }>("/scripts/:id/send", { preHandler: writersOnly }, async (req, reply) => {
    const { rev, to } = SendScriptSchema.parse(req.body);
    const post = await postOf(req);
    if (!post) return reply.code(404).send({ error: "Not found" });
    const s = await open(post);
    if (!s.parts.some((p) => p.text)) return reply.code(422).send({ error: "Write the script first" });
    if (s.status === "approved") return reply.code(409).send({ error: "This script is already approved" });
    const people = [...new Set(to)];
    if ((await db.collection<Member>("members").countDocuments({ _id: { $in: people }, role: { $in: [...SCRIPT_ROLES] }, status: { $ne: "removed" } })) !== people.length)
      return reply.code(422).send({ error: "Choose admins, project managers or content strategists" });
    const saved = await change(post, rev, { $set: { status: "review", reviewers: people }, $push: { versions: { n: s.versions.length + 1, parts: s.parts, sent: by(req) } } });
    if (!saved) return stale(post, reply);
    await tell(req, post, people, "approval", `sent you a script to review: ${post.title}`);
    return out(saved);
  });

  app.post<{ Params: { id: string } }>("/scripts/:id/decide", { preHandler: writersOnly }, async (req, reply) => {
    if (!approves(req)) return reply.code(403).send({ error: "Only admins and project managers approve scripts" });
    const { rev, decision, note } = DecideScriptSchema.parse(req.body);
    const post = await postOf(req);
    if (!post) return reply.code(404).send({ error: "Not found" });
    const s = await open(post);
    if (!s.parts.some((p) => p.text)) return reply.code(422).send({ error: "Write the script first" });
    if (decision === "changes" && s.status !== "review") return reply.code(409).send({ error: "This script isn't in review" });
    if (s.status === "approved") return reply.code(409).send({ error: "This script is already approved" });
    const me = by(req);
    // Approving covers exactly the text on screen: if it changed since it was sent, that text becomes a version too.
    const last = s.versions.at(-1);
    const versions: Version[] = last && !last.decision && (decision === "changes" || same(last.parts, s.parts))
      ? [...s.versions.slice(0, -1), { ...last, decision, decided: me }]
      : [...s.versions, { n: s.versions.length + 1, parts: s.parts, sent: me, decision, decided: me }];
    const saved = await change(post, rev, { $set: { status: decision, versions }, ...(note && { $push: { comments: { id: newId(), text: note, ...me } } }) });
    if (!saved) return stale(post, reply);
    await tell(req, post, team(s), "approval", decision === "approved" ? `approved the script: ${post.title}` : `asked for changes to the script “${post.title}”: ${note.slice(0, 120)}`);
    if (decision === "approved" && post.editorId) await notify(db, [String(post.editorId)], { kind: "approval", text: `The script is approved: ${post.title}`, link: "/post" }, req.member._id);
    return out(saved);
  });

  app.post<{ Params: { id: string } }>("/scripts/:id/comments", { preHandler: writersOnly }, async (req, reply) => {
    const { text } = ScriptCommentSchema.parse(req.body);
    const post = await postOf(req);
    if (!post) return reply.code(404).send({ error: "Not found" });
    const s = await open(post);
    const saved = (await scripts.findOneAndUpdate({ _id: s._id }, { $push: { comments: { id: newId(), text, ...by(req) } } }, { returnDocument: "after" }))!;
    await tell(req, post, team(s), "comment", `commented on the script “${post.title}”: ${text.slice(0, 120)}`);
    return reply.code(201).send(out(saved));
  });

  app.post<{ Params: { id: string } }>("/scripts/:id/inputs", { preHandler: writersOnly }, async (req, reply) => {
    const input = ScriptInputSchema.parse(req.body);
    const post = await postOf(req);
    if (!post) return reply.code(404).send({ error: "Not found" });
    const s = await open(post);
    return reply.code(201).send(out((await scripts.findOneAndUpdate({ _id: s._id }, { $push: { inputs: { id: newId(), ...input, ...by(req) } } }, { returnDocument: "after" }))!));
  });
  app.delete<{ Params: { id: string; input: string } }>("/scripts/:id/inputs/:input", { preHandler: writersOnly }, async (req, reply) => {
    const post = await postOf(req);
    const note = post && (await scripts.findOne({ _id: post._id }))?.inputs.find((i) => i.id === req.params.input);
    if (!post || !note) return reply.code(404).send({ error: "Not found" });
    if (note.by !== req.member._id && !approves(req)) return reply.code(403).send({ error: "Only the person who added it, an admin or a project manager can delete it" });
    return out((await scripts.findOneAndUpdate({ _id: post._id }, { $pull: { inputs: { id: note.id } } }, { returnDocument: "after" }))!);
  });

  app.put<{ Params: { companyId: string } }>("/script-prefs/:companyId", { preHandler: writersOnly }, async (req, reply) => {
    const scriptPrefs = ScriptPrefsSchema.parse(req.body);
    const { matchedCount } = await companies.updateOne({ _id: req.params.companyId, ...(approves(req) ? {} : { business: "marketing" }) }, { $set: { scriptPrefs } });
    return matchedCount ? scriptPrefs : reply.code(404).send({ error: "Not found" });
  });
}
