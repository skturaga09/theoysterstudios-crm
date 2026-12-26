import { StageMeter } from "@pinnacle/ui";
import { stagesFor } from "../../data/pipeline";
import { useCrm } from "../../data/store";
import type { Deal } from "../../data/types";
import { stageHue } from "../../lib/colors";

/** The stage meter for a deal, using its business's stages. */
export function DealStage({ deal, label, colored }: { deal: Deal; label?: boolean; colored?: boolean }) {
  const pipelines = useCrm((s) => s.pipelines);
  const stages = stagesFor(pipelines, deal.business);
  return <StageMeter stage={deal.stage} stages={stages} label={label} hue={colored ? stageHue(Math.max(0, stages.findIndex((s) => s.id === deal.stage))) : undefined} />;
}
