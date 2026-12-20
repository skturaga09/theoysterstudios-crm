import { istDay } from "@pinnacle/shared";
import { Button, Input, MEET_ICON, Select, Sheet, Textarea, toast } from "@pinnacle/ui";
import { useState } from "react";
import { useCrm } from "../data/store";
import type { Activity, Deal } from "../data/types";
import { api } from "../lib/api";
import { IS_DEMO } from "../lib/demo";

/**
 * "Google Meet" button: books a meeting on the studio's meetings account (Settings → Workspace), or your own Google
 * Calendar if none is set, with a Meet link; Google emails everyone the invite. Shows on the lead's timeline, and on
 * the CRM Calendar and Home of each teammate in it.
 */
export function ScheduleMeet({ companyId, dealId, title: suggested, size = "sm" }: { companyId?: string; dealId?: string; title?: string; size?: "sm" | "default" }) {
  const s = useCrm();
  const deal = s.deals.find((d) => d.id === dealId);
  const company = s.companies.find((c) => c.id === (companyId ?? deal?.companyId));
  // The client's people with an email: the deal's contact first.
  const emails = [...new Set(s.contacts.filter((c) => c.email && (c.id === deal?.contactId || (company && c.companyId === company.id))).sort((a, b) => Number(b.id === deal?.contactId) - Number(a.id === deal?.contactId)).map((c) => c.email!))];
  const blank = () => ({ title: suggested ?? `${company?.name ?? "Client"} · call with The Oyster Studios`, day: istDay(new Date(Date.now() + 86400_000).toISOString()), time: "11:00", minutes: "30", guests: emails.join(", "), notes: "" });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const put = (patch: Partial<typeof f>) => setF({ ...f, ...patch });
  const field = "flex flex-col gap-1";
  const lab = "t-meta text-ink-3";
  return (
    <>
      <Button
        size={size}
        variant="outline"
        onClick={() => { setF(blank()); setOpen(true); }}
        className="border-[#00832d]/30 bg-surface font-medium shadow-rest hover:border-[#00832d]/60 hover:bg-[#00832d]/5"
      >
        <img src={MEET_ICON} alt="" className="size-[18px]" /> Google Meet
      </Button>
      <Sheet open={open} onOpenChange={setOpen} eyebrow={company?.name ?? "Meeting"} title={<span className="inline-flex items-center gap-2"><img src={MEET_ICON} alt="" className="size-6" /> Schedule a Google Meet</span>}>
        <form
          className="flex flex-col gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            const guests = f.guests.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
            if (!guests.length) return toast("Add the client's email so they get the invite");
            setBusy(true);
            try {
              const start = `${f.day}T${f.time}:00+05:30`;
              const r = IS_DEMO
                ? { meetLink: "https://meet.google.com/demo-link", activity: { id: `a-${Date.now()}`, type: "meeting", actorId: "sr", text: `scheduled a Google Meet: ${f.title}`, at: new Date().toISOString(), meetingAt: start, meetLink: "https://meet.google.com/demo-link", dealId, companyId: company?.id } as Activity }
                : await api<{ meetLink: string; activity: Activity; deal?: Deal }>("/meetings", { method: "POST", body: { title: f.title.trim(), start, minutes: Number(f.minutes), guests, ...(f.notes.trim() && { notes: f.notes.trim() }), ...(dealId && { dealId }), ...(company && { companyId: company.id }) } });
              const booked = "deal" in r ? r.deal : undefined;
              useCrm.setState((x) => ({ activities: [r.activity, ...x.activities], ...(booked && { deals: x.deals.map((d) => (d.id === booked.id ? booked : d)) }) }));
              setOpen(false);
              toast("Meeting booked · the client gets the Google invite", { action: { label: "Copy Meet link", onClick: () => void navigator.clipboard.writeText(r.meetLink) } });
            } catch (err) {
              toast(`Couldn't book it — ${(err as Error).message}`);
            } finally {
              setBusy(false);
            }
          }}
        >
          <label className={field}><span className={lab}>Title</span><Input value={f.title} onChange={(e) => put({ title: e.target.value })} required /></label>
          <div className="grid grid-cols-3 gap-3">
            <label className={field}><span className={lab}>Date</span><Input type="date" value={f.day} min={istDay(new Date().toISOString())} onChange={(e) => put({ day: e.target.value })} required /></label>
            <label className={field}><span className={lab}>Time (IST)</span><Input type="time" value={f.time} onChange={(e) => put({ time: e.target.value })} required /></label>
            <label className={field}><span className={lab}>Length</span>
              <Select value={f.minutes} onChange={(e) => put({ minutes: e.target.value })}>
                {[15, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m < 60 ? `${m} min` : `${m / 60} hr${m > 60 ? "s" : ""}`}</option>)}
              </Select>
            </label>
          </div>
          <label className={field}><span className={lab}>Guests: the client and any teammates (separate with commas)</span>
            <Input value={f.guests} onChange={(e) => put({ guests: e.target.value })} placeholder="riya@example.com" />
          </label>
          <label className={field}><span className={lab}>Agenda (goes in the invite)</span><Textarea rows={3} value={f.notes} onChange={(e) => put({ notes: e.target.value })} placeholder="What you'll go through" /></label>
          <p className="t-meta m-0 text-ink-3">Booked on the studio's Google Calendar with a Meet link, and you're invited. Google emails everyone the invite. It shows on this client's timeline, and on the CRM Calendar and Home of each teammate in it.</p>
          <Button type="submit" variant="ink" disabled={busy} className="self-start"><img src={MEET_ICON} alt="" className="size-4" />{busy ? "Booking…" : "Book the meeting"}</Button>
        </form>
      </Sheet>
    </>
  );
}
