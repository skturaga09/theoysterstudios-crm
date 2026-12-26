import { fromDmy } from "./dates";
import type { ColumnType } from "./domain";

/**
 * The client's own content columns. Every value is stored as text, so a column can change type and keep what's in it:
 * a multi-select is its options joined with ", ", a ticked checkbox is "Yes", and files are one per line.
 */
export const COLUMNS_WITH_OPTIONS: readonly ColumnType[] = ["select", "multi", "status"];
export const DEFAULT_STATUS_OPTIONS = ["Not started", "In progress", "Done"];
export const isLink = (v: string) => /^https?:\/\/\S+$/.test(v);
export const isEmail = (v: string) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(v);
export const isTicked = (v: string) => /^(yes|true)$/i.test(v);
export const splitList = (v: string) => [...new Set(v.split(",").map((x) => x.trim()).filter(Boolean))];

/** What was typed into a column of this type, as it is saved; undefined when it doesn't fit. Empty always fits. */
export function readColumn(type: ColumnType, raw: string): string | undefined {
  const v = raw.trim();
  if (!v) return v;
  if (type === "date") return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fromDmy(v);
  if (type === "number") return Number.isFinite(Number(v.replace(/,/g, ""))) ? v : undefined;
  if (type === "link") return isLink(v) ? v : undefined;
  if (type === "email") return isEmail(v) ? v : undefined;
  return v;
}

/** A post's value after options were renamed (old name → new name), all at once, so two names can be swapped. */
export function renameOptions(type: ColumnType, value: string, renames: Record<string, string>) {
  const to = (x: string) => (Object.hasOwn(renames, x) ? renames[x]! : x);
  return type === "multi" ? [...new Set(splitList(value).map(to))].join(", ") : to(value);
}

/** One entry of a "Files & media" column: a file kept in the CRM, or a link. */
export type Attachment = { name: string; file?: string; url?: string };
export const readFiles = (value: string): Attachment[] =>
  value.split("\n").map((x) => x.trim()).filter(Boolean).map((line) => {
    const m = line.match(/^(.*) \| file:([\w-]+)$/);
    return m ? { name: m[1]!, file: m[2]! } : isLink(line) ? { name: line, url: line } : { name: line };
  });
export const writeFiles = (files: Attachment[]) => files.map((f) => (f.file ? `${f.name.replace(/\s+/g, " ")} | file:${f.file}` : (f.url ?? f.name))).join("\n");
