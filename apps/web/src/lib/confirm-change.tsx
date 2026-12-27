import {
  ACCOUNT_STATUS_LABEL, APPROVAL_LABEL, BUSINESS_LABEL, CHANNEL_LABEL, CONTENT_STATUS_LABEL, formatFull, HEALTH_LABEL, istDay, LEAD_STATUS_LABEL,
  PRIORITY_LABEL, PROJECT_STATUS_LABEL, ROLE_LABEL, TASK_STATUS_LABEL, toDmy,
} from "@pinnacle/shared";
import { confirmDialog } from "@pinnacle/ui";
import { useCrm } from "../data/store";

/** One line of the warning: what changes, from what, to what. Without `to`, it only says the thing is updated. */
export type Change = { label: string; from?: string; to?: string };

const LABEL: Record<string, string> = {
  ownerId: "Owner", assigneeId: "Assigned to", managerId: "Manager", editorId: "Editor", contactId: "Contact", companyId: "Client", projectId: "Project", dealId: "Lead", title: "Title", approval: "Client approval",
  valuePaise: "Value", amountPaise: "Amount", retainerPaise: "Monthly retainer", feePaise: "Fee", ratePaise: "Price", closeAt: "Close date", nextFollowUpAt: "Next follow-up", createdAt: "Enquiry date",
  dueAt: "Due", startAt: "Start", quoteUrl: "Drive link", driveUrl: "Drive link", rawUrl: "Raw file link", scriptUrl: "Script link", referenceUrl: "Reference link",
  calendarUrl: "Content calendar link", brandAssetsUrl: "Brand assets link", gstin: "GSTIN", remind: "Calendar reminder", photo: "Photographers", video: "Cinematographers",
  photoCrew: "Photographer names", videoCrew: "Cinematographer names", person: "Doctor / person", lines: "Items", desc: "Description", monthly: "Billed every month", schedule: "Payment plan", contentOrder: "Column order",
  contentColumns: "Columns", url: "Link", category: "Business type", autoInvoice: "Automatic invoice", idType: "ID type", idNumber: "ID number", pan: "PAN", upiId: "UPI ID",
};
/** Written alongside another field, so not worth a line of their own. */
const SILENT = new Set(["doneAt", "doneBy", "wonAt", "month", "assignedAt"]);
const STATUS = { ...CONTENT_STATUS_LABEL, ...PROJECT_STATUS_LABEL, ...TASK_STATUS_LABEL };
const VALUES: Record<string, Record<string, string>> = {
  status: STATUS, accountStatus: ACCOUNT_STATUS_LABEL, leadStatus: LEAD_STATUS_LABEL, priority: PRIORITY_LABEL, approval: APPROVAL_LABEL,
  health: HEALTH_LABEL, role: ROLE_LABEL, business: BUSINESS_LABEL, channel: CHANNEL_LABEL,
};
const capital = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
export const fieldLabel = (key: string) => LABEL[key] ?? capital(key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase());

/** A stored value as people read it; undefined for lists of records, which don't fit on a line. */
function show(key: string, v: unknown): string | undefined {
  if (v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length)) return "empty";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return v.join(", ");
  if (typeof v === "object") return undefined;
  if (key.endsWith("Paise")) return formatFull(Number(v));
  const text = String(v);
  const s = useCrm.getState();
  if (["ownerId", "assigneeId", "managerId", "editorId"].includes(key)) return s.members.find((m) => m.id === text)?.name ?? "Unassigned";
  if (key === "contactId") return s.contacts.find((c) => c.id === text)?.name ?? "Someone else";
  if (key === "companyId") return s.companies.find((c) => c.id === text)?.name ?? "Another client";
  if (key === "dealId") return s.deals.find((d) => d.id === text)?.title ?? "Another lead";
  if (key === "projectId") return s.projects.find((p) => p.id === text)?.name ?? "Deleted service";
  if (VALUES[key]) return VALUES[key][text] ?? capital(text);
  if (key === "dueAt") return `${toDmy(istDay(text))}, ${new Date(text).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" })}`;
  if (/^\d{4}-\d{2}-\d{2}(T|$)/.test(text)) return toDmy(text.length === 10 ? text : istDay(text));
  return text;
}

/** What `patch` would change on `before`, line by line. Fields that stay the same are left out. */
export function changesBetween(before: object | undefined, patch: object): Change[] {
  const was = (before ?? {}) as Record<string, unknown>;
  return Object.entries(patch).flatMap(([key, v]) => {
    if (SILENT.has(key) || (key === "done" && "status" in patch)) return [];
    const from = show(key, was[key]), to = show(key, v);
    if (to === undefined || from === undefined) return JSON.stringify(was[key] ?? null) === JSON.stringify(v ?? null) ? [] : [{ label: fieldLabel(key) }];
    return from === to ? [] : [{ label: fieldLabel(key), from, to }];
  });
}

// The field being left right now: fields that save when you leave them ask from their blur handler.
let leaving: HTMLInputElement | HTMLTextAreaElement | undefined;
document.addEventListener("focusout", (e) => {
  if (!(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) return;
  leaving = e.target;
  window.setTimeout(() => (leaving = undefined));
}, true);

/**
 * The warning before saved data changes. Resolves true to go ahead; straight away when nothing would change.
 * On Cancel, the field that asked goes back to its saved value (a field React controls already shows it).
 */
export async function confirmChange(what: string, changes: Change[], note?: string): Promise<boolean> {
  if (!changes.length) return true;
  const field = leaving;
  const ok = await confirmDialog({
    tone: "change",
    title: `Change “${what}”?`,
    confirm: "Save change",
    body: (
      <>
        <dl className="m-0 flex max-h-[45vh] flex-col gap-2 overflow-y-auto">
          {changes.map((c, i) => (
            <div key={i}>
              <dt className="fs-11.5 text-ink-3">{c.label}</dt>
              <dd className="m-0 break-words whitespace-pre-wrap text-ink">
                {c.to === undefined ? "Will be updated" : <>{c.from !== undefined && <><span className="text-ink-3">{c.from}</span> → </>}<b className="font-medium">{c.to}</b></>}
              </dd>
            </div>
          ))}
        </dl>
        {note && <p className="m-0 mt-2.5">{note}</p>}
      </>
    ),
  });
  if (!ok && field) field.value = field.defaultValue;
  return ok;
}
