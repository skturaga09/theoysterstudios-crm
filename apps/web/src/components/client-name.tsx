import { Input, toast } from "@pinnacle/ui";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { useCanEdit, useCrm } from "../data/store";
import type { Company } from "../data/types";
import { api } from "../lib/api";
import { confirmChange } from "../lib/confirm-change";
import { IS_DEMO } from "../lib/demo";

/** A client's name as a page title, with a pencil to rename it (for whoever may change the client). */
export function ClientName({ c }: { c: Company }) {
  const canEdit = useCanEdit(c.ownerId);
  const [editing, setEditing] = useState(false);
  const save = async (raw: string) => {
    setEditing(false);
    const name = raw.trim();
    if (!name || name === c.name) return;
    let companies = useCrm.getState().companies;
    if (companies.some((x) => x.id !== c.id && x.name.trim().toLowerCase() === name.toLowerCase())) return toast(`Another client is already called ${name}`);
    if (!(await confirmChange(c.name, [{ label: "Name", from: c.name, to: name }]))) return;
    companies = useCrm.getState().companies;
    useCrm.setState({ companies: companies.map((x) => (x.id === c.id ? { ...x, name } : x)) });
    if (IS_DEMO) return toast("Name changed");
    try {
      await api(`/companies/${c.id}`, { method: "PATCH", body: { name }, confirmed: "asked" });
      toast("Name changed");
    } catch (e) {
      useCrm.setState({ companies });
      toast(`Couldn't rename — ${(e as Error).message}`);
    }
  };
  if (editing)
    return (
      <Input
        autoFocus
        aria-label="Client name"
        defaultValue={c.name}
        maxLength={120}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setEditing(false); }}
        onBlur={(e) => void save(e.target.value)}
        className="h-auto max-w-[520px] py-1 font-serif fs-30"
      />
    );
  return (
    <span className="group inline-flex items-center gap-2">
      {c.name}
      {canEdit && (
        <button type="button" onClick={() => setEditing(true)} aria-label={`Rename ${c.name}`} title="Rename" className="grid size-8 place-items-center rounded-full text-ink-3 opacity-60 transition-opacity group-hover:opacity-100 hover:bg-hover hover:text-ink">
          <Pencil size={16} strokeWidth={1.5} />
        </button>
      )}
    </span>
  );
}
