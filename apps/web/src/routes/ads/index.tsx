/**
 * The performance marketer's own screens: who enquired through ads, and where leads come from. They don't see the
 * pipeline or Inbox, so both read GET /ad-leads, which carries no amounts, phone numbers or emails.
 */
import { BUSINESS_SHORT, CHANNEL_LABEL, CHANNELS, fmtDate, LEAD_STATUS_LABEL, leadStatusOf, stageIn, type Business, type Channel, type LeadStatus } from "@pinnacle/shared";
import { Input, Pill, Segmented, Select, Table, TBody, TD, TH, THead, TR, type PillTone } from "@pinnacle/ui";
import { Megaphone, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Navigate } from "react-router";
import { tile } from "../../components/bento";
import { EmptyState } from "../../components/empty-state";
import { PageHeader } from "../../components/page-header";
import { useCrm, useIsMarketer } from "../../data/store";
import { api } from "../../lib/api";
import { IS_DEMO } from "../../lib/demo";

type Outcome = "open" | "won" | "lost";
type AdLeads = {
  enquiries: { id: string; name: string; city: string; business?: Business; at: string; from?: string; status: LeadStatus; outcome?: Outcome }[];
  leads: { channel: Channel; business?: Business; at: string; outcome: Outcome }[];
};

/** The demo has no API, so it builds the same lists from the sample leads. */
function sample(): AdLeads {
  const s = useCrm.getState();
  return {
    enquiries: s.conversations.filter((c) => c.channel === "facebook").map((c) => ({ id: c.id, name: c.name, city: c.city, business: c.business, at: c.messages[0]?.at ?? c.lastMessageAt, status: leadStatusOf(c) })),
    leads: [...s.deals, ...s.lostDeals].map((d) => ({ channel: d.channel, business: d.business, at: d.createdAt, outcome: stageIn(s.pipelines, d.business, d.stage).kind })),
  };
}

function useAdLeads() {
  const [data, setData] = useState<AdLeads | undefined>(IS_DEMO ? sample : undefined);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!IS_DEMO) api<AdLeads>("/ad-leads").then(setData, (e: Error) => setError(e.message));
  }, []);
  return { data, error };
}

const RANGES = [{ value: "30", label: "30 days" }, { value: "90", label: "Quarter" }, { value: "365", label: "12 months" }] as const;
type Range = (typeof RANGES)[number]["value"];
const within = (days: Range) => (x: { at: string }) => +new Date(x.at) >= Date.now() - Number(days) * 86_400_000;
const inBusiness = (b: string) => (x: { business?: Business }) => b === "all" || (x.business ?? "photography") === b;

function Filters({ business, setBusiness, range, setRange }: { business: string; setBusiness: (b: string) => void; range: Range; setRange: (r: Range) => void }) {
  return (
    <>
      <Select aria-label="Business" value={business} onChange={(e) => setBusiness(e.target.value)} className="w-[175px]">
        <option value="all">Both businesses</option>
        {(["photography", "marketing"] as const).map((b) => <option key={b} value={b}>{BUSINESS_SHORT[b]}</option>)}
      </Select>
      <Segmented label="Date range" value={range} onChange={setRange} options={[...RANGES]} />
    </>
  );
}

const waiting = (error?: string) => <p role={error ? "alert" : "status"} className="t-dense m-0 text-ink-3">{error ? `Couldn't load the leads: ${error}` : "Loading…"}</p>;
const OUTCOME: Record<Outcome, { label: string; tone: PillTone }> = { open: { label: "In progress", tone: "new" }, won: { label: "Confirmed", tone: "ok" }, lost: { label: "Lost", tone: "risk" } };

/** Everyone who filled in a lead form from an ad, newest first. */
export function AdLeadsRoute() {
  const mine = useIsMarketer();
  const { data, error } = useAdLeads();
  const [business, setBusiness] = useState("all");
  const [range, setRange] = useState<Range>("90");
  const [query, setQuery] = useState("");
  if (!mine) return <Navigate to="/pipeline" replace />;
  const q = query.trim().toLowerCase();
  const all = (data?.enquiries ?? []).filter(inBusiness(business)).filter(within(range));
  const rows = all.filter((x) => !q || `${x.name} ${x.city} ${x.from ?? ""}`.toLowerCase().includes(q));
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Ad leads"
        sub="People who filled in a lead form from your ads. Sales replies to them; phone numbers and amounts stay with Sales."
        stats={[
          { label: "Leads", value: all.length, tone: "signal" },
          { label: "Not yet contacted", value: all.filter((x) => x.status === "new").length, tone: "risk" },
          { label: "Confirmed", value: all.filter((x) => x.outcome === "won").length, tone: "ok" },
        ]}
      />
      <div className="flex flex-wrap items-center gap-2">
        <label className="relative w-full max-w-[280px]">
          <Search size={14} strokeWidth={1.5} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3" />
          <Input aria-label="Search ad leads" placeholder="Search name, city or campaign" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-8" />
        </label>
        <Filters business={business} setBusiness={setBusiness} range={range} setRange={setRange} />
      </div>
      {!data ? waiting(error) : !rows.length ? (
        <EmptyState icon={Megaphone} title="No ad leads here" body="Try a longer date range, the other business or a different search." />
      ) : (
        <div className="overflow-x-auto">
          <Table className="min-w-[640px]">
            <THead><TR><TH>Name</TH><TH>City</TH><TH>Business</TH><TH>Campaign</TH><TH>Received</TH><TH>Status</TH></TR></THead>
            <TBody>
              {rows.map((x) => (
                <TR key={x.id}>
                  <TD className="font-medium">{x.name}</TD>
                  <TD>{x.city || "—"}</TD>
                  <TD>{BUSINESS_SHORT[x.business ?? "photography"]}</TD>
                  <TD>{x.from ?? "—"}</TD>
                  <TD className="whitespace-nowrap">{fmtDate(x.at)}</TD>
                  <TD>{x.outcome ? <Pill tone={OUTCOME[x.outcome].tone}>{OUTCOME[x.outcome].label}</Pill> : <Pill tone={x.status === "new" ? "warn" : "mute"}>{LEAD_STATUS_LABEL[x.status]}</Pill>}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </div>
      )}
    </div>
  );
}

/** Reports for performance marketers: how many leads each source brought and how they ended, without amounts. */
export function LeadSources() {
  const { data, error } = useAdLeads();
  const [business, setBusiness] = useState("all");
  const [range, setRange] = useState<Range>("90");
  const leads = (data?.leads ?? []).filter(inBusiness(business)).filter(within(range));
  const count = (xs: AdLeads["leads"], o: Outcome) => xs.filter((x) => x.outcome === o).length;
  const rows = CHANNELS.map((c) => ({ c, xs: leads.filter((l) => l.channel === c) })).filter((r) => r.xs.length).sort((a, b) => b.xs.length - a.xs.length);
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Lead sources" sub="Where the leads in the pipeline came from and how they ended." actions={<Filters business={business} setBusiness={setBusiness} range={range} setRange={setRange} />} />
      {!data ? waiting(error) : !rows.length ? (
        <EmptyState icon={Megaphone} title="No leads in this period" body="Try a longer date range or the other business." />
      ) : (
        <section className={tile}>
          <div className="overflow-x-auto">
            <Table className="min-w-[520px]">
              <THead><TR><TH>Source</TH><TH>Leads</TH><TH>In progress</TH><TH>Confirmed</TH><TH>Lost</TH><TH>Confirmed %</TH></TR></THead>
              <TBody>
                {[...rows.map((r) => ({ label: CHANNEL_LABEL[r.c], xs: r.xs })), { label: "All sources", xs: leads }].map(({ label, xs }) => (
                  <TR key={label}>
                    <TD className="font-medium">{label}</TD>
                    <TD className="font-mono">{xs.length}</TD>
                    <TD className="font-mono">{count(xs, "open")}</TD>
                    <TD className="font-mono">{count(xs, "won")}</TD>
                    <TD className="font-mono">{count(xs, "lost")}</TD>
                    <TD className="font-mono">{Math.round((count(xs, "won") / xs.length) * 100)}%</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </div>
        </section>
      )}
    </div>
  );
}
