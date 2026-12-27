import { parseRupees, CHANNEL_LABEL, CHANNELS, DEFAULT_NOTIFICATION_PREFERENCES, formatCompact, gstState, parseCsv, toCsv, type Channel, type NotificationKind, type NotificationPreferences, type RoutingRule, BUSINESS_LABEL, BUSINESSES, type Business, type PipelineStage, type Pipelines } from "@pinnacle/shared";
import type { Workspace } from "@pinnacle/shared/schemas";
import { Button, ChannelChip, cn, confirmDialog, Input, Pill, Segmented, Select, toast, CHANNEL_ICON } from "@pinnacle/ui";
import { ArrowDown, ArrowRight, ArrowUp, Download, Plus, RefreshCw, Sparkles, Trash2, Unplug, Upload } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useSearchParams } from "react-router";
import { useEffect, useState, type ReactNode } from "react";
import { CHANNEL_STATUS, type ChannelStatus } from "../../data/seed";
import { IS_DEMO } from "../../lib/demo";
import { channelsFrom, type IntegrationStatus } from "../../data/sync";
import { GeminiSetup, GoogleAccounts, GoogleSetup, LeadAdsSetup, MetaSetup, RazorpaySetup, setupProgress, useSetupState, WhatsAppSetup } from "./setup";
import { leadOwners, defaultOwnerId, useCrm, useMe, useWorkspace } from "../../data/store";
import type { Company, Contact } from "../../data/types";
import { api, ApiError } from "../../lib/api";
import { fmtAgo } from "../../shell/sidebar";
import { SettingsHeader } from "./layout";
import razorpayIcon from "../../assets/integrations/razorpay-paymentspng.webp";
import { changesBetween, confirmChange } from "../../lib/confirm-change";

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-2 border-b border-line py-4 sm:grid-cols-[220px_minmax(0,1fr)] sm:gap-6">
      <div>
        <div className="t-dense font-medium">{label}</div>
        {hint && <div className="mt-0.5 fs-12 text-ink-3">{hint}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={cn("relative h-5 w-9 shrink-0 rounded-chip transition-colors duration-150", checked ? "bg-ink" : "bg-line-2")}
    >
      <motion.span
        className="absolute top-0.5 left-0.5 size-4 rounded-full bg-surface shadow-rest"
        animate={{ x: checked ? 16 : 0 }}
        transition={{ type: "spring", stiffness: 520, damping: 38 }}
      />
    </button>
  );
}

/* ---------- Workspace ---------- */
type WsField = Exclude<keyof Workspace, "membersSeeAllDeals" | "replyTargetMinutes">;
const WS_FIELDS: { key: WsField; label: string; hint: string; placeholder?: string; mono?: boolean; group: "studio" | "connections" }[] = [
  { key: "studioName", label: "Studio name", hint: "Shown in the sidebar and to your team.", group: "studio" },
  { key: "legalName", label: "Legal name", hint: "Printed on tax invoices.", placeholder: "The Oyster Studios LLP", group: "studio" },
  { key: "gstin", label: "GSTIN", hint: "Printed on invoices. Its state decides CGST + SGST or IGST.", placeholder: "29ABCDE1234F1Z5", mono: true, group: "studio" },
  { key: "address", label: "Registered address", hint: "Printed on tax invoices.", placeholder: "Street, city, PIN", group: "studio" },
  { key: "googleDomain", label: "Google Workspace domain", hint: "For Gmail and Calendar. Team addresses on this domain can be connected.", placeholder: "theoysterstudios.com", mono: true, group: "connections" },
  { key: "enquiryEmail", label: "Studio email", hint: "Shown to clients on the enquiry page, client portal and quotation signing page. New leads come from every Gmail account connected in Integrations, not from this.", placeholder: "enquiry@theoysterstudios.com", mono: true, group: "connections" },
  { key: "meetingEmail", label: "Meetings account", hint: "Studio Google account that books every Google Meet made in the CRM (connect it in Integrations). The person booking is invited, and each person sees only the meetings they're in.", placeholder: "hello@theoysterstudios.com", mono: true, group: "connections" },
  { key: "instagramHandle", label: "Instagram account", hint: "Business account whose DMs become leads.", placeholder: "@theoysterstudios", mono: true, group: "connections" },
  { key: "whatsappNumber", label: "WhatsApp Business number", hint: "With country code. Used once the WhatsApp API is set up.", placeholder: "+91 98765 43210", mono: true, group: "connections" },
];

export function WorkspaceRoute() {
  const saved = useWorkspace();
  const canEdit = useMe().role === "admin";
  const [form, setForm] = useState<Workspace>(saved);
  const [errors, setErrors] = useState<Partial<Record<WsField, string>>>({});
  const [busy, setBusy] = useState(false);
  const dirty = (Object.keys(form) as WsField[]).some((k) => form[k] !== saved[k]);
  const state = gstState(form.gstin.trim().toUpperCase());

  const field = (f: (typeof WS_FIELDS)[number]) => (
    <Row key={f.key} label={f.label} hint={f.key === "gstin" && state ? `${f.hint} Registered in ${state}.` : f.hint}>
      <Input
        id={`ws-${f.key}`}
        value={form[f.key]}
        placeholder={f.placeholder}
        readOnly={!canEdit}
        onChange={(e) => { setForm({ ...form, [f.key]: e.target.value }); setErrors({ ...errors, [f.key]: undefined }); }}
        aria-invalid={!!errors[f.key]}
        aria-describedby={errors[f.key] ? `ws-${f.key}-error` : undefined}
        className={f.mono ? "font-mono" : undefined}
      />
      {errors[f.key] && <p id={`ws-${f.key}-error`} role="alert" className="t-meta m-0 mt-1.5 text-risk">{errors[f.key]}</p>}
    </Row>
  );

  return (
    <>
      <SettingsHeader title="Workspace" body="How the studio appears on invoices, and the accounts the integrations connect to." />
      {!canEdit && <p className="t-dense mb-6 rounded-card bg-sunken px-4 py-3 text-ink-2">Only admins can change these details.</p>}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!(await confirmChange("Workspace", changesBetween(saved, form)))) return;
          setBusy(true);
          try {
            const next = await api<Workspace>("/workspace", { method: "PUT", body: form, confirmed: "asked" });
            useCrm.setState({ workspace: next });
            setForm(next); // show the cleaned-up values (e.g. "@" added, GSTIN upper-cased)
            setErrors({});
            toast("Workspace saved");
          } catch (err) {
            const issues = err instanceof ApiError ? (err.body as { issues?: { path: (string | number)[]; message: string }[] } | undefined)?.issues : undefined;
            if (issues?.length) setErrors(Object.fromEntries(issues.map((i) => [i.path[0], i.message])));
            else toast(`Couldn't save — ${(err as Error).message}`);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Row label="Logo" hint="Shown in the sidebar and on invoices"><img src="/logo.png" alt="Studio logo" className="h-16 w-auto object-contain" /></Row>
        {WS_FIELDS.filter((f) => f.group === "studio").map(field)}
        <Row label="Currency"><span className="t-dense font-mono">INR · ₹ · lakh / crore</span></Row>
        <Row label="Time zone"><span className="t-dense font-mono">Asia/Kolkata (IST, UTC+5:30)</span></Row>

        <h2 className="t-eyebrow m-0 mt-10 mb-1 text-ink-2">Access</h2>
        <Row label="Sales see everyone's leads" hint="Off: someone with the Sales role sees only the leads they own, with those leads' tasks, activity and invoices. Other roles see what their role allows.">
          <label className="t-dense inline-flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={form.membersSeeAllDeals} disabled={!canEdit} onChange={(e) => setForm({ ...form, membersSeeAllDeals: e.target.checked })} className="size-4 accent-[var(--ink)]" />
            {form.membersSeeAllDeals ? "Yes — Sales see every lead" : "No — Sales see only their own leads"}
          </label>
        </Row>

        <Row label="Reply target" hint="When a lead's message waits longer than this, whoever it's assigned to and the owners get an alert.">
          <label className="t-dense inline-flex items-center gap-2">
            <Input inputMode="numeric" value={form.replyTargetMinutes} disabled={!canEdit} onChange={(e) => setForm({ ...form, replyTargetMinutes: Math.min(1440, Number(e.target.value.replace(/\D/g, "")) || 0) })} className="h-8 w-20 text-right font-mono" />
            minutes
          </label>
        </Row>

        <h2 className="t-eyebrow m-0 mt-10 mb-1 text-ink-2">Connections</h2>
        <p className="t-dense m-0 mb-2 text-ink-3">The integrations read these. Changing one here doesn't connect anything yet.</p>
        {WS_FIELDS.filter((f) => f.group === "connections").map(field)}

        {canEdit && (
          <div className="flex justify-end gap-2 pt-4">
            {dirty && <Button type="button" variant="ghost" onClick={() => { setForm(saved); setErrors({}); }}>Discard</Button>}
            <Button type="submit" variant="ink" disabled={!dirty || busy}>{busy ? "Saving…" : "Save changes"}</Button>
          </div>
        )}
      </form>
    </>
  );
}

/* ---------- Pipelines ---------- */
export function PipelineSettingsRoute() {
  const saved = useCrm((s) => s.pipelines);
  const allDeals = useCrm.getState().deals; // counts cover both businesses whatever the view
  const canEdit = useMe().role === "admin";
  const view = useCrm((s) => s.businessView);
  const [business, setBusiness] = useState<Business>(view === "all" ? "photography" : view);
  const [draft, setDraft] = useState<Pipelines>(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const stages = draft[business];
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const inUse = (id: string) => allDeals.filter((d) => (d.business ?? "photography") === business && d.stage === id).length;
  const put = (next: PipelineStage[]) => {
    setDraft({ ...draft, [business]: next });
    setError(undefined);
  };
  const open = stages.filter((s) => s.kind === "open");
  const fixed = stages.filter((s) => s.kind !== "open");
  // Open stages in order, then Confirmed and Lost at the end.
  const setOpen = (next: PipelineStage[]) => put([...next, ...fixed]);
  const change = (id: string, patch: Partial<PipelineStage>) => put(stages.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  return (
    <>
      <SettingsHeader title="Pipelines & stages" body="Each business has its own stages. Probability drives the weighted forecast; Confirmed creates the client and marks the deal won." />
      <Segmented label="Business" value={business} onChange={(b) => setBusiness(b)} options={BUSINESSES.map((b) => ({ value: b, label: BUSINESS_LABEL[b] }))} className="mb-4" />
      {!canEdit && <p className="t-dense mb-4 rounded-card bg-sunken px-4 py-3 text-ink-2">Only admins can change the stages.</p>}
      <ol className="m-0 list-none p-0">
        {stages.map((s) => {
          const i = open.indexOf(s);
          const n = inUse(s.id);
          return (
            <li key={s.id} className="flex flex-wrap items-center gap-3 border-b border-line py-3">
              <span className="w-6 font-mono fs-11 text-ink-3">{s.kind === "open" ? i + 1 : s.kind === "won" ? "✓" : "—"}</span>
              <Input aria-label="Stage name" value={s.label} disabled={!canEdit} onChange={(e) => change(s.id, { label: e.target.value })} className="h-8 min-w-0 flex-1 basis-[160px]" />
              <span className="w-16 font-mono fs-11.5 text-ink-3">{n} {n === 1 ? "deal" : "deals"}</span>
              <label className="flex items-center gap-1.5">
                <span className="sr-only">Probability for {s.label}</span>
                <Input
                  inputMode="numeric"
                  value={Math.round(s.probability * 100)}
                  disabled={!canEdit || s.kind !== "open"}
                  onChange={(e) => change(s.id, { probability: Math.min(100, Math.max(0, Number(e.target.value.replace(/\D/g, "")) || 0)) / 100 })}
                  className="h-8 w-14 text-right font-mono"
                />
                <span className="font-mono fs-12 text-ink-3">%</span>
              </label>
              {canEdit && (
                <span className="flex w-[100px] justify-end">
                  {s.kind === "open" && (
                    <>
                      <Button size="icon-sm" variant="ghost" aria-label={`Move ${s.label} up`} disabled={i === 0} onClick={() => { const next = [...open]; [next[i - 1], next[i]] = [next[i]!, next[i - 1]!]; setOpen(next); }}><ArrowUp strokeWidth={1.5} /></Button>
                      <Button size="icon-sm" variant="ghost" aria-label={`Move ${s.label} down`} disabled={i === open.length - 1} onClick={() => { const next = [...open]; [next[i], next[i + 1]] = [next[i + 1]!, next[i]!]; setOpen(next); }}><ArrowDown strokeWidth={1.5} /></Button>
                      <Button size="icon-sm" variant="ghost" aria-label={`Remove ${s.label}`} title={n ? "Move its deals to another stage first" : undefined} disabled={!!n || open.length === 1} onClick={() => setOpen(open.filter((x) => x.id !== s.id))}><Trash2 strokeWidth={1.5} /></Button>
                    </>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {canEdit && (
        <>
          <Button size="sm" variant="ghost" className="mt-3" onClick={() => setOpen([...open, { id: `s${Date.now().toString(36)}`, label: "New stage", kind: "open", probability: 0.5 }])}>
            <Plus strokeWidth={1.5} /> Add stage
          </Button>
          {error && <p role="alert" className="t-meta mt-3 text-risk">{error}</p>}
          <div className="flex justify-end gap-2 pt-4">
            {dirty && <Button variant="ghost" onClick={() => { setDraft(saved); setError(undefined); }}>Discard</Button>}
            <Button
              variant="ink"
              disabled={!dirty || busy}
              onClick={async () => {
                if (Object.values(draft).some((list) => list.some((x) => !x.label.trim()))) return setError("Every stage needs a name.");
                if (!(await confirmChange("Pipeline stages", BUSINESSES.filter((b) => JSON.stringify(draft[b]) !== JSON.stringify(saved[b])).map((b) => ({ label: BUSINESS_LABEL[b] })), "The pipeline board changes for everyone."))) return;
                setBusy(true);
                try {
                  const next = IS_DEMO ? draft : await api<Pipelines>("/pipelines", { method: "PUT", body: draft, confirmed: "asked" });
                  useCrm.setState({ pipelines: next });
                  setDraft(next);
                  toast("Stages saved");
                } catch (e) {
                  setError((e as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Saving…" : "Save stages"}
            </Button>
          </div>
        </>
      )}
      <p className="t-meta mt-4 text-ink-3">Confirmed and Lost can be renamed but not removed. A stage can be removed once no deals are in it.</p>
    </>
  );
}

/* ---------- Integrations ---------- */
function IntegrationIcon({ channel }: { channel: Channel }) {
  const icon = CHANNEL_ICON[channel];
  if (!icon) return <ChannelChip channel={channel} className="h-9 min-w-9 fs-11" />;

  return (
    <span
      aria-hidden="true"
      className="inline-flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-control border border-line-2 bg-surface"
    >
      <img src={icon} alt="" className="size-6 object-contain" />
    </span>
  );
}

const ABOUT: Record<Channel, string> = {
  gmail: "New emails to enquiry@ and each connected inbox; first-time senders become leads. Read-only: the CRM never sends, deletes or changes mail.",
  calendar: "Meetings with known contacts appear on their deals. Bookings from new people through your appointment schedules become leads.",
  instagram: "DMs to your Instagram Business account arrive in Inbox as leads.",
  facebook: "New Lead Ads submissions arrive with their form fields.",
  whatsapp: "Messages to your WhatsApp Business number, once the WhatsApp Business API is set up.",
  web: "Enquiries from a form on your website.",
  referral: "",
  phone: "",
  google: "",
  event: "",
  other: "",
};
/** Which one-time setup a channel needs. Gmail and Calendar share the Google Workspace setup. */
const SETUP_FOR: Partial<Record<Channel, "google" | "meta" | "whatsapp" | "leadads">> = { gmail: "google", calendar: "google", instagram: "meta", whatsapp: "whatsapp", facebook: "leadads" };

export function IntegrationsRoute() {
  const isAdmin = useMe().role === "admin";
  const setup = useSetupState();
  const [params] = useSearchParams();
  // Which channel's setup steps are open; ?setup=google|meta opens the first channel that uses it.
  const [open, setOpen] = useState<Channel | "razorpay" | "gemini" | undefined>(() => {
    if (params.get("setup") === "razorpay") return "razorpay";
    return (Object.keys(SETUP_FOR) as Channel[]).find((c) => SETUP_FOR[c] === params.get("setup"));
  });
  // Demo: sample connections you can click around. Live: the real status of each channel.
  const [demoItems, setDemoItems] = useState<(ChannelStatus & { connected: boolean })[]>(CHANNEL_STATUS.map((c) => ({ ...c, connected: true })));
  const update = (ch: Channel, patch: Partial<ChannelStatus & { connected: boolean }>) => setDemoItems((xs) => xs.map((x) => (x.channel === ch ? { ...x, ...patch } : x)));
  const live = useCrm((s) => s.channels);
  const items = IS_DEMO
    ? demoItems
    : CHANNEL_STATUS.map((c) => {
        const l = live.find((x) => x.channel === c.channel);
        return l ? { ...l, connected: true } : { ...c, connected: false };
      });
  // Full status (connected Google accounts etc.); the sidebar's summary in the store is refreshed with it.
  const [status, setStatus] = useState<IntegrationStatus>();
  const refresh = async () => {
    if (IS_DEMO) return;
    const s = await api<IntegrationStatus>("/integrations").catch(() => undefined);
    if (!s) return;
    setStatus(s);
    useCrm.setState({ channels: channelsFrom(s) });
  };
  useEffect(() => void refresh(), [setup.keys]);
  // Coming back from Instagram sign-in: say how it went once.
  useEffect(() => {
    const result = params.get("instagram");
    const who = params.get("detail") ?? "That account";
    if (result === "connected") toast(`Connected ${params.get("detail") ?? "Instagram"} — new DMs will appear in Inbox`);
    else if (result === "cancelled") toast("Instagram sign-in was cancelled");
    // Instagram signs in whichever account the browser is on; these keep a business's DMs from being re-pointed.
    else if (result === "in-use") toast(`${who} is already connected for the other business. Sign out of Instagram (or use a private window), then sign in as the right account.`);
    else if (result === "wrong-account") toast(`${who} isn't the account connected for this business — nothing changed. To switch accounts, Disconnect it first.`);
    else if (result) {
      const why = params.get("detail");
      // The sign-in worked but Meta refused the account: it isn't allowed on the app yet, not a keys problem.
      const refused = why && /unsupported request|does not exist|permission/i.test(why);
      toast(
        refused
          ? `Instagram refused this account (Meta said: ${why}). Make sure it's a Business account, and that it's added as an Instagram Tester in the Meta app and has accepted the invite in Instagram → Settings → Apps and websites → Tester invites.`
          : why
            ? `Couldn't connect Instagram — Meta said: ${why}`
            : "Couldn't connect Instagram — check the three keys and the redirect URI, then try again",
      );
    }
    const google = params.get("google");
    if (google === "connected") toast(`Connected ${params.get("detail") ?? "Google"} — new emails and bookings will appear in Inbox`);
    else if (google === "cancelled") toast("Google sign-in was cancelled");
    else if (google) toast(`Couldn't connect Google — ${params.get("detail") ?? "check the setup steps and try again"}`);
  }, [params]);
  return (
    <>
      <SettingsHeader title="Integrations" body="Connect lead channels, online payments and project storage. Each service uses the studio's own Google, Meta or Razorpay account — open Set up on each." />
      <ul className="m-0 list-none p-0">
        {items.map((c) => {
          const kind = SETUP_FOR[c.channel];
          const p = kind && setupProgress(setup, kind);
          const expanded = open === c.channel;
          return (
            <li key={c.channel} className="border-b border-line py-5">
              <div className="flex flex-wrap items-start gap-4">
                <IntegrationIcon channel={c.channel} />
                <div className="min-w-0 flex-1 basis-[260px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="t-dense m-0 font-medium">{CHANNEL_LABEL[c.channel]}</h3>
                    {c.connected ? (
                      c.status === "ok" ? <Pill tone="ok" dot>Connected</Pill> : <Pill tone="warn" dot>Needs attention</Pill>
                    ) : p && p.done > 0 ? (
                      <Pill tone="new">Setting up · {p.done} of {p.total}</Pill>
                    ) : (
                      <Pill tone="mute">Not connected</Pill>
                    )}
                  </div>
                  <p className="t-meta m-0 mt-1 max-w-[60ch] text-ink-2">{ABOUT[c.channel]}</p>
                  {c.connected && (
                    <p className="m-0 mt-2 font-mono fs-11.5 text-ink-3">
                      {c.account} · {"waiting" in c && c.waiting ? `connected ${fmtAgo(c.lastEventMin)} · no messages received yet` : `last event ${fmtAgo(c.lastEventMin)}`}
                    </p>
                  )}
                  {c.connected && c.note && <p className="t-meta m-0 mt-2 rounded-control bg-warn-wash px-3 py-2 text-warn">{c.note}</p>}
                </div>
                <div className="flex gap-2">
                  {c.connected && !IS_DEMO && (kind === "google" || kind === "meta") ? (
                    (kind === "google" || isAdmin) && (
                      <Button size="sm" variant={c.status === "warn" ? "ink" : "outline"} aria-expanded={expanded} onClick={() => setOpen(expanded ? undefined : c.channel)}>
                        {expanded ? "Hide" : "Manage accounts"}
                      </Button>
                    )
                  ) : c.connected && (kind === "whatsapp" || kind === "leadads") ? (
                    isAdmin && <Button size="sm" variant="outline" aria-expanded={expanded} onClick={() => setOpen(expanded ? undefined : c.channel)}>{expanded ? "Hide" : "Manage"}</Button>
                  ) : c.connected ? (
                    <>
                      <Button size="sm" variant={c.status === "warn" ? "ink" : "outline"} onClick={() => { update(c.channel, { status: "ok", note: undefined, lastEventMin: 0 }); toast(`${CHANNEL_LABEL[c.channel]} re-authorised`); }}>
                        <RefreshCw strokeWidth={1.5} /> Re-authorise
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => { update(c.channel, { connected: false }); toast(`${CHANNEL_LABEL[c.channel]} disconnected`, { action: { label: "Undo", onClick: () => update(c.channel, { connected: true }) } }); }}>
                        <Unplug strokeWidth={1.5} /> Disconnect
                      </Button>
                    </>
                  ) : IS_DEMO ? (
                    <Button size="sm" variant="ink" onClick={() => { update(c.channel, { connected: true, status: "ok", lastEventMin: 0 }); toast(`${CHANNEL_LABEL[c.channel]} connected`); }}>Connect</Button>
                  ) : kind && (isAdmin || (kind === "google" && status?.google.ready)) ? (
                    <Button size="sm" variant={expanded ? "ghost" : "ink"} aria-expanded={expanded} onClick={() => setOpen(expanded ? undefined : c.channel)}>
                      {expanded ? "Hide" : isAdmin ? "Set up" : "Connect my account"}
                    </Button>
                  ) : (
                    <Button size="sm" disabled title={kind ? "Only admins can set this up" : "Planned for later"}>{kind ? "Admins only" : "Later"}</Button>
                  )}
                </div>
              </div>
              {expanded && kind === "google" && (isAdmin ? <GoogleSetup state={setup} status={status} onChanged={() => void refresh()} /> : <GoogleAccounts status={status} onChanged={() => void refresh()} />)}
              {expanded && kind === "meta" && <MetaSetup state={setup} accounts={status?.instagram.accounts ?? []} onChanged={() => void refresh()} />}
              {expanded && kind === "whatsapp" && <WhatsAppSetup state={setup} connected={c.connected} />}
              {expanded && kind === "leadads" && <LeadAdsSetup state={setup} pages={status?.leadads?.pages ?? []} onChanged={() => void refresh()} />}
              {c.channel === "web" && (
                <div className="mt-3 flex flex-col gap-2 rounded-card bg-sunken p-3">
                  <p className="t-meta m-0 text-ink-2">Your enquiry form lives at the address below — point the website's “Contact” or “Enquire” button to it, or embed it with the code. Each enquiry arrives in Inbox as a routed lead. Add <code>?business=marketing</code> to open on the marketing form.</p>
                  <code className="block overflow-x-auto rounded-control bg-surface px-3 py-2 font-mono fs-11.5">{`${window.location.origin}/enquire`}</code>
                  <pre className="m-0 overflow-x-auto rounded-control bg-surface p-3 font-mono fs-11.5 text-ink-2">{`<iframe src="${window.location.origin}/enquire?embed" title="Enquire" style="width:100%;min-height:760px;border:0"></iframe>`}</pre>
                  <a href="/enquire" target="_blank" rel="noreferrer" className="t-meta self-start text-ink-2 underline">Open the form</a>
                </div>
              )}
            </li>
          );
        })}
        <li className="border-b border-line py-5">
          <div className="flex flex-wrap items-start gap-4">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-control border border-line-2 bg-surface">
              <img src={razorpayIcon} alt="" className="size-8 object-contain" />
            </span>
            <div className="min-w-0 flex-1 basis-[260px]">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="t-dense m-0 font-medium">Razorpay</h3>
                <Pill tone={status?.razorpay.ready && status.razorpay.webhook ? "ok" : "mute"} dot={!!(status?.razorpay.ready && status.razorpay.webhook)}>
                  {status?.razorpay.ready && status.razorpay.webhook ? "Connected" : "Not connected"}
                </Pill>
              </div>
              <p className="t-meta m-0 mt-1 max-w-[60ch] text-ink-2">Create payment links for sent invoices and record successful payments automatically.</p>
            </div>
            {isAdmin && (
              <Button size="sm" variant={open === "razorpay" ? "ghost" : "ink"} aria-expanded={open === "razorpay"} onClick={() => setOpen(open === "razorpay" ? undefined : "razorpay")}>
                {open === "razorpay" ? "Hide" : status?.razorpay.ready ? "Manage" : "Set up"}
              </Button>
            )}
          </div>
          {open === "razorpay" && <RazorpaySetup state={setup} ready={!!status?.razorpay.ready} webhook={!!status?.razorpay.webhook} />}
        </li>
        <li className="border-b border-line py-5">
          <div className="flex flex-wrap items-start gap-4">
            <span aria-hidden="true" className="inline-flex size-9 shrink-0 items-center justify-center rounded-control border border-line-2 bg-surface"><Sparkles size={18} strokeWidth={1.5} /></span>
            <div className="min-w-0 flex-1 basis-[260px]">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="t-dense m-0 font-medium">Google Gemini</h3>
                <Pill tone={setup.keys?.geminiKeySaved ? "ok" : "mute"} dot={!!setup.keys?.geminiKeySaved}>{setup.keys?.geminiKeySaved ? "Key saved" : "Not connected"}</Pill>
              </div>
              <p className="t-meta m-0 mt-1 max-w-[60ch] text-ink-2">Draft with AI: a first draft of a script from the client's input. A person always edits and approves it.</p>
            </div>
            {isAdmin && (
              <Button size="sm" variant={open === "gemini" ? "ghost" : "ink"} aria-expanded={open === "gemini"} onClick={() => setOpen(open === "gemini" ? undefined : "gemini")}>
                {open === "gemini" ? "Hide" : setup.keys?.geminiKeySaved ? "Manage" : "Set up"}
              </Button>
            )}
          </div>
          {open === "gemini" && <GeminiSetup state={setup} />}
        </li>
      </ul>
      {IS_DEMO && <p className="t-meta mt-4 text-ink-3">Demo: connection status here is sample data.</p>}
    </>
  );
}

/* ---------- Lead routing ---------- */
export function RoutingRoute() {
  const members = useCrm((s) => s.members);
  const rules = useCrm((s) => s.routing);
  const setRouting = useCrm((s) => s.setRouting);
  const canEdit = useMe().role === "admin";
  const [draft, setDraft] = useState<{ channel: string; city: string; min: string; ownerId: string }>({ channel: "", city: "", min: "", ownerId: members[0]?.id ?? "" });
  const owner = (id: string) => members.find((m) => m.id === id);
  const describe = (r: RoutingRule) =>
    [r.channel && `channel is ${CHANNEL_LABEL[r.channel]}`, r.city && `city is ${r.city}`, r.minPaise && `estimated value ≥ ${formatCompact(r.minPaise)}`].filter(Boolean).join(" and ");
  const move = (i: number, by: -1 | 1) => {
    const next = [...rules];
    [next[i], next[i + by]] = [next[i + by]!, next[i]!];
    void setRouting(next);
  };
  return (
    <>
      <SettingsHeader title="Lead routing" body="New leads get an owner from the first rule that matches, top to bottom. If none match, they stay unassigned in Inbox." />
      {!canEdit && <p className="t-dense mb-6 rounded-card bg-sunken px-4 py-3 text-ink-2">Only admins can change the rules.</p>}
      {!rules.length && <p className="t-dense m-0 border-b border-line py-4 text-ink-3">No rules yet, so every new lead starts unassigned. For example: when channel is Instagram → your salesperson.</p>}
      <ol className="m-0 list-none p-0">
        <AnimatePresence initial={false}>
          {rules.map((r, i) => {
            const who = owner(r.ownerId);
            return (
              <motion.li key={r.id} layout exit={{ opacity: 0, height: 0 }} className="flex items-center gap-3 overflow-hidden border-b border-line py-3">
                <span className="w-6 font-mono fs-11 text-ink-3">{i + 1}</span>
                <span className="t-dense min-w-0 flex-1">When {describe(r)}</span>
                <ArrowRight size={14} strokeWidth={1.5} className="text-ink-3" />
                <span className={cn("t-dense w-36 font-medium", !who && "text-risk")} title={who ? undefined : "No longer on the team — this rule is skipped"}>
                  {who?.name ?? "Removed teammate"}
                </span>
                {canEdit && (
                  <span className="flex">
                    <Button size="icon-sm" variant="ghost" aria-label={`Move rule ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp strokeWidth={1.5} /></Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Move rule ${i + 1} down`} disabled={i === rules.length - 1} onClick={() => move(i, 1)}><ArrowDown strokeWidth={1.5} /></Button>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete rule ${i + 1}`}
                      onClick={async () => {
                        if (!(await confirmDialog({ title: `Delete rule ${i + 1}?`, body: "New leads stop being routed by it straight away.", confirm: "Delete rule" }))) return;
                        void setRouting(rules.filter((x) => x.id !== r.id), true);
                        toast("Rule deleted", { action: { label: "Undo", onClick: () => void setRouting(rules, true) } });
                      }}
                    >
                      <Trash2 strokeWidth={1.5} />
                    </Button>
                  </span>
                )}
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ol>
      {canEdit && (
        <form
          className="mt-6 grid grid-cols-2 gap-3 rounded-panel border border-line bg-surface p-4 md:grid-cols-[1fr_1fr_110px_1fr_auto] md:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            const min = draft.min.trim() ? parseRupees(draft.min) : undefined;
            if (!draft.channel && !draft.city.trim() && min === undefined) return toast("Pick at least one condition");
            if (draft.min.trim() && !(min && min > 0)) return toast("Enter the minimum value in rupees, for example 5,00,000");
            if (!owner(draft.ownerId)) return toast("Choose who gets these leads");
            void setRouting([
              ...rules,
              { id: `r${Date.now()}`, channel: (draft.channel || undefined) as Channel | undefined, city: draft.city.trim() || undefined, minPaise: min, ownerId: draft.ownerId },
            ], true); // a new rule, added last
            setDraft({ channel: "", city: "", min: "", ownerId: draft.ownerId });
            toast("Rule added");
          }}
        >
          <label className="flex flex-col gap-1.5"><span className="fs-12 text-ink-3">Channel</span>
            <Select value={draft.channel} onChange={(e) => setDraft({ ...draft, channel: e.target.value })}>
              <option value="">Any</option>
              {CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}
            </Select>
          </label>
          <label className="flex flex-col gap-1.5"><span className="fs-12 text-ink-3">City</span>
            <Input value={draft.city} onChange={(e) => setDraft({ ...draft, city: e.target.value })} placeholder="Any" />
          </label>
          <label className="flex flex-col gap-1.5"><span className="fs-12 text-ink-3">Min value (₹)</span>
            <Input inputMode="decimal" value={draft.min} onChange={(e) => setDraft({ ...draft, min: e.target.value })} placeholder="e.g. 5,00,000" className="font-mono" />
          </label>
          <label className="flex flex-col gap-1.5"><span className="fs-12 text-ink-3">Assign to</span>
            <Select value={draft.ownerId} onChange={(e) => setDraft({ ...draft, ownerId: e.target.value })}>
              {leadOwners(members).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </Select>
          </label>
          <Button type="submit" variant="ink" className="col-span-2 md:col-span-1"><Plus strokeWidth={1.5} /> Add rule</Button>
        </form>
      )}
    </>
  );
}

/* ---------- Notifications ---------- */
const EVENTS = [
  ["lead", "New lead arrives", "A connected channel routes a new enquiry to you"],
  ["assigned", "Lead assigned", "A conversation or sales lead is assigned to you"],
  ["project", "Project assigned", "You are added as manager or crew"],
  ["task", "Task assigned", "A new task is given to you"],
  ["comment", "Task comment", "Someone comments on your task"],
  ["won", "Booking confirmed", "A lead is moved to the confirmed stage"],
  ["accepted", "Quotation accepted", "The accepted quote confirms the booking"],
  ["late", "Reply overdue", "A new lead has waited beyond the reply target"],
  ["billing", "Retainer invoice ready", "A Marketing client's draft invoice for the new month or quarter is ready to check and send"],
  ["summary", "Daily work summary", "Tasks, follow-ups, payments, approvals, deadlines and upcoming weddings"],
] as const satisfies readonly (readonly [NotificationKind, string, string])[];
export function NotificationsRoute() {
  const [prefs, setPrefs] = useState<NotificationPreferences>(DEFAULT_NOTIFICATION_PREFERENCES);
  const [loaded, setLoaded] = useState(IS_DEMO);
  const [saving, setSaving] = useState<NotificationKind>();
  useEffect(() => {
    if (IS_DEMO) return;
    api<NotificationPreferences>("/notification-preferences").then(setPrefs, (e) => toast(`Couldn't load notification settings — ${(e as Error).message}`)).finally(() => setLoaded(true));
  }, []);
  const set = async (kind: NotificationKind, value: boolean) => {
    if (!(await confirmChange("My alerts", [{ label: EVENTS.find(([k]) => k === kind)![1], from: value ? "Off" : "On", to: value ? "On" : "Off" }]))) return;
    const before = prefs;
    const next = { app: { ...prefs.app, [kind]: value } };
    setPrefs(next);
    if (IS_DEMO) return;
    setSaving(kind);
    try {
      setPrefs(await api<NotificationPreferences>("/notification-preferences", { method: "PUT", body: next, confirmed: "asked" }));
    } catch (e) {
      setPrefs(before);
      toast(`Couldn't save — ${(e as Error).message}`);
    } finally {
      setSaving(undefined);
    }
  };
  return (
    <>
      <SettingsHeader title="Notifications" body="Choose the in-app alerts you receive. These settings are yours; teammates set their own." />
      <div className="mb-1 grid grid-cols-[minmax(0,1fr)_64px] gap-4 pb-2 font-mono fs-10.5 tracking-[0.08em] text-ink-3 uppercase">
        <span>Event</span><span className="text-center">In app</span>
      </div>
      {EVENTS.map(([k, label, hint]) => (
        <div key={k} className="grid grid-cols-[minmax(0,1fr)_64px] items-center gap-4 border-t border-line py-3">
          <div><div className="t-dense font-medium">{label}</div><div className="fs-12 text-ink-3">{hint}</div></div>
          <span className="flex justify-center opacity-100 disabled:opacity-50"><Switch label={`${label} in app`} checked={prefs.app[k]} onChange={(v) => loaded && saving === undefined && void set(k, v)} /></span>
        </div>
      ))}
      <p className="t-meta mt-4 text-ink-3">Email alerts are intentionally off while the Google connection remains read-only. The daily in-app summary runs at 8:30 am IST.</p>
    </>
  );
}

/* ---------- Import (CSV from spreadsheets / Notion) ---------- */
type ImportTarget = "contacts" | "companies";
type ImportField = { key: string; label: string; required?: boolean; guess: RegExp };
const IMPORT_FIELDS: Record<ImportTarget, ImportField[]> = {
  companies: [
    { key: "name", label: "Company name", required: true, guess: /^(company|company name|name|organi[sz]ation|account|brand|client)$/i },
    { key: "domain", label: "Website", guess: /web|domain|url|site/i },
    { key: "industry", label: "Industry", guess: /industry|sector|category/i },
    { key: "city", label: "City", guess: /city|location|town/i },
    { key: "gstin", label: "GSTIN", guess: /gst/i },
    { key: "address", label: "Billing address", guess: /address|billing/i },
    { key: "business", label: "Business", guess: /business|division|vertical|brand/i },
    { key: "tags", label: "Tags", guess: /tag|label/i },
  ],
  contacts: [
    { key: "name", label: "Name", required: true, guess: /^(name|full ?name|contact|contact name|person|client name|lead name|lead)$/i },
    { key: "email", label: "Email", guess: /e-?mail/i },
    { key: "phone", label: "Phone", guess: /phone|mobile|whats ?app|number|contact no/i },
    { key: "companyName", label: "Company", guess: /company|organi[sz]ation|brand|business/i },
    { key: "title", label: "Title", guess: /title|role|designation|position/i },
    { key: "city", label: "City", guess: /city|location|town/i },
    { key: "handle", label: "Instagram", guess: /insta|handle|^ig$/i },
    { key: "source", label: "Source", guess: /source|channel/i },
    { key: "business", label: "Business", guess: /business|division|vertical|brand/i },
  ],
};
/** Spreadsheet wording → channel ("Insta DM" → instagram). Unknown → the default chosen above the preview. */
const channelFrom = (v: string): Channel | undefined =>
  /insta|\big\b/i.test(v) ? "instagram" : /whats/i.test(v) ? "whatsapp" : /facebook|\bfb\b|meta|lead ad/i.test(v) ? "facebook"
  : /calendar|meeting|booking/i.test(v) ? "calendar" : /web|site|form/i.test(v) ? "web" : /mail/i.test(v) ? "gmail" : /refer|friend|word/i.test(v) ? "referral" : undefined;

/** "Weddings", "Photo" → photography; "Agency", "Social media" → marketing. Unknown → the default above. */
const businessFrom = (v: string): Business | undefined =>
  /photo|wedding|shoot|film|album/i.test(v) ? "photography" : /market|agency|social|brand|seo|ads|digital|web/i.test(v) ? "marketing" : undefined;

function guessMapping(target: ImportTarget, headers: string[]) {
  const used = new Set<number>();
  return Object.fromEntries(
    IMPORT_FIELDS[target].map((f) => {
      const i = headers.findIndex((h, k) => !used.has(k) && f.guess.test(h.trim()));
      if (i >= 0) used.add(i);
      return [f.key, i];
    }),
  ) as Record<string, number>;
}

type ImportResult = { created: number; companiesCreated?: number; skipped: { row: number; reason: string }[] };

function ImportPanel() {
  const members = useCrm((s) => s.members);
  const [target, setTarget] = useState<ImportTarget>("contacts");
  const [file, setFile] = useState<{ name: string; headers: string[]; rows: string[][] }>();
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [ownerId, setOwnerId] = useState(defaultOwnerId);
  const [source, setSource] = useState<Channel>("referral");
  const [importBusiness, setImportBusiness] = useState<Business | "">("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult>();
  const fields = IMPORT_FIELDS[target];

  const records = (file?.rows ?? []).map((cells) => {
    const r: Record<string, unknown> = { ownerId };
    for (const f of fields) {
      const v = (cells[mapping[f.key] ?? -1] ?? "").trim();
      if (!v) continue;
      r[f.key] = f.key === "tags" ? v.split(/[;,]/).map((t) => t.trim()).filter(Boolean) : f.key === "source" ? channelFrom(v) : f.key === "business" ? businessFrom(v) : v;
    }
    r.business ??= importBusiness || undefined;
    if (target === "contacts") r.source ??= source;
    return r;
  });
  const missing = fields.filter((f) => f.required && (mapping[f.key] ?? -1) < 0);

  return (
    <section className="mb-10 rounded-panel border border-line bg-surface p-4 md:p-5" aria-labelledby="import-h">
      <h2 id="import-h" className="m-0 mb-1 flex items-center gap-2 fs-14 font-medium"><Upload size={16} strokeWidth={1.5} /> Import from a spreadsheet</h2>
      <p className="t-meta m-0 mb-4 text-ink-3">Export a CSV from Google Sheets, Excel or Notion (… menu → Export → CSV). Up to 2,000 rows at a time. Duplicates are skipped: contacts by email, companies by name.</p>
      <div className="flex flex-wrap items-end gap-3">
        <Segmented label="Import" value={target} onChange={(t) => { setTarget(t); setMapping(file ? guessMapping(t, file.headers) : {}); setResult(undefined); }} options={[{ value: "contacts", label: "Contacts" }, { value: "companies", label: "Companies" }]} />
        <label className="flex flex-col gap-1.5">
          <span className="fs-12 text-ink-3">CSV file</span>
          <input
            type="file"
            accept=".csv,text/csv"
            className="t-dense file:mr-3 file:rounded-control file:border file:border-line-2 file:bg-surface file:px-3 file:py-1.5 file:fs-12.5"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              setResult(undefined);
              if (!f) return setFile(undefined);
              const [headers = [], ...rows] = parseCsv(await f.text());
              if (!rows.length) return toast("That file has no rows under the header.");
              if (rows.length > 2000) return toast(`That file has ${rows.length} rows — split it into files of 2,000 or fewer.`);
              setFile({ name: f.name, headers, rows });
              setMapping(guessMapping(target, headers));
            }}
          />
        </label>
      </div>

      {file && (
        <>
          <h3 className="t-eyebrow m-0 mt-6 mb-2 text-ink-3">Match the columns · {file.rows.length} rows in {file.name}</h3>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {fields.map((f) => (
              <label key={f.key} className="flex flex-col gap-1.5">
                <span className="fs-12 text-ink-3">{f.label}{f.required && " *"}</span>
                <Select value={mapping[f.key] ?? -1} onChange={(e) => setMapping({ ...mapping, [f.key]: Number(e.target.value) })}>
                  <option value={-1}>— Skip —</option>
                  {file.headers.map((h, k) => <option key={k} value={k}>{h || `Column ${k + 1}`}</option>)}
                </Select>
              </label>
            ))}
            <label className="flex flex-col gap-1.5">
              <span className="fs-12 text-ink-3">Owner for all rows</span>
              <Select value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>{leadOwners(members).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select>
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="fs-12 text-ink-3">Business when not given</span>
              <Select value={importBusiness} onChange={(e) => setImportBusiness(e.target.value as Business | "")}>
                <option value="">Both / not set</option>
                {BUSINESSES.map((b) => <option key={b} value={b}>{BUSINESS_LABEL[b]}</option>)}
              </Select>
            </label>
            {target === "contacts" && (
              <label className="flex flex-col gap-1.5">
                <span className="fs-12 text-ink-3">Source when not given</span>
                <Select value={source} onChange={(e) => setSource(e.target.value as Channel)}>{CHANNELS.map((c) => <option key={c} value={c}>{CHANNEL_LABEL[c]}</option>)}</Select>
              </label>
            )}
          </div>

          <div className="mt-5 overflow-x-auto">
            <table className="w-full text-left t-dense">
              <thead><tr>{fields.filter((f) => (mapping[f.key] ?? -1) >= 0).map((f) => <th key={f.key} className="t-eyebrow border-b border-line py-2 pr-4 font-normal text-ink-3">{f.label}</th>)}</tr></thead>
              <tbody>
                {records.slice(0, 5).map((r, k) => (
                  <tr key={k}>{fields.filter((f) => (mapping[f.key] ?? -1) >= 0).map((f) => <td key={f.key} className="border-b border-line py-2 pr-4">{Array.isArray(r[f.key]) ? (r[f.key] as string[]).join(", ") : f.key === "source" ? CHANNEL_LABEL[r.source as Channel] : String(r[f.key] ?? "—")}</td>)}</tr>
                ))}
              </tbody>
            </table>
            {file.rows.length > 5 && <p className="t-meta m-0 mt-2 text-ink-3">…and {file.rows.length - 5} more</p>}
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            {missing.length > 0 && <span className="t-meta text-risk">Choose a column for {missing.map((f) => f.label).join(", ")}.</span>}
            <Button
              variant="ink"
              className="ml-auto"
              disabled={busy || missing.length > 0}
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await api<ImportResult>(`/import/${target}`, { method: "POST", body: { rows: records } });
                  setResult(res);
                  const [companies, contacts] = await Promise.all([api<Company[]>("/companies"), api<Contact[]>("/contacts")]);
                  useCrm.setState({ companies, contacts });
                  toast(`Imported ${res.created} ${target}${res.skipped.length ? ` · ${res.skipped.length} skipped` : ""}`);
                } catch (err) {
                  toast(`Import failed — ${(err as Error).message}. Nothing was imported.`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? "Importing…" : `Import ${file.rows.length} ${target}`}
            </Button>
          </div>
        </>
      )}

      {result && (
        <div className="mt-5 border-t border-line pt-4" role="status">
          <p className="t-dense m-0 font-medium">
            Imported {result.created} {target}{result.companiesCreated ? `, plus ${result.companiesCreated} new ${result.companiesCreated === 1 ? "company" : "companies"}` : ""}.
            {result.skipped.length > 0 && ` ${result.skipped.length} skipped:`}
          </p>
          {result.skipped.length > 0 && (
            <ul className="m-0 mt-2 max-h-48 list-none overflow-y-auto p-0 font-mono fs-11.5 text-ink-2">
              {result.skipped.slice(0, 200).map((x) => <li key={x.row}>Row {x.row + 1}: {x.reason}</li>)}
            </ul>
          )}
          {result.skipped.length > 0 && <p className="t-meta m-0 mt-2 text-ink-3">Row numbers match the spreadsheet (the header is row 1). Fix those rows and import the file again — rows already imported are skipped as duplicates.</p>}
        </div>
      )}
    </section>
  );
}

/* ---------- Data export ---------- */
function download(name: string, text: string, type = "text/csv") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
export function DataRoute() {
  const s = useCrm();
  const [contactId, setContactId] = useState(s.contacts[0]?.id ?? "");
  const [confirm, setConfirm] = useState(false);
  const contact = s.contacts.find((c) => c.id === contactId);
  const csv = toCsv;
  return (
    <>
      <SettingsHeader title="Import & export" body="Bring in your existing spreadsheets, and take your data with you whenever you want. Per-person export and deletion support requests under India's DPDP Act 2023." />
      <ImportPanel />
      <Row label="Everything" hint="Deals, companies, contacts, tasks, invoices as CSV">
        <div className="flex flex-wrap gap-2">
          {(
            [
              ["deals", s.deals],
              ["companies", s.companies],
              ["contacts", s.contacts],
              ["tasks", s.tasks],
            ] as const
          ).map(([n, rows]) => (
            <Button key={n} size="sm" onClick={() => { download(`oyster-studios-${n}.csv`, csv(rows as object[])); toast(`Exported ${rows.length} ${n}`); }}>
              <Download strokeWidth={1.5} /> {n[0]!.toUpperCase() + n.slice(1)}
            </Button>
          ))}
        </div>
      </Row>
      <Row label="One person" hint="Everything the CRM holds about a contact">
        <div className="flex flex-col gap-3">
          <Select value={contactId} onChange={(e) => { setContactId(e.target.value); setConfirm(false); }} aria-label="Contact">
            {s.contacts.map((c) => <option key={c.id} value={c.id}>{c.name} · {s.companies.find((x) => x.id === c.companyId)?.name ?? "—"}</option>)}
          </Select>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={() => {
                if (!contact) return;
                const data = {
                  contact,
                  deals: s.deals.filter((d) => d.contactId === contact.id),
                  conversations: s.conversations.filter((c) => c.contactId === contact.id),
                  exportedAt: new Date().toISOString(),
                };
                download(`contact-${contact.name.replace(/\s+/g, "-").toLowerCase()}.json`, JSON.stringify(data, null, 2), "application/json");
                toast(`Exported ${contact.name}`);
              }}
            >
              <Download strokeWidth={1.5} /> Export as JSON
            </Button>
            <Button size="sm" variant="ghost" className="text-risk hover:text-risk" onClick={() => setConfirm(true)}>
              <Trash2 strokeWidth={1.5} /> Delete personal data
            </Button>
          </div>
          {confirm && contact && (
            <div className="flex flex-wrap items-center gap-3 rounded-card bg-risk-wash px-4 py-3">
              <p className="t-dense m-0 flex-1">Delete {contact.name}'s personal data? Messages and contact details are erased; deal values stay for reporting, anonymised.</p>
              <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>Cancel</Button>
              <Button
                size="sm"
                variant="ink"
                className="bg-risk hover:bg-risk/90"
                onClick={async () => {
                  try {
                    await api(`/contacts/${contact.id}`, { method: "DELETE", confirmed: "asked" });
                  } catch (e) {
                    return toast(`Couldn't delete — ${(e as Error).message}`);
                  }
                  useCrm.setState((x) => ({
                    contacts: x.contacts.filter((c) => c.id !== contact.id),
                    conversations: x.conversations.filter((c) => c.contactId !== contact.id),
                  }));
                  setConfirm(false);
                  setContactId(s.contacts.find((c) => c.id !== contact.id)?.id ?? "");
                  toast(`Deleted ${contact.name}'s personal data`);
                }}
              >
                Delete data
              </Button>
            </div>
          )}
        </div>
      </Row>
      <Row label="Retention" hint="Raw webhook events">
        <span className="t-dense text-ink-2">Kept 30 days, then deleted automatically.</span>
      </Row>
    </>
  );
}
