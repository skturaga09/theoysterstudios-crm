import type { ContentStatus, ScriptStatus } from "@pinnacle/shared";
import { toast } from "@pinnacle/ui";
import { useEffect } from "react";
import { create } from "zustand";
import { api } from "../lib/api";
import { changesBetween, confirmChange } from "../lib/confirm-change";
import { IS_DEMO } from "../lib/demo";
import { useCrm } from "./store";

/** One post on a marketing client's content calendar. The table, calendar and kanban all read this one list. */
export type ContentItem = {
  id: string;
  companyId: string;
  title: string;
  person?: string;
  type: string;
  shootDate?: string;
  publishDate?: string;
  status: ContentStatus;
  driveUrl?: string;
  /** Post production: on that list once it has a PP number (given by the API with its first editor). */
  postNo?: string;
  editorId?: string;
  assignedAt?: string;
  /** When it was marked uploaded (since December 2026). */
  publishedAt?: string;
  deadline?: string;
  rawUrl?: string;
  scriptUrl?: string;
  /** Where its script in the CRM stands, and its latest approved version; set by the API. */
  scriptStatus?: ScriptStatus;
  scriptOk?: number;
  referenceUrl?: string;
  caption?: string;
  position?: number;
  month?: string;
  extra?: Record<string, string>;
  createdAt: string;
};

/** The month a post is planned in: set explicitly, else its publish date's, else when it was added. */
export const monthOf = (c: ContentItem) => c.month ?? (c.publishDate ?? c.createdAt).slice(0, 7);

const day = (n: number) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const DEMO_EDITOR = "nd";
const DEMO: ContentItem[] = [
  ["Heart health tips", "Dr. Meera", "Reel", -4, -2, "published"],
  ["New facility tour", "Dr. Rajesh", "Video", 1, 3, "approval"],
  ["Post-surgery care", "Dr. Meera", "Carousel", -1, 6, "editing"],
  ["Monsoon health", "Dr. Rajesh", "Static post", undefined, 9, "planning"],
  ["Doctor interview", "Dr. Meera", "Reel", 4, 12, "shooting"],
  ["Navarathri carousel", undefined, "Carousel", undefined, 5, "ready"],
].map(([title, person, type, shoot, publish, status], i) => ({
  id: `ct-${i}`,
  companyId: "ora",
  title: title as string,
  person: person as string | undefined,
  type: type as string,
  shootDate: shoot === undefined ? undefined : day(shoot as number),
  publishDate: day(publish as number),
  status: status as ContentStatus,
  createdAt: new Date().toISOString(),
  // The demo's Post production list: one late, one due today, one waiting for approval, one done.
  ...([0, 1, 2, 5].includes(i) && { postNo: `PP-000${[0, 1, 2, 5].indexOf(i) + 1}`, editorId: DEMO_EDITOR, assignedAt: day(-6), deadline: day([-3, 0, -1, 0, 0, 4][i]!), rawUrl: "https://drive.google.com/drive/folders/1demoRawFootage" }),
}));

export const useContent = create<{ items: ContentItem[]; loaded: boolean }>(() => ({ items: [], loaded: false }));

const fetchContent = () => api<ContentItem[]>("/content?limit=2000").then((items) => useContent.setState({ items, loaded: true }));
/** Reads the list again, so a screen left open shows what the rest of the team changed. */
export const refreshContent = () => (IS_DEMO ? undefined : void fetchContent().catch(() => {}));

/** All content, loaded the first time a screen asks for it. */
export function useContentItems() {
  const items = useContent((s) => s.items);
  const loaded = useContent((s) => s.loaded);
  useEffect(() => {
    if (loaded) return;
    if (IS_DEMO) return void useContent.setState({ items: DEMO, loaded: true });
    fetchContent().catch(() => useContent.setState({ loaded: true }));
  }, [loaded]);
  return items;
}

/** Adds a post; shows it straight away and swaps in the saved one. */
export async function addContent(item: Omit<ContentItem, "id" | "createdAt">) {
  const temp: ContentItem = { ...item, id: `tmp-${Date.now()}`, createdAt: new Date().toISOString() };
  useContent.setState((s) => ({ items: [...s.items, temp] }));
  if (IS_DEMO) return temp;
  try {
    const saved = await api<ContentItem>("/content", { method: "POST", body: item });
    useContent.setState((s) => ({ items: s.items.map((x) => (x.id === temp.id ? saved : x)) }));
    return saved;
  } catch (e) {
    useContent.setState((s) => ({ items: s.items.filter((x) => x.id !== temp.id) }));
    toast(`Couldn't add it — ${(e as Error).message}`);
  }
}

/** Said in the warning, not a block: a client's reel or video goes to a shoot or an editor before its script is approved. */
export function scriptWarning(c: ContentItem | undefined, patch: Partial<ContentItem>) {
  if (!c || !["Reel", "Video"].includes(c.type) || c.scriptStatus === "approved" || c.scriptUrl || patch.scriptUrl) return;
  const starts = (patch.status === "shooting" && c.status === "planning") || (patch.status === "editing" && (c.status === "planning" || c.status === "shooting"));
  if (!starts && !(patch.editorId && patch.editorId !== c.editorId)) return;
  if (useCrm.getState().companies.find((x) => x.id === c.companyId)?.business !== "marketing") return;
  return c.scriptStatus ? "Its script isn't approved yet." : "It has no script yet.";
}

/** Changes a post everywhere at once, after a warning (`asked`: already shown); `undefined` clears a field. False if cancelled. */
export async function updateContent(id: string, patch: Partial<Omit<ContentItem, "id" | "companyId" | "createdAt">>, asked?: boolean) {
  const was = useContent.getState().items.find((x) => x.id === id);
  if (!asked && !(await confirmChange(was?.title ?? "this post", changesBetween(was, patch), scriptWarning(was, patch)))) return false;
  const prev = useContent.getState().items;
  // The client's own columns change one by one, as in the API; "" clears one.
  const merged = (x: ContentItem) => patch.extra && { extra: Object.fromEntries(Object.entries({ ...x.extra, ...patch.extra }).filter(([, v]) => v)) };
  useContent.setState({ items: prev.map((x) => (x.id === id ? { ...x, ...patch, ...merged(x) } : x)) });
  if (IS_DEMO || id.startsWith("tmp-")) return true;
  // Dates and the link clear with null; text fields clear to "".
  const nullable = new Set(["shootDate", "publishDate", "driveUrl", "editorId", "deadline", "rawUrl", "scriptUrl", "referenceUrl", "postNo"]);
  const body = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v === undefined || v === "" ? (nullable.has(k) ? null : "") : v]));
  api<ContentItem>(`/content/${id}`, { method: "PATCH", body, confirmed: "asked" }).then(
    // The API gives a video its PP number and the day it was given to an editor.
    ({ postNo, assignedAt }) => "editorId" in patch && useContent.setState((s) => ({ items: s.items.map((x) => (x.id === id ? { ...x, postNo, assignedAt } : x)) })),
    (e: Error) => {
      useContent.setState({ items: prev });
      toast(`Couldn't save — ${e.message}`);
    },
  );
  return true;
}

export function removeContent(id: string) {
  const prev = useContent.getState().items;
  useContent.setState({ items: prev.filter((x) => x.id !== id) });
  if (IS_DEMO) return;
  api(`/content/${id}`, { method: "DELETE", confirmed: "asked" }).catch((e: Error) => {
    useContent.setState({ items: prev });
    toast(`Couldn't delete — ${e.message}`);
  });
}
