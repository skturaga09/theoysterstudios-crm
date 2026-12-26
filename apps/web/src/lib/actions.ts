import { formatCompact, type Stage, stageIn } from "@pinnacle/shared";
import { toast } from "@pinnacle/ui";
import { canEditNow, useCrm } from "../data/store";
import { confirmChange } from "./confirm-change";
import { useUi } from "./ui-store";

/** Stage change from anywhere, after a warning: writes an activity, undoable for 3.2s, Won pulses once. */
export async function changeStage(dealId: string, stage: Stage, index?: number) {
  const deal = useCrm.getState().deals.find((d) => d.id === dealId);
  if (!deal) return;
  if (!canEditNow(deal.ownerId)) return void toast("Only the deal's owner or a manager can move it");
  const same = deal.stage === stage;
  const name = (st: Stage) => stageIn(useCrm.getState().pipelines, deal.business, st).label;
  const sure = await confirmChange(
    deal.title,
    [same ? { label: "Place in the column" } : { label: "Stage", from: name(deal.stage), to: name(stage) }],
    same ? undefined : stage === "won" ? "This confirms the booking: they become a client, and the project starts with its checklist." : stage === "lost" ? "It leaves the pipeline and moves to the Lost archive." : undefined,
  );
  if (!sure) return;
  const undo = useCrm.getState().moveDeal(dealId, stage, index);
  if (same) return;
  if (stage === "won") {
    useUi.setState({ wonPulse: dealId });
    window.setTimeout(() => useUi.setState({ wonPulse: undefined }), 700);
  }
  toast(
    stage === "won"
      ? `${stageIn(useCrm.getState().pipelines, deal.business, "won").label} · ${deal.title} · ${formatCompact(deal.valuePaise)}`
      : stage === "lost"
        ? `Marked lost · ${deal.title}`
        : `Moved to ${stageIn(useCrm.getState().pipelines, deal.business, stage).label} · ${deal.title}`,
    { action: { label: "Undo", onClick: undo } },
  );
}
