import { CalendarDays } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type ComponentProps, type FocusEvent } from "react";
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
function DateInput({ className, value, defaultValue, onChange, onBlur, min, max, disabled, type: _type, ...rest }: ComponentProps<"input">) {
  const controlled = value !== undefined;
  const [own, setOwn] = useState(String(defaultValue ?? ""));
  const current = controlled ? String(value ?? "") : own;
  const [text, setText] = useState(toDmy(current));
  useEffect(() => setText(toDmy(current)), [current]);
  const picker = useRef<HTMLInputElement>(null);
  const emit = (iso: string) => {
    if (!controlled) setOwn(iso);
    onChange?.({ target: { value: iso }, currentTarget: { value: iso } } as unknown as ChangeEvent<HTMLInputElement>);
  };
  return (
    <span className={cn(base, "relative inline-flex items-center gap-1 pr-1", disabled && "opacity-60", className)}>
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
          const iso = e.target.value.trim() ? fromDmy(e.target.value) : "";
          if (iso !== undefined && iso !== current) emit(iso);
        }}
        onBlur={(e) => {
          setText(toDmy(current)); // a half-typed date snaps back
          onBlur?.({ ...e, target: { ...e.target, value: current } } as unknown as FocusEvent<HTMLInputElement>);
        }}
        className="h-full w-full min-w-0 bg-transparent p-0 [color:inherit] [font:inherit] outline-none placeholder:text-ink-3"
      />
      <button type="button" tabIndex={-1} disabled={disabled} aria-label="Pick a date" onClick={() => (picker.current?.showPicker ? picker.current.showPicker() : picker.current?.click())} className="grid size-6 shrink-0 place-items-center rounded text-ink-3 hover:text-ink">
        <CalendarDays size={14} strokeWidth={1.5} />
      </button>
      <input ref={picker} type="date" tabIndex={-1} aria-hidden value={current} min={min} max={max} onChange={(e) => emit(e.target.value)} className="pointer-events-none absolute right-1 bottom-0 h-0 w-0 opacity-0" />
    </span>
  );
}
