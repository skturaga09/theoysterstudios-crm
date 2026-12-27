import type { ScriptPart, ScriptPrefs, ScriptStatus } from "@pinnacle/shared";
import { useContent } from "./content";

type By = { by: string; byName: string; at: string };
export type ScriptVersion = { n: number; parts: ScriptPart[]; sent: By; decision?: "approved" | "changes"; decided?: By };
/** A post's script. Whoever doesn't write scripts gets only the approved `parts` and their version. */
export type Script = {
  id: string;
  companyId: string;
  rev: number;
  status: ScriptStatus;
  parts: ScriptPart[];
  versions: ScriptVersion[];
  inputs?: ({ id: string; text: string; links: string[]; givenBy: string; givenOn: string } & By)[];
  comments?: ({ id: string; text: string } & By)[];
  reviewers?: string[];
  edited?: By;
  prefs?: ScriptPrefs;
  /** Who last had Gemini write a draft. */
  ai?: By;
  /** The studio's Gemini key is saved, so "Draft with AI" works. */
  canDraft?: boolean;
  /** The approved script is being reworked. */
  changing?: boolean;
};

export type AiDraft = { parts: ScriptPart[]; hooks: string[]; ai: By };

export const approvedVersion = (s: Script) => s.versions.findLast((v) => v.decision === "approved");

/** Shows the script's new standing on the calendar and Post production without loading every post again. */
export const showOnCalendar = (s: Script) =>
  useContent.setState((x) => ({ items: x.items.map((c) => (c.id === s.id && s.rev ? { ...c, scriptStatus: s.status, scriptOk: approvedVersion(s)?.n } : c)) }));
