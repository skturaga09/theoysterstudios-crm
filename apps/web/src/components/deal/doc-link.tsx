import { confirmDialog, Input, toast } from "@pinnacle/ui";
import { FolderOpen, Pencil, Plus, X } from "lucide-react";
import { useState } from "react";
import { useCanEdit, useCrm } from "../../data/store";
import type { Deal } from "../../data/types";
import { LinkViewer } from "../task-links";

/**
 * A lead's Google Drive link (quotation, brief, contract — a file or a whole folder). Kept in `quoteUrl`.
 * Opens in the CRM's viewer; anyone who can edit the lead can add, change or remove it.
 */
export function DocLink({ deal }: { deal: Deal }) {
  const canEdit = useCanEdit(deal.ownerId);
  const [editing, setEditing] = useState(false);
  const [viewing, setViewing] = useState(false);
  const url = deal.quoteUrl ?? undefined;

  if (editing)
    return (
      <Input
        autoFocus
        aria-label="Drive link for quotations and documents"
        defaultValue={url ?? ""}
        placeholder="Paste the Google Drive link (file or folder)"
        className="h-7 w-[280px] max-w-full fs-12"
        onKeyDown={(e) => {
          if (e.key === "Escape") setEditing(false);
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={async (e) => {
          const v = e.target.value.trim();
          setEditing(false);
          if (v === (url ?? "")) return;
          if (!v) return void ((await useCrm.getState().updateDeal(deal.id, { quoteUrl: null })) && toast("Link removed"));
          if (!/^https:\/\/\S+$/.test(v)) return void toast("Paste a full link, starting https://");
          if (await useCrm.getState().updateDeal(deal.id, { quoteUrl: v })) toast(url ? "Link updated" : "Link added");
        }}
      />
    );

  if (!url)
    return canEdit ? (
      <button type="button" onClick={() => setEditing(true)} className="inline-flex items-center gap-1 rounded-full border border-dashed border-line-2 px-2.5 py-0.5 fs-11.5 text-ink-2 hover:border-ink-3 hover:text-ink">
        <Plus size={12} strokeWidth={1.75} /> Drive link
      </button>
    ) : null;

  return (
    <span className="inline-flex items-center gap-0.5 rounded-full bg-signal-wash py-0.5 pr-1 pl-2.5 fs-11.5 text-signal">
      <button type="button" onClick={() => setViewing(true)} title={url} className="inline-flex items-center gap-1 font-medium hover:underline">
        <FolderOpen size={12} strokeWidth={1.75} /> Quotation & docs
      </button>
      {canEdit && (
        <>
          <button type="button" aria-label="Change the Drive link" title="Change the link" onClick={() => setEditing(true)} className="ml-1 grid size-4 place-items-center rounded-full hover:bg-surface"><Pencil size={10} strokeWidth={2} /></button>
          <button type="button" aria-label="Remove the Drive link" title="Remove the link" onClick={async () => { if (await confirmDialog({ title: "Remove the Drive link?", body: "The quotation & documents link comes off this deal. The Drive folder itself isn't touched.", confirm: "Remove link" })) { void useCrm.getState().updateDeal(deal.id, { quoteUrl: null }, true); toast("Link removed"); } }} className="grid size-4 place-items-center rounded-full hover:bg-surface"><X size={10} strokeWidth={2} /></button>
        </>
      )}
      <LinkViewer url={viewing ? url : undefined} label={`${deal.title} · quotation & documents`} onClose={() => setViewing(false)} />
    </span>
  );
}
