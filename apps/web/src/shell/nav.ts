import { accessOf, roleOf, type Area, type Role } from "@pinnacle/shared";
import { useMe } from "../data/store";
import {
  ArchiveRestore,
  BarChart3,
  Bell,
  Building2,
  CalendarDays,
  CheckSquare,
  Clapperboard,
  FileSignature,
  FileText,
  Receipt,
  TrendingUp,
  Gauge,
  FolderKanban,
  Home,
  Megaphone,
  Inbox,
  KanbanSquare,
  Settings,
  Target,
  Users,
  UsersRound,
  type LucideIcon,
} from "lucide-react";

export type CountKey = "inbox" | "pipeline" | "tasks" | "companies" | "marketing" | "contacts" | "invoices";
export type NavItem = { to: string; label: string; icon: LucideIcon; /** Its colour in the menu and on Home. */ hue: string; count?: CountKey; shortcut?: string; /** Hidden from roles with no access to it. */ area?: Area; /** Only roles that can change this area (e.g. expenses: owners and Finance). */ edit?: boolean; /** Owners / admins only. */ admin?: boolean; /** Only these roles. */ roles?: Role[] };
export type NavSection = { label?: string; items: NavItem[] };


export const NAV: NavSection[] = [
  {
    items: [
      { to: "/", label: "Home", icon: Home, hue: "#f2551c", shortcut: "G H" },
      { to: "/inbox", label: "Inbox", icon: Inbox, hue: "#0284c7", count: "inbox", shortcut: "G I", area: "sales" },
      { to: "/pipeline", label: "Pipeline", icon: KanbanSquare, hue: "#7c3aed", count: "pipeline", shortcut: "G P", area: "sales" },
      { to: "/calendar", label: "Calendar", icon: CalendarDays, hue: "#db2777" },
      { to: "/projects", label: "Projects", icon: FolderKanban, hue: "#b7791f" },
      { to: "/tasks", label: "Tasks", icon: CheckSquare, hue: "#4f46e5", count: "tasks" },
      { to: "/ad-leads", label: "Ad leads", icon: Target, hue: "#e11d62", roles: ["marketer"] },
      { to: "/post", label: "Post production", icon: Clapperboard, hue: "#c026d3", roles: ["admin", "pm", "editor"] },
    ],
  },
  {
    label: "Records",
    items: [
      { to: "/clients", label: "Photography clients", icon: Building2, hue: "var(--signal)", count: "companies", area: "sales" },
      { to: "/marketing", label: "Marketing clients", icon: Megaphone, hue: "var(--ok)", count: "marketing", area: "projects" },
      { to: "/contacts", label: "Contacts", icon: Users, hue: "#0891b2", count: "contacts", area: "sales" },
      { to: "/quotes", label: "Quotations", icon: FileSignature, hue: "#0d9488", area: "sales" },
      { to: "/invoices", label: "Invoices", icon: FileText, hue: "#16a34a", count: "invoices", area: "finance" },
    ],
  },
  {
    label: "Insights",
    items: [
      { to: "/dashboard", label: "Owner dashboard", icon: Gauge, hue: "#7c3aed", admin: true },
      { to: "/team", label: "Team & freelancers", icon: UsersRound, hue: "#0284c7", roles: ["admin", "pm", "finance"] },
      { to: "/expenses", label: "Expenses", icon: Receipt, hue: "#dc2626", area: "finance", edit: true },
      { to: "/profit", label: "Profit & loss", icon: TrendingUp, hue: "#16a34a", area: "finance", edit: true },
      { to: "/reports", label: "Reports", icon: BarChart3, hue: "#4f46e5", roles: ["admin", "sales", "finance", "marketer"] },
      { to: "/lost", label: "Lost archive", icon: ArchiveRestore, hue: "#64748b", admin: true },
      { to: "/settings", label: "Settings", icon: Settings, hue: "#64748b", roles: ["admin", "sales", "finance", "crew"] },
      // Project managers and performance marketers get their own alerts and the playbook, not the studio's settings (see app-shell).
      { to: "/settings/notifications", label: "My alerts", icon: Bell, hue: "#b7791f", roles: ["pm", "marketer", "strategist"] },
    ],
  },
];

/** Inbox unread count is the one nav count rendered in signal. */
export const SIGNAL_COUNT = new Set(["/inbox"]);

/** The menu for my role: sections without anything I can open are left out. */
export function useNav(): NavSection[] {
  const role = useMe().role;
  // Editors have one screen; anything not marked for them stays out of their menu, whatever is added later.
  if (roleOf(role) === "editor") return [{ items: NAV.flatMap((s) => s.items).filter((i) => i.roles?.includes("editor")) }];
  return NAV.map((s) => ({ ...s, items: s.items.filter((i) => (!i.area || accessOf(role, i.area) !== "none") && (!i.edit || !i.area || accessOf(role, i.area) === "edit") && (!i.admin || roleOf(role) === "admin") && (!i.roles || i.roles.includes(roleOf(role)))) })).filter((s) => s.items.length);
}
