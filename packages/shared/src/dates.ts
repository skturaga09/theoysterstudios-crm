import { format, formatDistanceToNowStrict } from "date-fns";
import { enIN } from "date-fns/locale";
import { TZDate } from "@date-fns/tz";

export const IST = "Asia/Kolkata";

const inIST = (d: Date | number | string) => new TZDate(new Date(d), IST);

/** "14 Oct" */
export const fmtDay = (d: Date | number | string) => format(inIST(d), "d MMM", { locale: enIN });
/** "Wed 14 Oct 2026" */
export const fmtDate = (d: Date | number | string) => format(inIST(d), "EEE d MMM yyyy", { locale: enIN });
/** "Wednesday · 14 October 2026" — Home eyebrow */
export const fmtEyebrow = (d: Date | number | string) => format(inIST(d), "EEEE · d MMMM yyyy", { locale: enIN });
/** "14:20" (24h, IST) */
export const fmtTime = (d: Date | number | string) => format(inIST(d), "HH:mm", { locale: enIN });
/** "32m ago" */
export const fmtAgo = (d: Date | number | string) =>
  Date.now() - +new Date(d) < 45_000
    ? "just now"
    : formatDistanceToNowStrict(new Date(d), { locale: enIN })
    .replace(/ seconds?/, "s")
    .replace(/ minutes?/, "m")
    .replace(/ hours?/, "h")
    .replace(/ days?/, "d") + " ago";

/** Greeting by IST hour. */
export function greeting(d: Date = new Date()): string {
  const h = inIST(d).getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

/** "2026-11-30" ↔ "30/11/2026" */
export const toDmy = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : "");
export function fromDmy(text: string): string | undefined {
  const m = text.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (!m) return undefined;
  const iso = `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  const d = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === iso ? iso : undefined; // 31/02 isn't a date
}
