/**
 * Instagram DMs through the client's own Meta app ("Instagram API with Instagram Login").
 * Sign-in uses the app's Instagram App ID / secret; webhooks are signed with an app secret (we accept either the
 * Instagram or the Meta app secret, since Meta's docs name both). Replies from the Inbox go out through the account the chat came in on.
 * Docs: developers.facebook.com/docs/instagram-platform (business-login, webhooks).
 */
import { copyRemotePhoto } from "./photos";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { routeLead, type Business, type RoutingRule } from "@pinnacle/shared";
import type { Db } from "mongodb";
import { storeMessage, type Doc } from "./db";

export const IG_SCOPES = "instagram_business_basic,instagram_business_manage_messages";
export type Fetch = typeof fetch;

/** The keys the client pastes in (Settings → Integrations → Instagram → Set up), plus our webhook verify token. */
export type SetupKeys = { instagramAppId?: string; instagramAppSecret?: string; metaAppSecret?: string; webhookVerifyToken?: string };

/** One connected account per business: TheOysterStudios for Photography (the original doc), Pinnacle for Marketing. */
export const IG_DOC: Record<Business, string> = { photography: "instagram", marketing: "instagram:marketing" };

/** A connected account. The access token is server-only — never returned by the API. */
export type InstagramIntegration = {
  _id: string;
  /** Unset on the original doc = Photography. Its DMs become this business's leads. */
  business?: Business;
  igUserId: string;
  username: string;
  accessToken: string;
  tokenExpiresAt: string;
  tokenIssuedAt: string;
  connectedAt: string;
  connectedBy: string;
  lastEventAt?: string;
  /** Why the last daily token renewal failed; cleared when one works. */
  refreshError?: string;
};

export const newVerifyToken = () => randomBytes(18).toString("base64url");

export function authorizeUrl(appId: string, redirectUri: string, state: string) {
  // No force_reauth: with it Instagram kept asking to log in again and never returned to the CRM. The callback
  // refuses the wrong account instead.
  const q = new URLSearchParams({ client_id: appId, redirect_uri: redirectUri, response_type: "code", scope: IG_SCOPES, state });
  return `https://www.instagram.com/oauth/authorize?${q}`;
}

const json = async (res: Response) => {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(String((body.error_message ?? (body.error as { message?: string } | undefined)?.message ?? `Instagram returned ${res.status}`)));
  return body;
};

/** Code → short-lived token → 60-day token, then the account's id and username. */
export async function exchangeCode(f: Fetch, keys: Required<Pick<SetupKeys, "instagramAppId" | "instagramAppSecret">>, redirectUri: string, code: string) {
  const short = await json(
    await f("https://api.instagram.com/oauth/access_token", {
      method: "POST",
      body: new URLSearchParams({ client_id: keys.instagramAppId, client_secret: keys.instagramAppSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code }),
    }),
  );
  const long = await json(
    await f(`https://graph.instagram.com/access_token?${new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: keys.instagramAppSecret, access_token: String(short.access_token) })}`),
  );
  const token = String(long.access_token);
  const me = await json(await f(`https://graph.instagram.com/me?${new URLSearchParams({ fields: "user_id,username", access_token: token })}`));
  return { token, expiresIn: Number(long.expires_in ?? 5_184_000), igUserId: String(me.user_id ?? short.user_id), username: String(me.username ?? "") };
}

/** Asks Meta to send this account's new messages to our webhook. */
export async function subscribeMessages(f: Fetch, token: string) {
  await json(await f(`https://graph.instagram.com/me/subscribed_apps?${new URLSearchParams({ subscribed_fields: "messages", access_token: token })}`, { method: "POST" }));
}

/** 60-day tokens must be refreshed (allowed once a day or less often) before they lapse; run daily for each account. */
export async function refreshToken(db: Db, f: Fetch, now = new Date()) {
  const col = db.collection<InstagramIntegration>("integrations");
  const out: Partial<Record<Business, string>> = {};
  for (const ig of await col.find({ _id: { $in: Object.values(IG_DOC) } }).toArray()) {
    const business = ig.business ?? "photography";
    const ageHours = (+now - +new Date(ig.tokenIssuedAt)) / 3_600_000;
    const daysLeft = (+new Date(ig.tokenExpiresAt) - +now) / 86_400_000;
    if (ageHours < 24 || daysLeft > 30) {
      out[business] = "not-due";
      continue;
    }
    try {
      const res = await json(await f(`https://graph.instagram.com/refresh_access_token?${new URLSearchParams({ grant_type: "ig_refresh_token", access_token: ig.accessToken })}`));
      await col.updateOne(
        { _id: ig._id },
        { $set: { accessToken: String(res.access_token), tokenIssuedAt: now.toISOString(), tokenExpiresAt: new Date(+now + Number(res.expires_in ?? 5_184_000) * 1000).toISOString() }, $unset: { refreshError: "" } },
      );
      out[business] = "refreshed";
    } catch (e) {
      // One account failing mustn't stop the other renewing; the Integrations page shows the reason.
      await col.updateOne({ _id: ig._id }, { $set: { refreshError: (e as Error).message } });
      out[business] = `failed: ${(e as Error).message}`;
    }
  }
  return Object.keys(out).length ? out : "not-connected";
}

/** `X-Hub-Signature-256: sha256=<hex>` over the raw body, checked against each saved secret in constant time. */
export function validSignature(rawBody: string | Buffer | undefined, header: string | undefined, secrets: (string | undefined)[]) {
  if (!rawBody || !header?.startsWith("sha256=")) return false;
  const given = Buffer.from(header.slice(7), "hex");
  return secrets.some((secret) => {
    if (!secret) return false;
    const expected = createHmac("sha256", secret).update(rawBody).digest();
    return expected.length === given.length && timingSafeEqual(expected, given);
  });
}

type MessagingEvent = {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: { mid?: string; text?: string; is_echo?: boolean; is_deleted?: boolean; attachments?: unknown[] };
};
type WebhookPayload = { object?: string; entry?: { id?: string; time?: number; messaging?: MessagingEvent[] }[] };

/**
 * Turns Instagram message events into Inbox conversations. A first message from someone opens a conversation,
 * owned by whoever lead routing picks; later messages join it. Each message is stored once even if Meta
 * delivers it twice. Messages the studio sends from Instagram itself (echoes) are kept as outgoing.
 */
export async function handleWebhook(db: Db, f: Fetch, payload: WebhookPayload) {
  if (payload.object !== "instagram") return { stored: 0 };
  const integrations = db.collection<InstagramIntegration>("integrations");
  const accounts = await integrations.find({ _id: { $in: Object.values(IG_DOC) } }).toArray();
  const heard = new Set<string>();
  let stored = 0;

  for (const entry of payload.entry ?? []) {
    const ig = accounts.find((a) => a.igUserId === entry.id); // only connected accounts
    if (!ig) continue;
    for (const ev of entry.messaging ?? []) {
      const m = ev.message;
      if (!m?.mid || m.is_deleted) continue;
      const outgoing = !!m.is_echo;
      const person = outgoing ? ev.recipient?.id : ev.sender?.id;
      if (!person) continue;
      const at = new Date(ev.timestamp ?? Date.now()).toISOString();
      const message = { id: m.mid, direction: outgoing ? "out" : "in", body: m.text ?? (m.attachments?.length ? "[Photo, video or attachment — open in Instagram]" : ""), at };
      const fresh = await storeMessage(db, `instagram:${m.mid}`, { channel: "instagram", externalId: person }, message, { lastMessageAt: at, ...(!outgoing && { unread: true, lastInboundAt: at }) }, async () => {
        const profile = await fetchProfile(f, ig.accessToken, person);
        // Their Instagram picture, kept as our own copy (Instagram's link expires) — it becomes the client card photo.
        const photo = profile.profilePic?.startsWith("https://") ? await copyRemotePhoto(db, f, profile.profilePic) : undefined;
        const rules = (await db.collection<{ _id: string; rules: RoutingRule[] }>("routing").findOne({ _id: "rules" }))?.rules ?? [];
        const active = new Set((await db.collection<Doc>("members").find({ status: { $ne: "removed" } }, { projection: { _id: 1 } }).toArray()).map((x) => x._id));
        return {
          name: profile.name || (profile.username ? `@${profile.username}` : "Instagram user"),
          handle: profile.username ? `@${profile.username}` : "",
          ...(photo && { photo }),
          city: "",
          unread: !outgoing,
          lastMessageAt: at,
          ...(!outgoing && { lastInboundAt: at }), // Instagram allows replies for 24 hours after this
          createdAt: at,
          business: ig.business ?? "photography",
          igAccount: { id: ig.igUserId, username: ig.username },
          assigneeId: routeLead(rules, { channel: "instagram" }, (id) => active.has(id)),
        };
      });
      if (!fresh) continue;
      heard.add(ig._id);
      stored++;
    }
  }
  if (heard.size) await integrations.updateMany({ _id: { $in: [...heard] } }, { $set: { lastEventAt: new Date().toISOString() } });
  return { stored };
}

/** Name and username of someone who messaged the account. Best effort: a failure leaves them unnamed. */
async function fetchProfile(f: Fetch, token: string, igsid: string): Promise<{ name?: string; username?: string; profilePic?: string }> {
  try {
    const res = await f(`https://graph.instagram.com/${encodeURIComponent(igsid)}?${new URLSearchParams({ fields: "name,username,profile_pic", access_token: token })}`);
    if (!res.ok) return {};
    const body = (await res.json()) as { name?: string; username?: string; profile_pic?: string };
    return { name: body.name, username: body.username, profilePic: body.profile_pic };
  } catch {
    return {};
  }
}

/** Replies to someone on Instagram (allowed within 24 hours of their last message). */
export async function sendInstagram(f: Fetch, token: string, igsid: string, text: string) {
  const res = await f("https://graph.instagram.com/v21.0/me/messages", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ recipient: { id: igsid }, message: { text } }),
  });
  const out = (await res.json().catch(() => ({}))) as { message_id?: string; error?: { message?: string } };
  if (!res.ok || !out.message_id) throw new Error(out.error?.message ?? `Instagram answered ${res.status}`);
  return out.message_id;
}
