import * as D from "@radix-ui/react-dialog";
import { TriangleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { create } from "zustand";
import { cn } from "../lib/cn";
import { Button } from "./button";
import { Input } from "./input";
import { Select } from "./select";

type Ask = { title: string; body: ReactNode; confirm: string; /** "change" for an update: calmer than a delete. */ tone?: "change"; at: number; resolve: (ok: boolean) => void };
const useConfirm = create<{ ask?: Ask }>(() => ({}));

/** A warning the person must answer before something destructive happens. Resolves true only on the red button. */
export const confirmDialog = (o: Omit<Ask, "resolve" | "at">) =>
  new Promise<boolean>((resolve) => {
    useConfirm.getState().ask?.resolve(false);
    useConfirm.setState({ ask: { ...o, at: Date.now(), resolve } });
  });

/** Resolves once no warning is open (at once if none is). */
export const confirmClosed = () =>
  new Promise<void>((resolve) => {
    if (!useConfirm.getState().ask) return resolve();
    const off = useConfirm.subscribe((s) => { if (!s.ask) { off(); resolve(); } });
  });

/** Mount once, next to <Toaster />. For a delete, Cancel is focused first, so Enter never deletes by accident. */
export function Confirmer() {
  const ask = useConfirm((s) => s.ask);
  const change = ask?.tone === "change";
  const answer = (ok: boolean) => {
    // The Enter or double-click that opened the warning must not also answer it.
    if (ok && ask && Date.now() - ask.at < 350) return;
    ask?.resolve(ok);
    useConfirm.setState({ ask: undefined });
  };
  return (
    <D.Root open={!!ask} onOpenChange={(o) => !o && answer(false)}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[2px]" />
        <D.Content role="alertdialog" className="fixed top-1/2 left-1/2 z-50 w-[min(440px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-card bg-surface p-5 shadow-pop">
          <div className="flex gap-3">
            <span className={cn("grid size-9 shrink-0 place-items-center rounded-full", change ? "bg-warn-wash text-warn" : "bg-risk-wash text-risk")}><TriangleAlert size={18} strokeWidth={1.75} /></span>
            <div className="min-w-0 flex-1">
              <D.Title className="m-0 fs-16 font-semibold text-ink">{ask?.title}</D.Title>
              <D.Description asChild><div className="t-dense mt-1.5 text-ink-2">{ask?.body}</div></D.Description>
            </div>
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button autoFocus={!change} onClick={() => answer(false)}>Cancel</Button>
            <Button autoFocus={change} variant={change ? "ink" : undefined} onClick={() => answer(true)} className={change ? undefined : "border-transparent bg-risk text-white hover:bg-risk hover:brightness-95"}>{ask?.confirm}</Button>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

type AskText = { title: string; label: string; value?: string; placeholder?: string; hint?: ReactNode; maxLength?: number; confirm: string; choice?: Choice; resolve: (a: { text: string; choice: string } | undefined) => void };
type Choice = { label: string; value: string; options: Record<string, string> };
const useAskText = create<{ ask?: AskText }>(() => ({}));

/** Asks for a short piece of text (e.g. a column name) in our own dialog. Resolves the trimmed text, or undefined on Cancel. */
export const textDialog = async (o: Omit<AskText, "resolve" | "choice">) => (await textChoiceDialog(o))?.text;

/** The same dialog with one choice under the text (e.g. a column's name and its type). */
export const textChoiceDialog = (o: Omit<AskText, "resolve">) =>
  new Promise<{ text: string; choice: string } | undefined>((resolve) => {
    useAskText.getState().ask?.resolve(undefined);
    useAskText.setState({ ask: { ...o, resolve } });
  });

/** Mount once, next to <Confirmer />. */
export function TextAsker() {
  const ask = useAskText((s) => s.ask);
  const answer: AskText["resolve"] = (a) => {
    ask?.resolve(a);
    useAskText.setState({ ask: undefined });
  };
  return (
    <D.Root open={!!ask} onOpenChange={(o) => !o && answer(undefined)}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-[var(--scrim)] backdrop-blur-[2px]" />
        <D.Content className="fixed top-1/2 left-1/2 z-50 w-[min(420px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-card bg-surface p-5 shadow-pop">
          {ask && <TextForm key={ask.title + (ask.value ?? "")} ask={ask} answer={answer} />}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

function TextForm({ ask, answer }: { ask: AskText; answer: AskText["resolve"] }) {
  const [text, setText] = useState(ask.value ?? "");
  const [choice, setChoice] = useState(ask.choice?.value ?? "");
  return (
    <form onSubmit={(e) => { e.preventDefault(); answer({ text: text.trim(), choice }); }}>
      <D.Title className="m-0 fs-16 font-semibold text-ink">{ask.title}</D.Title>
      <label className="mt-3 block">
        <span className="t-meta mb-1 block text-ink-3">{ask.label}</span>
        <Input autoFocus value={text} placeholder={ask.placeholder} maxLength={ask.maxLength ?? 40} onChange={(e) => setText(e.target.value)} />
      </label>
      {ask.choice && (
        <label className="mt-3 block">
          <span className="t-meta mb-1 block text-ink-3">{ask.choice.label}</span>
          <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
            {Object.entries(ask.choice.options).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </label>
      )}
      <D.Description asChild><div className="t-meta mt-1.5 text-ink-3">{ask.hint}</div></D.Description>
      <div className="mt-5 flex justify-end gap-2">
        <Button type="button" onClick={() => answer(undefined)}>Cancel</Button>
        <Button type="submit" variant="ink">{ask.confirm}</Button>
      </div>
    </form>
  );
}
