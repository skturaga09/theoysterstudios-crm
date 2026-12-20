import { BUSINESS_LABEL, formatFull, istDay, roleOf, toDmy } from "@pinnacle/shared";
import { Button, Input, Table, TBody, TD, TH, THead, TR } from "@pinnacle/ui";
import { ArchiveRestore, Download } from "lucide-react";
import { useState } from "react";
import { Navigate } from "react-router";
import { PageHeader } from "../../components/page-header";
import { stagesFor } from "../../data/pipeline";
import { useAllCrm, useCrm, useMe } from "../../data/store";
import type { Deal } from "../../data/types";
import { changeStage } from "../../lib/actions";
import { downloadCsv } from "../../lib/download";

/**
 * Owners only: the lost leads the rest of the CRM hides, with the client's details for later marketing. Bring one
 * back and it returns to the start of its pipeline, with its client, people and history.
 */
export function LostRoute() {
  const me = useMe();
  const s = useCrm(); // lostDeals follows the business switch
  const companies = useAllCrm((x) => x.companies);
  const contacts = useAllCrm((x) => x.contacts);
  const [query, setQuery] = useState("");
  if (roleOf(me.role) !== "admin") return <Navigate to="/" replace />;

  const rows = s.lostDeals
    .map((d) => {
      const company = companies.find((c) => c.id === d.companyId);
      const person = contacts.find((c) => c.id === d.contactId) ?? contacts.find((c) => c.companyId === d.companyId);
      return { d, company, person, owner: s.members.find((m) => m.id === d.ownerId)?.name ?? "—" };
    })
    .filter((r) => {
      const q = query.trim().toLowerCase();
      return !q || [r.company?.name, r.d.title, r.person?.name, r.person?.email, r.person?.phone, r.d.lostReason].some((v) => v?.toLowerCase().includes(q));
    })
    .sort((a, b) => (b.d.lostAt ?? b.d.createdAt).localeCompare(a.d.lostAt ?? a.d.createdAt));

  const lostOn = (d: Deal) => (d.lostAt ? toDmy(istDay(d.lostAt)) : "—");
  const bringBack = (d: Deal) => {
    const first = stagesFor(s.pipelines, d.business).find((st) => st.kind === "open");
    if (first) changeStage(d.id, first.id);
  };
  const exportCsv = () =>
    downloadCsv("lost-clients", [
      ["Client", "Service", "Business", "Contact", "Email", "Phone", "Value (₹)", "Lost on", "Reason", "Owner"],
      ...rows.map((r) => [r.company?.name ?? "", r.d.title, r.d.business ? BUSINESS_LABEL[r.d.business] : "", r.person?.name ?? "", r.person?.email ?? "", r.person?.phone ?? "", r.d.valuePaise / 100, lostOn(r.d), r.d.lostReason ?? "", r.owner]),
    ]);

  return (
    <div className="flex flex-col">
      <PageHeader
        eyebrow="Owners only"
        title="Lost archive"
        sub="Leads marked lost. They're hidden everywhere else in the CRM but kept here for later marketing. Bring one back to put it at the start of its pipeline again."
        actions={<Button variant="outline" onClick={exportCsv} disabled={!rows.length}><Download strokeWidth={1.5} /> CSV for marketing</Button>}
      />
      <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search client, service, person, email, phone or reason" className="mb-4 max-w-[420px]" aria-label="Search lost leads" />
      {rows.length ? (
        <Table>
          <THead>
            <TR><TH>Client · service</TH><TH>Contact</TH><TH className="text-right">Value</TH><TH>Lost on</TH><TH>Reason</TH><TH>Owner</TH><TH /></TR>
          </THead>
          <TBody>
            {rows.map(({ d, company, person, owner }) => (
              <TR key={d.id}>
                <TD><div className="font-medium">{company?.name ?? "—"}</div><div className="t-meta text-ink-3">{d.title}{d.business && ` · ${BUSINESS_LABEL[d.business]}`}</div></TD>
                <TD>{person ? <><div>{person.name}</div><div className="t-meta text-ink-3">{[person.email, person.phone].filter(Boolean).join(" · ") || "—"}</div></> : "—"}</TD>
                <TD className="text-right tnum">{formatFull(d.valuePaise)}</TD>
                <TD className="tnum">{lostOn(d)}</TD>
                <TD className="max-w-[240px] text-ink-2">{d.lostReason || "—"}</TD>
                <TD>{owner}</TD>
                <TD><Button size="sm" variant="ghost" onClick={() => bringBack(d)}><ArchiveRestore strokeWidth={1.5} /> Bring back</Button></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      ) : (
        <p className="t-meta text-ink-3">{query ? `No lost lead matches “${query}”.` : "No lost leads."}</p>
      )}
    </div>
  );
}
