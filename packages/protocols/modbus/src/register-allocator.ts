import type { MemberDataType } from "@miravo/shared";
import type { ModbusEncoding } from "./type-mapper.ts";
import { dataTypeToModbus } from "./type-mapper.ts";

const MAX_REGISTERS = 65_536;
const BLOCK_ALIGNMENT = 16;

export interface RegisterAsset {
  readonly assetId: string;
  readonly members: ReadonlyMap<string, { readonly dataType: MemberDataType }>;
}

export interface RegisterBlock {
  readonly base: number;
  readonly size: number;
}

/** Active blocks plus a high-water mark that retains removed blocks as gaps. */
export interface RegisterAllocationState {
  readonly blocks: ReadonlyMap<string, RegisterBlock>;
  readonly nextAddress: number;
}

interface AllocatedRegister {
  readonly assetId: string;
  readonly memberName: string;
  readonly encoding: ModbusEncoding;
  readonly registerAddress: number;
  readonly registerCount: 1 | 2;
}

/** Pure allocation in asset/member iteration order. Previous state is never mutated. */
export function allocateRegisterBlocks(
  assets: readonly RegisterAsset[],
  previous?: RegisterAllocationState,
): {
  readonly state: RegisterAllocationState;
  readonly entries: readonly AllocatedRegister[];
  readonly totalRegisters: number;
  readonly truncated: boolean;
} {
  const blocks = new Map<string, RegisterBlock>();
  const entries: AllocatedRegister[] = [];
  let nextAddress = previous?.nextAddress ?? 0;
  let truncated = false;

  for (const asset of assets) {
    let block = previous?.blocks.get(asset.assetId);
    if (!block) {
      let needed = 0;
      for (const def of asset.members.values()) {
        needed += dataTypeToModbus(def.dataType)?.registerCount ?? 0;
      }
      block = { base: nextAddress, size: Math.ceil(needed / BLOCK_ALIGNMENT) * BLOCK_ALIGNMENT };
      nextAddress += block.size;
    }
    blocks.set(asset.assetId, block);

    let address = block.base;
    for (const [memberName, def] of asset.members) {
      const type = dataTypeToModbus(def.dataType);
      if (!type) continue;
      if (address + type.registerCount > Math.min(block.base + block.size, MAX_REGISTERS)) {
        truncated = true;
        break;
      }
      entries.push({ assetId: asset.assetId, memberName, registerAddress: address, ...type });
      address += type.registerCount;
    }
  }

  entries.sort((a, b) => a.registerAddress - b.registerAddress);
  return {
    state: { blocks, nextAddress },
    entries,
    totalRegisters: Math.min(nextAddress, MAX_REGISTERS),
    truncated,
  };
}
