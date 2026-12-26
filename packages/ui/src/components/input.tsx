import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ChangeEvent, type ComponentProps, type FocusEvent } from "react";
import { createPortal } from "react-dom";
import { fromDmy, toDmy } from "@pinnacle/shared";
import { cn } from "../lib/cn";

const base = "h-[34px] w-full rounded-control border border-transparent bg-sunken px-3 t-dense text-ink placeholder:text-ink-3 transition-colors duration-150 hover:border-line-2 focus-visible:border-line-2 focus-visible:bg-surface";

export function Input({ className, ...props }: ComponentProps<"input">) {
  if (props.type === "date") return <DateInput className={className} {...props} />;
  return <input className={cn(base, className)} {...props} />;
}

/**
 * A date field that always reads day/month/year (30/11/2026), whatever the browser's language — the browser's own
 * date box follows its locale and shows month first in US English. Type it, or pick it from the calendar button.
 * Same contract as a native date input: `value` / `defaultValue` and `e.target.value` are "YYYY-MM-DD" ("" = none).
 */
function DateInput({ className, value, defaultValue, onChange, onBlur, min, max, disabled, type: _type, onFocus, onKeyDown, ...rest }: ComponentProps<"input">) {
  const controlled = value !== undefined;
  const [own, setOwn] = useState(String(defaultValue ?? ""));
  const current = controlled ? String(value ?? "") : own;
  const [text, setText] = useState(toDmy(current));
  useEffect(() => setText(toDmy(current)), [current]);
  const field = useRef<HTMLSpanElement>(null);
  const [picking, setPicking] = useState(false);
  const sent = useRef<string | undefined>(undefined);
  const emit = (iso: string) => {
    sent.current = iso;
    if (!controlled) setOwn(iso);
    onChange?.({ target: { value: iso }, currentTarget: { value: iso } } as unknown as ChangeEvent<HTMLInputElement>);
  };
  /** Sends what's typed, once: a short date (5/1/2026) or an emptied field counts when it's finished, not mid-edit. */
  const finish = () => {
    const iso = text.trim() ? fromDmy(text) : "";
    if (iso !== undefined && iso !== current && iso !== sent.current) emit(iso);
  };
  return (
    <span ref={field} className={cn(base, "relative inline-flex items-center gap-1 pr-1", disabled && "opacity-60", className)}>
      <input
        {...rest}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="dd/mm/yyyy"
        disabled={disabled}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const iso = e.target.value.trim().length === 10 ? fromDmy(e.target.value) : undefined;
          if (iso !== undefined && iso !== current) emit(iso);
        }}
        onFocus={(e) => { sent.current = undefined; onFocus?.(e); }}
        onKeyDown={(e) => { if (e.key === "Enter") finish(); onKeyDown?.(e); }}
        onBlur={(e) => {
          finish();
          setText(toDmy(current)); // a half-typed date snaps back
          onBlur?.({ ...e, target: { ...e.target, value: current } } as unknown as FocusEvent<HTMLInputElement>);
        }}
        className="h-full w-full min-w-0 bg-transparent p-0 [color:inherit] [font:inherit] outline-none placeholder:text-ink-3"
      />
      <button type="button" tabIndex={-1} disabled={disabled} aria-label="Pick a date" aria-expanded={picking} onClick={() => setPicking((o) => !o)} className="grid size-6 shrink-0 place-items-center rounded text-ink-3 hover:text-ink">
        <CalendarDays size={14} strokeWidth={1.5} />
      </button>
      {picking && field.current && (
        <MonthPicker anchor={field.current} value={current} min={min ? String(min) : undefined} max={max ? String(max) : undefined} onPick={(iso) => { emit(iso); setPicking(false); }} onClose={() => setPicking(false)} />
      )}
    </span>
  );
}

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * The calendar under a date field. It sits in the open dialog (so clicking it doesn't close a sheet) or the page,
 * placed by the field, and closes on a pick, a click elsewhere, Escape or scrolling.
 */
function MonthPicker({ anchor, value, min, max, onPick, onClose }: { anchor: HTMLElement; value: string; min?: string; max?: string; onPick: (iso: string) => void; onClose: () => void }) {
  const today = isoDay(new Date());
  const [month, setMonth] = useState(() => (value || today).slice(0, 7));
  const box = useRef<HTMLDivElement>(null);
  const host = (anchor.closest('[role="dialog"]') as HTMLElement | null) ?? document.body;
  const [pos, setPos] = useState<{ top: number; left: number }>();
  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const height = box.current?.offsetHeight ?? 300;
    const width = box.current?.offsetWidth ?? 260;
    const above = a.bottom + height + 8 > window.innerHeight && a.top > height + 8; // no room below: open upwards
    const top = (above ? a.top - height - 4 : a.bottom + 4) - h.top + host.scrollTop;
    const left = Math.min(a.left, window.innerWidth - width - 8) - h.left + host.scrollLeft;
    setPos({ top, left });
  }, [anchor, host]);
  useEffect(() => {
    const down = (e: PointerEvent) => !box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node) && onClose();
    // Escape closes just the calendar, not the sheet it's in.
    const key = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), onClose());
    const scroll = (e: Event) => !box.current?.contains(e.target as Node) && onClose();
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    window.addEventListener("scroll", scroll, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [anchor, onClose]);
  const first = new Date(`${month}-01T12:00:00`);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7)); // weeks start on Monday
  const days = Array.from({ length: 42 }, (_, i) => isoDay(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)));
  const shift = (n: number) => setMonth(isoDay(new Date(first.getFullYear(), first.getMonth() + n, 1)).slice(0, 7));
  const off = (d: string) => (!!min && d < min) || (!!max && d > max);
  return createPortal(
    <div
      ref={box}
      role="dialog"
      aria-label="Pick a date"
      style={{ position: "absolute", top: pos?.top ?? -9999, left: pos?.left ?? -9999, pointerEvents: "auto" }}
      className="z-[60] w-[260px] rounded-card border border-line bg-surface p-2.5 text-ink shadow-pop"
    >
      <div className="mb-1.5 flex items-center gap-1">
        <span className="t-dense flex-1 pl-1 font-semibold">{first.toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</span>
        <button type="button" aria-label="Previous month" onClick={() => shift(-1)} className="grid size-7 place-items-center rounded hover:bg-hover"><ChevronLeft size={15} strokeWidth={1.5} /></button>
        <button type="button" aria-label="Next month" onClick={() => shift(1)} className="grid size-7 place-items-center rounded hover:bg-hover"><ChevronRight size={15} strokeWidth={1.5} /></button>
      </div>
      <div className="grid grid-cols-7 text-center">
        {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((d) => <span key={d} className="py-1 font-mono fs-10.5 text-ink-3">{d}</span>)}
        {days.map((d) => (
          <button
            key={d}
            type="button"
            disabled={off(d)}
            aria-label={new Date(`${d}T12:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" })}
            aria-pressed={d === value}
            onClick={() => onPick(d)}
            className={cn(
              "m-px grid h-8 place-items-center rounded fs-12.5 hover:bg-hover disabled:pointer-events-none disabled:opacity-30",
              !d.startsWith(month) && "text-ink-3",
              d === today && "font-semibold text-signal",
              d === value && "bg-ink text-surface hover:bg-ink",
            )}
          >
            {Number(d.slice(8))}
          </button>
        ))}
      </div>
      <div className="mt-1.5 flex justify-between border-t border-line pt-1.5">
        <button type="button" onClick={() => onPick("")} className="rounded px-2 py-1 fs-12 text-ink-3 hover:bg-hover hover:text-ink">Clear</button>
        <button type="button" disabled={off(today)} onClick={() => onPick(today)} className="rounded px-2 py-1 fs-12 font-medium text-signal hover:bg-hover disabled:opacity-30">Today</button>
      </div>
    </div>,
    host,
  );
}
