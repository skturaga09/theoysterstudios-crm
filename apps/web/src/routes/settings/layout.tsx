import { cn, spring } from "@pinnacle/ui";
import { motion } from "motion/react";
import { ArrowDownUp, Bell, BookOpen, Building, KanbanSquare, ListChecks, Package, Plug, Route, Users } from "lucide-react";
import type { ReactNode } from "react";
import { NavLink, Outlet } from "react-router";
import { PageHeader } from "../../components/page-header";
import { useWorksOnContent, useIsPm, useWorkspace } from "../../data/store";

export const SECTIONS = [
  { to: "playbook", label: "Playbook", icon: BookOpen },
  { to: "workspace", label: "Workspace", icon: Building },
  { to: "team", label: "Team & access", icon: Users, admin: true },
  { to: "pipeline", label: "Pipelines & stages", icon: KanbanSquare },
  { to: "templates", label: "Project templates", icon: ListChecks },
  { to: "packages", label: "Packages & payments", icon: Package },
  { to: "integrations", label: "Integrations", icon: Plug, admin: true },
  { to: "routing", label: "Lead routing", icon: Route },
  { to: "notifications", label: "Notifications", icon: Bell },
  { to: "data", label: "Import & export", icon: ArrowDownUp, admin: true },
] as const;

export function SettingsLayout() {
  const studioName = useWorkspace().studioName;
  const few = [useIsPm(), useWorksOnContent()].some(Boolean); // the shell keeps them out of the other sections
  return (
    <>
      <PageHeader eyebrow={studioName} title={few ? "Alerts & playbook" : "Settings"} />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-12">
        <nav aria-label="Settings" className="-mx-4 overflow-x-auto px-4 lg:mx-0 lg:overflow-visible lg:px-0">
          <ul className="m-0 flex list-none gap-1 p-0 lg:sticky lg:top-0 lg:flex-col">
            {SECTIONS.filter((s) => !few || s.to === "notifications" || s.to === "playbook").map((s) => (
              <li key={s.to} className="shrink-0">
                <NavLink
                  to={s.to}
                  className={({ isActive }) =>
                    cn(
                      "relative isolate flex h-8 items-center gap-2 rounded-control px-2.5 t-dense whitespace-nowrap transition-colors duration-150",
                      isActive ? "font-medium text-ink" : "text-ink-2 hover:bg-hover hover:text-ink",
                    )
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && <motion.span layoutId="settings-active" aria-hidden className="absolute inset-0 -z-[1] rounded-control bg-surface shadow-rest" transition={spring.snappy} />}
                      <s.icon size={16} strokeWidth={1.5} aria-hidden className="shrink-0 text-ink-3" />
                      {s.label}
                      {"admin" in s && <span className="font-mono fs-10 text-ink-3">ADMIN</span>}
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 max-w-[880px]">
          <Outlet />
        </div>
      </div>
    </>
  );
}

export function SettingsHeader({ title, body, action }: { title: string; body?: ReactNode; action?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end gap-4 border-b border-line pb-5">
      <div className="min-w-0 flex-1">
        <h2 className="t-sheet m-0">{title}</h2>
        {body && <p className="t-dense m-0 mt-2 max-w-[64ch] text-ink-2">{body}</p>}
      </div>
      {action}
    </header>
  );
}
