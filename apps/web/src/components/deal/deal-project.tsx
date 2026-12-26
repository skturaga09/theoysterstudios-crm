import { fmtDate } from "@pinnacle/shared";
import { Avatar, Button, toast } from "@pinnacle/ui";
import { ArrowRight } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { useFreelancers } from "../../data/people";
import { startProjectOf, useAccess, useCrm } from "../../data/store";
import type { Deal, Project, ProjectEvent } from "../../data/types";
import { useUi } from "../../lib/ui-store";

/** "14 Oct · 5 hrs · Fishermanwarf · 2 photo (Aniketh, Arun), 1 video" */
export const eventLine = (e: ProjectEvent) => {
  const crew = (what: string, count = 0, names: string[] = []) => (count || names.length) && `${Math.max(count, names.length)} ${what}${names.length ? ` (${names.join(", ")})` : ""}`;
  const team = [crew("photo", e.photo, e.photoCrew), crew("video", e.video, e.videoCrew)].filter(Boolean).join(", ");
  return [e.date ? fmtDate(e.date) : "date to confirm", e.duration, e.venue, team, e.addOns].filter(Boolean).join(" · ");
};

/** Everyone on a project's team, with the name to show. */
export function useCrewOf(p?: Project) {
  const members = useCrm((s) => s.members);
  const freelancers = useFreelancers();
  return (p?.crew ?? []).map((c) => ({ ...c, name: (members.find((m) => m.id === c.memberId) ?? freelancers.find((f) => f.id === c.freelancerId))?.name ?? (c.freelancerId ? "Freelancer" : "Former teammate") }));
}

/** A confirmed service without a project (confirmed before the CRM made them) gets one here. */
export function StartProject({ deal }: { deal: Deal }) {
  const [busy, setBusy] = useState(false);
  if (useAccess("projects") !== "edit") return null;
  return (
    <Button
      size="sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await startProjectOf(deal).catch((e: Error) => toast(`Couldn't start the project — ${e.message}`));
        setBusy(false);
      }}
    >
      {busy ? "Starting…" : "Start project"}
    </Button>
  );
}

/** On a lead: the project it became, with its functions and team, or how to get there. */
export function DealProject({ deal }: { deal: Deal }) {
  const p = useCrm((s) => s.projects.find((x) => x.dealId === deal.id));
  const crew = useCrewOf(p);
  if (!p && deal.stage === "lost") return null;
  return (
    <section>
      <h3 className="t-eyebrow m-0 mb-2 text-ink-3">Project</h3>
      {p ? (
        <>
          {p.events.length > 0 && (
            <ul className="m-0 mb-2 list-none border-t border-line p-0">
              {p.events.map((e) => (
                <li key={e.id} className="border-b border-line py-1.5">
                  <span className="t-dense block font-medium">{e.name}</span>
                  <span className="block fs-11.5 text-ink-3">{eventLine(e)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 fs-12">
            <span className="text-ink-3">Team</span>
            {crew.length ? crew.map((c, i) => <span key={i} className="inline-flex items-center gap-1.5"><Avatar name={c.name} size="sm" /> {c.name} <span className="text-ink-3">· {c.role}</span></span>) : <span className="text-ink-3">nobody yet</span>}
          </p>
          <Button asChild size="sm" className="mt-2"><Link to={`/projects/${p.id}`} onClick={() => useUi.getState().closeDeal()}>Open project: functions, team, tasks <ArrowRight strokeWidth={1.5} /></Link></Button>
        </>
      ) : deal.stage === "won" ? (
        <div className="flex flex-wrap items-center gap-2"><span className="t-meta text-ink-3">This service has no project yet.</span><StartProject deal={deal} /></div>
      ) : (
        <p className="t-meta m-0 text-ink-3">Functions, team and checklist open here once the booking is confirmed.</p>
      )}
    </section>
  );
}

/** Confirmed services that have no project yet, each with a button to start one. */
export function UnstartedServices({ companyId }: { companyId: string }) {
  const deals = useCrm((s) => s.deals);
  const projects = useCrm((s) => s.projects);
  const canStart = useAccess("projects") === "edit";
  const waiting = deals.filter((d) => d.companyId === companyId && d.stage === "won" && !projects.some((p) => p.dealId === d.id));
  if (!canStart || !waiting.length) return null;
  return (
    <ul className="m-0 mt-2 list-none p-0">
      {waiting.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-3 rounded-card bg-sunken px-3 py-2">
          <span className="t-dense min-w-0 flex-1">{d.service || d.title} <span className="text-ink-3">· confirmed, no project yet</span></span>
          <StartProject deal={d} />
        </li>
      ))}
    </ul>
  );
}
