import type { MemberDataType } from "@miravo/shared";
import { SERIAL_MEMBERS } from "../../../core/src/line/lot-members.ts";
import { byteLength } from "./encoding.ts";

// The line layer shares its definitions by reference. Custom fields have no origin flag.
export function isSerialHistory(name: string, def: { readonly dataType: MemberDataType }): boolean {
  return name === "last_serial_history" && def === SERIAL_MEMBERS.get(name);
}

export interface S7LayoutAsset {
  readonly assetId: string;
  readonly members: ReadonlyMap<string, { readonly dataType: MemberDataType }>;
}

export interface S7LayoutMember {
  readonly assetId: string;
  readonly memberName: string;
  readonly dataType: MemberDataType;
  readonly dbNumber: number;
  readonly byteOffset: number;
}

/** Asset and member allocation order. */
export function compareS7Ids(a: string, b: string): number {
  return a.localeCompare(b, "en");
}

/** Members start on even bytes after the previous allocation. */
export function nextS7Offset(end: number): number {
  return Math.ceil(end / 2) * 2;
}

export function formatS7Address(dbNumber: number, type: MemberDataType, offset: number): string {
  const suffix = type === "Boolean" ? ".0" : type === "String" ? ".254" : "";
  return `DB${dbNumber},${addressType(type)}${offset}${suffix}`;
}

/** Addresses an empty allocation ledger assigns to these assets (offline Litmus Edge planning). */
export function planS7Layout(assets: readonly S7LayoutAsset[]): readonly S7LayoutMember[] {
  const layout: S7LayoutMember[] = [];
  const sorted = [...assets].sort((a, b) => compareS7Ids(a.assetId, b.assetId));
  if (sorted.length > 65535)
    throw new Error(
      `S7 has DB1 to DB65535, one per asset, but ${sorted.length} assets are S7-scoped. Scope some assets to another protocol with protocol_scope.`,
    );
  for (const [index, asset] of sorted.entries()) {
    let end = 0;
    for (const [memberName, def] of [...asset.members].sort(([a], [b]) => compareS7Ids(a, b))) {
      const { dataType } = def;
      const byteOffset = nextS7Offset(end);
      end = byteOffset + byteLength(dataType);
      if (end > 65536)
        throw new Error(
          `S7 DB${index + 1} for "${asset.assetId}" exceeds 65536 bytes. Remove members from its model.`,
        );
      if (isSerialHistory(memberName, def)) continue;
      layout.push({
        assetId: asset.assetId,
        memberName,
        dataType,
        dbNumber: index + 1,
        byteOffset,
      });
    }
  }
  return layout;
}

function addressType(type: MemberDataType): string {
  switch (type) {
    case "Boolean":
      return "X";
    case "Int32":
      return "DINT";
    case "UInt16":
      return "WORD";
    case "UInt32":
      return "DWORD";
    case "Float":
      return "REAL";
    case "Double":
      return "LREAL";
    case "String":
      return "STRING";
  }
}
