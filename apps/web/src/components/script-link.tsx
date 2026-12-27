import { SCRIPT_STATUS_LABEL, type ScriptStatus } from "@pinnacle/shared";
import { Pill, type PillTone } from "@pinnacle/ui";
import { PenLine, ScrollText } from "lucide-react";
import { Link } from "react-router";
import type { ContentItem } from "../data/content";
import { useWritesScripts } from "../data/store";

const TONE: Record<ScriptStatus, PillTone> = { draft: "mute", review: "new", changes: "warn", approved: "ok" };
export const ScriptPill = ({ status }: { status: ScriptStatus }) => <Pill tone={TONE[status]}>{SCRIPT_STATUS_LABEL[status]}</Pill>;

/** A post's script: the writing page for those who write scripts, the approved text for everyone else. */
export function ScriptLink({ item: c }: { item: ContentItem }) {
  const writes = useWritesScripts();
  if (c.id.startsWith("tmp-")) return null;
  const look = "inline-flex h-7 items-center gap-1.5 rounded-control px-1.5 fs-12 whitespace-nowrap text-ink-2 hover:bg-hover hover:text-ink";
  if (writes) return <Link to={`/scripts/${c.id}`} aria-label={`Script of ${c.title}`} className={look}>{c.scriptStatus ? <ScriptPill status={c.scriptStatus} /> : <><PenLine size={13} strokeWidth={1.5} /> Write</>}</Link>;
  if (c.scriptOk) return <Link to={`/scripts/${c.id}/print`} aria-label={`Approved script of ${c.title}`} className={look}><ScrollText size={13} strokeWidth={1.5} /> Script</Link>;
  return <span className="px-1.5 fs-12 text-ink-3">—</span>;
}
