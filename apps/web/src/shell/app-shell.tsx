import { CommandMenu, dur, ease } from "@pinnacle/ui";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { Composers } from "../components/composers";
import { DealSheet } from "../components/deal/deal-sheet";
import { useLiveArrivals } from "../data/live";
import { useIsEditor, useIsMarketer, useIsPm, useWorksOnContent } from "../data/store";
import { useCommandGroups } from "./command-groups";
import { Sidebar } from "./sidebar";
import { TopBar } from "./top-bar";
import { useGlobalShortcuts } from "./use-shortcuts";

const pageKey = (path: string) => {
  const first = path.split("/")[1] ?? "";
  return first === "inbox" || first === "settings" ? first : path;
};

export function AppShell() {
  const { pathname } = useLocation();
  useGlobalShortcuts();
  useLiveArrivals();
  const groups = useCommandGroups();
  const [drawer, setDrawer] = useState(false);
  const editor = useIsEditor();
  const pm = useIsPm();
  const marketer = useWorksOnContent();
  const adsRole = useIsMarketer();
  // Any other address an editor types or follows leads back to their one screen.
  if (editor && pathname !== "/post") return <Navigate to="/post" replace />;
  if ((pm || marketer) && /^\/settings(?!\/(notifications|playbook)$)/.test(pathname)) return <Navigate to="/" replace />;
  if (pm && pathname.startsWith("/reports")) return <Navigate to="/" replace />;
  // A client opens as its content workspace for them; the sales and money screens aren't theirs.
  if (marketer && /^\/clients\/./.test(pathname)) return <Navigate to={pathname.replace("/clients/", "/marketing/")} replace />;
  if (marketer && /^\/(clients|pipeline|deals|inbox|contacts|quotes|invoices|team)(\/|$)/.test(pathname)) return <Navigate to="/" replace />;
  if (marketer && !adsRole && /^\/(ad-leads|reports)/.test(pathname)) return <Navigate to="/" replace />;

  return (
    <div className="grid h-dvh grid-cols-1 grid-rows-[minmax(0,1fr)] overflow-hidden bg-bg lg:grid-cols-[calc(232px*var(--fs,1))_minmax(0,1fr)] print:block print:h-auto print:overflow-visible">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[70] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>

      <aside className="hidden border-r border-line lg:block print:hidden">
        <Sidebar />
      </aside>

      {/* Mobile drawer */}
      <AnimatePresence>
        {drawer && (
          <>
            <motion.div
              className="fixed inset-0 z-40 bg-[var(--scrim)] lg:hidden"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: dur.fast }}
              onClick={() => setDrawer(false)}
            />
            <motion.aside
              className="fixed inset-y-0 left-0 z-50 w-[264px] border-r border-line shadow-pop lg:hidden"
              initial={{ x: "-100%" }}
              animate={{ x: 0 }}
              exit={{ x: "-100%" }}
              transition={{ duration: dur.base, ease: ease.out }}
              onKeyDown={(e) => e.key === "Escape" && setDrawer(false)}
            >
              <Sidebar onNavigate={() => setDrawer(false)} />
            </motion.aside>
          </>
        )}
      </AnimatePresence>

      <div className="flex min-w-0 flex-col overflow-hidden print:overflow-visible">
        <div className="contents print:hidden"><TopBar onMenu={() => setDrawer(true)} /></div>
        <main id="main" className="min-h-0 flex-1 overflow-y-auto print:overflow-visible">
          <div className="mx-auto w-full max-w-[1320px] px-4 pt-7 pb-16 md:px-8">
            {/* Each screen fades and rises in. Keyed by screen, so moving between conversations or settings sections doesn't replay it. */}
            <motion.div key={pageKey(pathname)} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: dur.base, ease: ease.out }}>
              <Outlet />
            </motion.div>
          </div>
        </main>
      </div>

      <CommandMenu groups={groups} />
      {!editor && <DealSheet />}
      {!editor && <Composers />}
    </div>
  );
}
