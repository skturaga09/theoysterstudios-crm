/**
 * WhatsApp Cloud API on the studio's own Meta app and number: incoming messages become Inbox conversations
 * (routed like Instagram), replies go out within WhatsApp's 24-hour window, and payment reminders go out as an
 * approved template message (allowed any time).
 */
import type { Db } from "mongodb";
import { routeLead, type RoutingRule } from "@pinnacle/shared";
import { storeMessage, type Doc } from "./db";
import type { Fetch } from "./instagram";

/** Photography's number, plus Marketing's (Pinnacle) on the same Meta app and token when one is saved. */
export type WhatsAppKeys = { whatsappPhoneNumberId?: string; whatsappMarketingPhoneNumberId?: string; whatsappToken?: string; whatsappReminderTemplate?: string; whatsappTemplateLanguage?: string };
const GRAPH = "https://graph.facebook.com/v23.0";

/** Indian numbers saved without the country code get +91; everything else is digits only. */
export const waNumber = (phone: string) => {
  const d = phone.replace(/\D/g, "");
  return d.length === 10 ? `91${d}` : d;
};

type Value = {
  metadata?: { phone_number_id?: string };
  contacts?: { wa_id?: string; profile?: { name?: string } }[];
  messages?: { from?: string; id?: string; timestamp?: string; type?: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } } }[];
};
type Payload = { object?: string; entry?: { changes?: { field?: string; value?: Value }[] }[] };

export async function handleWhatsAppWebhook(db: Db, keys: WhatsAppKeys, payload: Payload) {
  if (payload.object !== "whatsapp_business_account") return { stored: 0 };
  let stored = 0;
  for (const change of payload.entry?.flatMap((e) => e.changes ?? []) ?? []) {
    const v = change.value;
    if (change.field !== "messages" || !v?.messages) continue;
    // Only our numbers; each one's messages become that business's leads.
    const numberId = v.metadata?.phone_number_id;
    const business = keys.whatsappMarketingPhoneNumberId && numberId === keys.whatsappMarketingPhoneNumberId ? "marketing" : !keys.whatsappPhoneNumberId || numberId === keys.whatsappPhoneNumberId ? "photography" : undefined;
    if (!business) continue;
    for (const m of v.messages) {
      if (!m.id || !m.from) continue;
      const at = new Date(Number(m.timestamp ?? Date.now() / 1000) * 1000).toISOString();
      const body = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? `[${m.type ?? "Message"} — open in WhatsApp]`;
      const message = { id: m.id, direction: "in", body, at };
      const from = m.from;
      // Someone writing to both numbers gets a chat per number; Photography keeps the plain number (older chats).
      const externalId = business === "marketing" ? `${numberId}:${from}` : from;
      const fresh = await storeMessage(db, `whatsapp:${m.id}`, { channel: "whatsapp", externalId }, message, { lastMessageAt: at, lastInboundAt: at, unread: true }, async () => {
        const name = v.contacts?.find((c) => c.wa_id === from)?.profile?.name;
        const rules = (await db.collection<{ _id: string; rules: RoutingRule[] }>("routing").findOne({ _id: "rules" }))?.rules ?? [];
        const active = new Set((await db.collection<Doc>("members").find({ status: { $ne: "removed" } }, { projection: { _id: 1 } }).toArray()).map((x) => x._id));
        const contact = await db.collection<Doc>("contacts").findOne({ phone: { $regex: `${from.slice(-10)}$` } });
        return {
          name: name || `+${from}`,
          handle: `+${from}`,
          city: "",
          unread: true,
          lastMessageAt: at,
          lastInboundAt: at,
          createdAt: at,
          business,
          ...(numberId && { waNumberId: numberId }),
          ...(contact && { contactId: contact._id }),
          assigneeId: routeLead(rules, { channel: "whatsapp" }, (id) => active.has(id)),
        };
      });
      if (!fresh) continue;
      stored++;
    }
  }
  if (stored) await db.collection<Doc>("integrations").updateOne({ _id: "whatsapp" }, { $set: { lastEventAt: new Date().toISOString() } }, { upsert: true });
  return { stored };
}

async function send(f: Fetch, keys: WhatsAppKeys, body: object) {
  const res = await f(`${GRAPH}/${keys.whatsappPhoneNumberId}/messages`, {
    method: "POST",
    headers: { authorization: `Bearer ${keys.whatsappToken}`, "content-type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", ...body }),
  });
  const out = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
  if (!res.ok || !out.messages?.[0]) {
    // 131047: outside the 24-hour window — only template messages can start a conversation.
    if (out.error?.code === 131047) throw new Error("It's been more than 24 hours since they last wrote — WhatsApp only allows approved template messages now");
    throw new Error(out.error?.message ?? `WhatsApp answered ${res.status}`);
  }
  return out.messages[0].id;
}

export const sendText = (f: Fetch, keys: WhatsAppKeys, to: string, text: string) => send(f, keys, { to: waNumber(to), type: "text", text: { body: text, preview_url: true } });

/** The keys to send from one of our numbers: the business's own, else Photography's (one Meta app, one token). */
export function waFrom(keys: WhatsAppKeys, numberId?: string): WhatsAppKeys | undefined {
  const id = numberId ?? keys.whatsappPhoneNumberId;
  if (!keys.whatsappToken || !id || ![keys.whatsappPhoneNumberId, keys.whatsappMarketingPhoneNumberId].includes(id)) return undefined;
  return { ...keys, whatsappPhoneNumberId: id };
}
export const waNumberFor = (keys: WhatsAppKeys, business?: unknown) => (business === "marketing" && keys.whatsappMarketingPhoneNumberId) || keys.whatsappPhoneNumberId;

/** The payment reminder template: Hello {{1}}, … {{2}}: {{3}} of {{4}} is due by {{5}}. */
export const sendReminder = (f: Fetch, keys: WhatsAppKeys, to: string, params: [string, string, string, string, string]) =>
  send(f, keys, {
    to: waNumber(to),
    type: "template",
    template: { name: keys.whatsappReminderTemplate || "payment_reminder", language: { code: keys.whatsappTemplateLanguage || "en" }, components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] },
  });
