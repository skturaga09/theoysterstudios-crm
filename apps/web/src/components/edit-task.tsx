import { Button } from "@pinnacle/ui";
import { Pencil } from "lucide-react";
import { ME_ID } from "../data/seed";
import { useAccess } from "../data/store";
import type { Task } from "../data/types";
import { useUi } from "../lib/ui-store";

/** Admins and project managers run every task; everyone else changes the ones given to them. The server checks the same. */
export const useCanEditTask = (t: Task) => useAccess("projects") === "edit" || t.assigneeId === ME_ID;

/** The task's due time in India, as 18:00. */
export const dueClock = (t: Task) => new Date(t.dueAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
/** Another day, same time. */
export const dueOnDay = (t: Task, day: string) => `${day}T${dueClock(t)}:00+05:30`;

/** The pencil beside a task, wherever tasks are listed: opens all its details to change. */
export function EditTask({ t }: { t: Task }) {
  if (!useCanEditTask(t)) return null;
  return (
    <Button type="button" size="icon-sm" variant="ghost" aria-label={`Edit ${t.title}`} title="Edit task" onClick={() => useUi.getState().openComposer("task", { taskId: t.id })}>
      <Pencil strokeWidth={1.5} />
    </Button>
  );
}
