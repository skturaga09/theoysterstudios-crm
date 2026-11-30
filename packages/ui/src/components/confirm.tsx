import * as D from "@radix-ui/react-dialog";
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { create } from "zustand";
import { Button } from "./button";

type Ask = { title: string; body: ReactNode; confirm: string; resolve: (ok: boolean) => void };
const useConfirm = create<{ ask?: Ask }>(() => ({}));

/** A warning the person must answer before something destructive happens. Resolves true only on the red button. */
export const confirmDialog = (o: Omit<Ask, "resolve">) =>
  new Promise<boolean>((resolve) => {
    useConfirm.getState().ask?.resolve(false);
    useConfirm.setState({ ask: { ...o, resolve } });
  });

/** Mount once, next to <Toaster />. Cancel is focused first, so Enter never deletes by accident. */
export function Confirmer() {
  const ask = useConfirm((s) => s.ask);
  const answer = (ok: boolean) => {
    ask?.resolve(ok);
    useConfirm.setState({ ask: undefined });
  };
  return (
    <D.Root open={!!ask} onOpenChange={(o) => !o && answer(false)}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[2px]" />
        <D.Content role="alertdialog" className="fixed top-1/2 left-1/2 z-50 w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-card bg-surface p-5 shadow-pop">
          <div className="flex gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-risk-wash text-risk"><TriangleAlert size={18} strokeWidth={1.75} /></span>
            <div className="min-w-0 flex-1">
              <D.Title className="m-0 fs-16 font-semibold text-ink">{ask?.title}</D.Title>
              <D.Description asChild><div className="t-dense mt-1.5 text-ink-2">{ask?.body}</div></D.Description>
            </div>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button autoFocus onClick={() => answer(false)}>Cancel</Button>
            <Button onClick={() => answer(true)} className="border-transparent bg-risk text-white hover:bg-risk hover:brightness-95">{ask?.confirm}</Button>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
