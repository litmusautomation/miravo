import type { EngineStateSnapshot } from "@miravo/core";
import type { LoadedTemplate } from "@miravo/shared";
import { errorResponse } from "../../admin-responses.ts";

/** The slice of the engine that apply needs to resolve what is running. */
export interface RunningFactoryEngine {
  getState(): EngineStateSnapshot;
  getLoadedTemplates(): readonly LoadedTemplate[];
}

interface RunningStandaloneAsset {
  readonly assetId: string;
  readonly modelName: string;
}

export function resolveFactoryName(
  engine: Pick<RunningFactoryEngine, "getState">,
  override?: string | undefined,
): string {
  return override ?? engine.getState().factoryName;
}

export function findRunningTemplate(
  engine: RunningFactoryEngine,
  templateId: string,
): LoadedTemplate | Response {
  const loaded = engine.getLoadedTemplates();
  const match = loaded.find((template) => template.templateId === templateId);
  if (match) return match;
  const running = loaded.map((template) => template.templateId).join(", ") || "none";
  return errorResponse(
    "INVALID_REQUEST",
    `Template "${templateId}" is not running.`,
    `Load it into the factory first, then apply. Running templates: ${running}.`,
  );
}

export function findRunningStandaloneAsset(
  engine: RunningFactoryEngine,
  assetId: string,
): RunningStandaloneAsset | Response {
  const asset = engine.getState().assets.find((candidate) => candidate.id === assetId);
  if (!asset) {
    return errorResponse(
      "INVALID_REQUEST",
      `Asset "${assetId}" is not running.`,
      "Spawn the asset in the factory first, then apply.",
    );
  }
  const owner = engine.getLoadedTemplates().find((template) => template.assetIds.includes(assetId));
  if (owner) {
    return errorResponse(
      "INVALID_REQUEST",
      `Asset "${assetId}" belongs to template "${owner.templateId}".`,
      `Apply the template "${owner.templateId}" instead. Only standalone assets apply on their own.`,
    );
  }
  return { assetId, modelName: asset.model };
}
