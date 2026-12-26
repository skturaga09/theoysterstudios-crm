import type { Priority, TaskStatus } from "@pinnacle/shared";

/** What each colour means, the same on every screen. Tailwind only finds whole class names, so they are written out. */
export const TASK_STATUS_TINT: Record<TaskStatus, string> = {
  todo: "tint-[#64748b]",
  in_progress: "tint-[#0284c7]",
  review: "tint-[#7c3aed]",
  pending: "tint-[#b7791f]",
  done: "tint-[#16a34a]",
};
export const PRIORITY_TINT: Record<Priority, string> = { urgent: "tint-[#dc2626]", high: "tint-[#ea580c]", normal: "tint-[#0891b2]", low: "tint-[#64748b]" };
export const DUE_TINT = { overdue: "tint-[#dc2626]", today: "tint-[#ea580c]", upcoming: "tint-[#0284c7]", done: "tint-[#16a34a]" } as const;
/** With one of the above on a Select: the dropdown itself takes the colour. */
export const TINTED_SELECT = "rounded-control [&>select]:bg-transparent [&>select]:text-inherit";

/** Open stages in pipeline order, so stages the studio renames or adds get a colour too. */
const STAGE_HUES = ["#0284c7", "#4f46e5", "#7c3aed", "#b7791f", "#db2777", "#0d9488"];
export const stageHue = (index: number) => STAGE_HUES[index % STAGE_HUES.length]!;
