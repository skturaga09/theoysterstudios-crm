/**
 * Marketing retainers bill themselves: on a client's next billing day the daily job makes a draft GST invoice for
 * the retainer and moves the date on. A person checks and sends it; payment is then recorded on the invoice
 * (or by the Razorpay link), and the Subscription tab reads its status from there.
 */
import { addDays, DEFAULT_SAC, istDay, nextBillingDay, periodEnd } from "@pinnacle/shared";
import { WorkspaceSchema } from "@pinnacle/shared/schemas";
import type { Db, MongoClient } from "mongodb";
import type { Doc } from "./db";
import { createInvoice } from "./invoices";
import { notify } from "./notifications";

type Sub = { plan: "monthly" | "quarterly"; services?: string[]; startDate?: string; renewalDate?: string; retainerPaise?: number; autoInvoice?: boolean };

const human = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

export async function billSubscriptions(db: Db, client: MongoClient, today = istDay(new Date())) {
  const { _id, ...w } = (await db.collection<Doc>("workspace").findOne({ _id: "studio" })) ?? { _id: "studio", studioName: "The Oyster Studios" };
  const ws = WorkspaceSchema.parse(w);
  if (!ws.legalName || !ws.gstin) return { made: [], skipped: "no legal name or GSTIN in Settings → Workspace" };
  const companies = db.collection<Doc>("companies");
  const invoices = db.collection<Doc>("invoices");
  const due = await companies.find({ "subscription.autoInvoice": true, "subscription.renewalDate": { $lte: today }, accountStatus: { $ne: "on_hold" } }).toArray();
  const made: string[] = [];
  for (const c of due) {
    try {
      made.push(...(await billOne(c, today)));
    } catch (e) {
      console.error("retainer invoice failed for", c._id, e); // one bad client mustn't stop the rest
    }
  }
  return { made };

  async function billOne(c: Doc, today: string) {
    const made: string[] = [];
    const sub = c.subscription as Sub;
    const from = sub.renewalDate!;
    // A date left far behind means nobody's keeping it up: don't backfill months of drafts. The tab says to update it.
    if (!sub.retainerPaise || from < addDays(today, -7)) return made;
    if (!(await invoices.countDocuments({ companyId: c._id, subscriptionPeriod: from, cancelled: { $ne: true } }, { limit: 1 }))) {
      const gstin = typeof c.gstin === "string" ? c.gstin : "";
      const what = sub.services?.length ? sub.services.join(", ") : "Marketing retainer";
      const input = {
        companyId: c._id,
        issuedAt: new Date().toISOString(),
        dueAt: new Date(`${addDays(today, 7)}T00:00:00+05:30`).toISOString(),
        supply: gstin && gstin.slice(0, 2) !== ws.gstin.slice(0, 2) ? ("inter" as const) : ("intra" as const),
        business: "marketing" as const,
        kind: "tax" as const,
        lines: [{ desc: `${what} · ${human(from)} – ${human(periodEnd(from, sub.plan, sub.startDate))}`.slice(0, 240), sac: DEFAULT_SAC.marketing, qty: 1, ratePaise: sub.retainerPaise }],
        seller: { legalName: ws.legalName, gstin: ws.gstin, address: ws.address },
        buyer: { name: String(c.name ?? ""), gstin, address: String(c.address ?? ""), city: String(c.city ?? "") },
        subscriptionPeriod: from,
      };
      const inv = await createInvoice(db, client, input);
      made.push(`${c.name} ${inv.number}`);
      const people = await db.collection<Doc>("members").find({ role: { $in: ["admin", "finance"] }, status: { $ne: "removed" } }, { projection: { _id: 1 } }).toArray();
      await notify(db, people.map((m) => m._id), { kind: "billing", text: `Draft invoice ${inv.number} for ${c.name}'s retainer (${human(from)}) is ready to check and send`, link: `/marketing/${c._id}?tab=subscription` });
    }
    // Only move the date if nobody changed it meanwhile.
    await companies.updateOne({ _id: c._id, "subscription.renewalDate": from }, { $set: { "subscription.renewalDate": nextBillingDay(from, sub.plan, sub.startDate) } });
    return made;
  }
}
