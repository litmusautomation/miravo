import type { MiravoTemplate, ProtocolName } from "@miravo/shared";
import { resolveProtocolScope } from "@miravo/shared";
import { forEachAssetAssignment } from "../../lib/template-utils.ts";

export interface ProtocolCoverageEntry {
  readonly assets: number;
  readonly total: number;
}

export type ProtocolCoverage = Readonly<Partial<Record<ProtocolName, ProtocolCoverageEntry>>>;

/** Per-protocol asset counts from the template's `protocol_scope` resolution, for the given protocols. */
export function computeProtocolCoverage(
  template: MiravoTemplate,
  protocols: readonly ProtocolName[],
): ProtocolCoverage {
  const counts = new Map<ProtocolName, number>(protocols.map((p) => [p, 0]));
  let total = 0;
  forEachAssetAssignment(template, (area, line, asset) => {
    total += asset.count;
    const scope = resolveProtocolScope({ template, area, line, asset });
    for (const protocol of protocols) {
      if (protocol === "sparkplug" || scope === undefined || scope.includes(protocol)) {
        counts.set(protocol, (counts.get(protocol) ?? 0) + asset.count);
      }
    }
  });
  return Object.fromEntries(
    protocols.map((p) => [p, { assets: counts.get(p) ?? 0, total }]),
  ) as ProtocolCoverage;
}

/** `"5 of 11 assets"` when the protocol skips some assets, `""` when it serves all of them. */
export function coverageNote(entry: ProtocolCoverageEntry | undefined): string {
  if (!entry || entry.assets === entry.total) return "";
  return `${entry.assets} of ${entry.total} assets`;
}
