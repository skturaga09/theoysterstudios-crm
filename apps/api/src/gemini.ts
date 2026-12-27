/**
 * "Draft with AI": Google Gemini writes a first draft of a script on the studio's own paid account (key in setup/keys).
 * Nothing it writes is saved here; the writer puts it in the script, or doesn't. Google is asked not to keep a copy.
 */
import { SCRIPT_PREFS, type ScriptPart, type ScriptPrefs } from "@pinnacle/shared";
import type { Fetch } from "./instagram";

export type GeminiKeys = { geminiKey?: string };
export const GEMINI_MODEL = "gemini-3.8-flash";
/** For the whole studio, so a stuck button or a leaked login can't run up the bill. */
export const AI_DRAFTS_A_DAY = 50;

/** A problem the writer can read as it is. */
export class DraftError extends Error {}

export type Brief = {
  client: string;
  title: string;
  type: string;
  person: string;
  prefs: ScriptPrefs;
  inputs: { text: string; givenBy: string }[];
  /** The client's own approved scripts, newest first. */
  examples: ScriptPart[][];
  /** What's on the writer's screen; empty parts are to be written. */
  parts: ScriptPart[];
  ask: string;
};

/** Notes are typed freely, so phone numbers and emails are taken out before anything leaves the CRM. */
export const withoutContacts = (s: string) => s.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]").replace(/\+?\d(?:[ ().-]{0,2}\d){9,}/g, "[phone]");

const RULES = `You write scripts for short social media videos and posts for clients of an Indian marketing agency. A person edits and approves everything you write.
- Follow the client's preferences exactly, above all the language, the words to avoid and how names appear.
- Use what the client asked for. The examples show their style; never copy sentences from them.
- Write words that are easy to say aloud. The hook is one or two short sentences.
- Never invent facts: no figures, prices, results, qualifications, patient stories or medical claims that aren't in the notes. Where something is missing, write [check: what is needed].
- For health topics promise no cure or result, and give no diagnosis or treatment advice beyond the notes.
- When there is a current script, change only what is asked and keep the rest.
- Give plain text without markdown. Write exactly the parts listed, by their id.`;

const written = (parts: ScriptPart[]) => parts.filter((p) => p.text).map((p) => `${p.label}: ${p.text}`).join("\n");

export function promptFor(b: Brief) {
  const prefs = (Object.keys(SCRIPT_PREFS) as (keyof typeof SCRIPT_PREFS)[]).filter((k) => b.prefs[k]).map((k) => `${SCRIPT_PREFS[k]}: ${b.prefs[k]}`);
  const notes = withoutContacts(
    [
      `Client: ${b.client}\nPost: ${b.title}\nType: ${b.type || "Video"}${b.person ? `\nOn camera: ${b.person}` : ""}`,
      prefs.length && `What this client always wants:\n${prefs.join("\n")}`,
      b.inputs.length && `What the client asked for on this post:\n${b.inputs.map((i) => `- ${i.givenBy ? `${i.givenBy}: ` : ""}${i.text}`).join("\n")}`,
      ...b.examples.map((e, i) => `Approved script ${i + 1}, for style only:\n${written(e).slice(0, 3000)}`),
      written(b.parts) && `Current script:\n${written(b.parts)}`,
      b.ask && `The writer asks: ${b.ask}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  return `${notes}\n\nParts to write:\n${b.parts.map((p) => `- id "${p.id}": ${p.label}`).join("\n")}`;
}

type Answer = { status?: string; steps?: { type?: string; content?: { type?: string; text?: string }[] }[]; error?: { code?: string | number; message?: string; details?: { reason?: string }[] } };

export async function draftScript(f: Fetch, key: string, brief: Brief) {
  const hook = brief.parts.some((p) => p.id === "hook");
  let res: Response;
  let body: Answer | Answer[] | undefined;
  try {
    res = await f("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      signal: AbortSignal.timeout(50_000), // the function itself stops at 60 s
      body: JSON.stringify({
        model: GEMINI_MODEL,
        store: false, // otherwise Google keeps the request and answer for 55 days
        system_instruction: RULES,
        input: promptFor(brief),
        generation_config: { thinking_level: "low", max_output_tokens: 12_000 },
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: {
            type: "object",
            properties: {
              parts: { type: "array", items: { type: "object", properties: { id: { type: "string", enum: brief.parts.map((p) => p.id) }, text: { type: "string" } }, required: ["id", "text"] } },
              ...(hook && { hooks: { type: "array", description: "Two other hooks, each a different idea", items: { type: "string" } } }),
            },
            required: ["parts", ...(hook ? ["hooks"] : [])],
          },
        },
      }),
    });
    body = (await res.json()) as Answer | Answer[];
  } catch (e) {
    console.error("gemini:", (e as Error).message);
    throw new DraftError("Gemini didn't answer in time. Try again in a minute.");
  }
  const answer = Array.isArray(body) ? body[0] : body; // some errors come wrapped in a list
  if (!res.ok || answer?.error) {
    const e = answer?.error;
    console.error("gemini:", res.status, e?.code, e?.message);
    if ([401, 403].includes(res.status) || e?.details?.some((d) => d.reason === "API_KEY_INVALID")) throw new DraftError("Google didn't accept the Gemini key. An admin can paste it again in Settings → Integrations.");
    if (res.status === 402) throw new DraftError("The Gemini account has no credit left. Ask an admin.");
    if (res.status === 429) throw new DraftError("Gemini has reached its limit for now. Try again later, or ask an admin to check the Gemini account's limit.");
    if (["safety", "prohibited_content", "content_blocked", "blocklist", "spii"].includes(String(e?.code))) throw new DraftError("Gemini won't write about this. Change the notes, or write it by hand.");
    throw new DraftError("Gemini couldn't write this just now. Try again in a minute.");
  }
  const text = (answer?.steps ?? []).filter((s) => s.type === "model_output").flatMap((s) => s.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
  try {
    if (answer?.status !== "completed") throw new Error(`status ${answer?.status}`);
    const out = JSON.parse(text) as { parts?: { id?: unknown; text?: unknown }[]; hooks?: unknown[] };
    const clean = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 10_000) : "");
    const parts = brief.parts.map((p) => ({ ...p, text: clean(out.parts?.find((x) => x.id === p.id)?.text) || p.text }));
    if (!out.parts?.some((x) => clean(x.text))) throw new Error("nothing written");
    return { parts, hooks: hook ? (out.hooks ?? []).map(clean).filter(Boolean).slice(0, 3) : [] };
  } catch (e) {
    console.error("gemini: unusable answer,", (e as Error).message);
    throw new DraftError("Gemini's answer was cut short. Try again.");
  }
}
