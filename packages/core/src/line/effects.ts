import type { AssetNode } from "../asset-graph.ts";
import type { CompiledModel } from "../model-compiler.ts";
import type { Effects } from "./plant-flow-types.ts";

/** Fault and lifecycle effects on production: cycle derate, scrap probability, forced stop. */
export function productionEffects(
  model: CompiledModel | undefined,
  node: AssetNode,
  baseScrap: number,
): Effects {
  let derate = 1;
  let scrap =
    baseScrap +
    (model?.lifecycle?.stages.find((s) => s.name === node.lifecycleStage)?.scrap_rate_add ?? 0);
  let stop = "";
  for (const fault of model?.faults ?? []) {
    if (!node.activeFaults.has(fault.name)) continue;
    const effect = fault.production_effect;
    if (effect === "stop") stop ||= fault.name;
    else if (effect && "derate" in effect) {
      const { when } = effect;
      if (!when || node.parameters[when.parameter] === when.equals) derate *= effect.derate;
    } else if (effect && "scrap" in effect) scrap += effect.scrap;
  }
  return { derate, scrap: Math.min(1, Math.max(0, scrap)), stop };
}

/** Scale a station's pace by its speed reading over the nominal; an unreadable speed leaves it. */
export function withSpeed(effects: Effects, reading: number | undefined, nominal: number): Effects {
  if (reading === undefined) return effects;
  const factor = reading / nominal;
  if (!Number.isFinite(factor) || factor > 100)
    return { ...effects, stop: effects.stop || "overspeed" };
  if (factor < 0.01) return { ...effects, stop: effects.stop || "zero_speed" };
  return { ...effects, derate: effects.derate * factor };
}
