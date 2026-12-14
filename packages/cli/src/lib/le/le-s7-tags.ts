/**
 * Litmus Edge Siemens S7 tags for one asset's DB.
 */

import type { S7LayoutMember } from "@miravo/s7";
import type { ManifestTag } from "@miravo/shared";
import type { DesiredTag } from "./le-apply.ts";
import { S7_VALUE_TYPE } from "./le-value-types.ts";

interface S7TagMember {
  readonly memberName: string;
  readonly dataType: string;
  readonly access: string;
  readonly unit?: string | undefined;
  readonly euRange?: DesiredTag["euRange"];
}

/** Prefers the running factory's ledger addresses; falls back to the empty-ledger layout. */
export function buildS7Tags(input: {
  readonly assetId: string;
  readonly browsePath: string;
  readonly members: readonly S7TagMember[];
  readonly layoutByMember?: ReadonlyMap<string, S7LayoutMember>;
  readonly liveTagsByMember?: ReadonlyMap<string, ManifestTag> | undefined;
}): readonly DesiredTag[] {
  const tags: DesiredTag[] = [];
  for (const member of input.members) {
    const liveTag = input.liveTagsByMember?.get(member.memberName);
    if (input.liveTagsByMember && !liveTag) continue;
    const live = liveTag?.protocols["s7"];
    const planned = input.layoutByMember?.get(`${input.assetId}/${member.memberName}`);
    if (input.layoutByMember && !planned) continue;
    const dbNumber = integerProperty(live?.["dbNumber"]) ?? planned?.dbNumber;
    const byteOffset = integerProperty(live?.["byteOffset"]) ?? planned?.byteOffset;
    const dataType = liveTag?.dataType ?? member.dataType;
    const valueType = S7_VALUE_TYPE[dataType];
    if (valueType === undefined || dbNumber === undefined || byteOffset === undefined) continue;

    const bit = dataType === "Boolean";
    tags.push({
      name: bit ? "DB(bit)" : "DB",
      tagName: member.memberName,
      valueType,
      properties: [
        { Key: "DB", Value: String(dbNumber) },
        // DB(bit) addresses are byte * 10 + bit; Miravo keeps BOOL in bit 0.
        { Key: "address", Value: String(bit ? byteOffset * 10 : byteOffset) },
        { Key: "count", Value: "1" },
        { Key: "pollingInterval", Value: "1000" },
      ],
      unsPath: `${liveTag?.browsePath ?? input.browsePath}/${member.memberName}`,
      access: liveTag?.access ?? member.access,
      unit: liveTag?.unit ?? member.unit,
      euRange: liveTag?.euRange ?? member.euRange,
    });
  }
  return tags;
}

function integerProperty(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}
