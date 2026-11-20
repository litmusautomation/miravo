import type { AssetGraphSnapshot, AssetNodeSnapshot, MemberAccess } from "@miravo/shared";
import type { RegisterAllocationState } from "./register-allocator.ts";
import { allocateRegisterBlocks } from "./register-allocator.ts";
import type { ModbusEncoding } from "./type-mapper.ts";
import { dataTypeToModbus } from "./type-mapper.ts";

/** A single sensor mapped to a Modbus register address. */
export interface RegisterEntry {
  readonly assetId: string;
  readonly memberName: string;
  readonly encoding: ModbusEncoding;
  /** Modbus register address (0-based). */
  readonly registerAddress: number;
  /** Number of 16-bit registers consumed. */
  readonly registerCount: 1 | 2;
  /** Byte offset in the holding register buffer (registerAddress × 2). */
  readonly byteOffset: number;
  /** Member access level. */
  readonly access: MemberAccess;
}

/** A member that was skipped during register mapping. */
export interface SkippedMember {
  readonly assetId: string;
  readonly memberName: string;
  readonly reason: string;
}

/** The complete register map for a Modbus adapter. */
export interface RegisterMap {
  /** All mapped register entries, ordered by address. */
  readonly entries: readonly RegisterEntry[];
  /** Reverse lookup: register start address → entry (for write-path decoding). */
  readonly byAddress: ReadonlyMap<number, RegisterEntry>;
  /** Set of asset IDs in this map (for change detection). */
  readonly assetIds: ReadonlySet<string>;
  /** Total number of 16-bit registers allocated. */
  readonly totalRegisters: number;
  /** Members that were excluded from the register map (String type). */
  readonly skippedMembers: readonly SkippedMember[];
  /** True if the register map was truncated due to exceeding the 65 536 register limit. */
  readonly truncated: boolean;
  /** Total member defs across all assets (for detecting member additions/removals). */
  readonly totalMemberDefs: number;
  /** Deterministic signature of member mapping inputs. */
  readonly signature: string;
  readonly allocation: RegisterAllocationState;
}

const EMPTY_MAP: RegisterMap = {
  entries: [],
  byAddress: new Map(),
  assetIds: new Set(),
  totalRegisters: 0,
  skippedMembers: [],
  truncated: false,
  totalMemberDefs: 0,
  signature: "[]",
  allocation: { blocks: new Map(), nextAddress: 0 },
};

/**
 * Build a deterministic register map from an asset graph snapshot.
 *
 * Assets and members follow declaration order, with 16-register aligned blocks.
 * Previous allocation state preserves blocks and retains removal gaps.
 * String-type members are skipped (Modbus has no native string support).
 */
export function buildRegisterMap(
  graph: AssetGraphSnapshot,
  previous?: RegisterAllocationState,
): RegisterMap {
  if (graph.assets.size === 0 && !previous) return EMPTY_MAP;

  const entries: RegisterEntry[] = [];
  const byAddress = new Map<number, RegisterEntry>();
  const assetIds = new Set<string>();
  const skippedMembers: SkippedMember[] = [];
  let totalMemberDefs = 0;
  const assets = [];

  for (const [assetId, node] of graph.assets) {
    if (!isInModbusScope(node)) continue;
    assetIds.add(assetId);
    totalMemberDefs += node.memberDefs.size;
    assets.push({ assetId, members: node.memberDefs });
    for (const [memberName, def] of node.memberDefs) {
      if (dataTypeToModbus(def.dataType) === null) {
        skippedMembers.push({
          assetId,
          memberName,
          reason: `Sensor '${memberName}' on '${assetId}' has type 'String' — skipped (Modbus does not support string values).`,
        });
      }
    }
  }

  const allocation = allocateRegisterBlocks(assets, previous);
  for (const allocated of allocation.entries) {
    const def = graph.assets.get(allocated.assetId)?.memberDefs.get(allocated.memberName);
    if (!def) continue;
    const entry: RegisterEntry = {
      ...allocated,
      byteOffset: allocated.registerAddress * 2,
      access: def.access,
    };
    entries.push(entry);
    byAddress.set(entry.registerAddress, entry);
  }

  return {
    entries,
    byAddress,
    assetIds: assetIds,
    totalRegisters: allocation.totalRegisters,
    skippedMembers,
    truncated: allocation.truncated,
    allocation: allocation.state,
    totalMemberDefs,
    signature: graphSignature(graph),
  };
}

/**
 * Check if register-map inputs differ from the current graph.
 * Used to decide whether to rebuild the map.
 */
export function graphChanged(graph: AssetGraphSnapshot, currentMap: RegisterMap): boolean {
  let scopedAssetCount = 0;
  let memberCount = 0;
  for (const [id, node] of graph.assets) {
    if (!isInModbusScope(node)) continue;
    scopedAssetCount++;
    if (!currentMap.assetIds.has(id)) return true;
    memberCount += node.memberDefs.size;
  }
  if (scopedAssetCount !== currentMap.assetIds.size) return true;
  if (memberCount !== currentMap.totalMemberDefs) return true;
  return graphSignature(graph) !== currentMap.signature;
}

function graphSignature(graph: AssetGraphSnapshot): string {
  const tuples: Array<readonly [string, string, string, string]> = [];
  for (const [assetId, node] of graph.assets) {
    if (!isInModbusScope(node)) continue;
    tuples.push([assetId, "", "", ""]);
    for (const [memberName, def] of node.memberDefs) {
      tuples.push([assetId, memberName, def.dataType, def.access]);
    }
  }

  return JSON.stringify(tuples);
}

function isInModbusScope(node: AssetNodeSnapshot): boolean {
  return node.protocolScope === undefined || node.protocolScope.includes("modbus");
}
