import type { z } from "zod";
import { MiravoError } from "../errors.ts";
import type { MiravoTemplateSchema } from "../schemas/template.ts";

type Template = z.infer<typeof MiravoTemplateSchema>;
type NamespaceScope = { areaName: string; lineName: string; assetId: string };

export interface NamespaceSlot {
  readonly key: string;
  readonly placeholder: string;
}

export function getNamespaceSlots(template: Template): readonly NamespaceSlot[] {
  const namespace = template.namespace;
  if (!namespace) return [];

  if ("enterprise" in namespace) {
    return [
      { key: "enterprise", placeholder: "<>" },
      { key: "site", placeholder: "<>" },
      { key: "area", placeholder: "<>" },
      { key: "line", placeholder: "<>" },
      { key: "asset", placeholder: "<>" },
    ];
  }

  return [
    { key: "prefix", placeholder: "<>" },
    { key: "area", placeholder: "<>" },
    { key: "line", placeholder: "<>" },
    { key: "asset", placeholder: "<>" },
  ];
}

export function resolveNamespaceValues(
  template: Template,
  scope: NamespaceScope,
): ReadonlyArray<{ key: string; value: string }> {
  const namespace = template.namespace;
  if (!namespace) return [];

  if (!scope.areaName.trim()) {
    throw new MiravoError(
      "areaName must not be empty.",
      "Set a non-empty name on the template area before resolving env values.",
    );
  }
  if (!scope.lineName.trim()) {
    throw new MiravoError(
      "lineName must not be empty.",
      "Set a non-empty name on the template line before resolving env values.",
    );
  }

  if (!scope.assetId.trim()) {
    throw new MiravoError(
      "assetId must not be empty.",
      "Pass the asset's id when resolving env values.",
    );
  }

  if ("enterprise" in namespace) {
    return [
      { key: "enterprise", value: namespace.enterprise },
      { key: "site", value: namespace.site },
      { key: "area", value: scope.areaName },
      { key: "line", value: scope.lineName },
      { key: "asset", value: scope.assetId },
    ];
  }

  return [
    { key: "prefix", value: namespace.prefix },
    { key: "area", value: scope.areaName },
    { key: "line", value: scope.lineName },
    { key: "asset", value: scope.assetId },
  ];
}
