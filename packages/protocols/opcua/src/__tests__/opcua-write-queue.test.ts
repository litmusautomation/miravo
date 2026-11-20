import { describe, expect, test } from "bun:test";
import type {
  AssetGraphSnapshot,
  AssetNodeSnapshot,
  MemberChanged,
  MemberDefinition,
  MemberValue,
} from "@miravo/shared";
import type { AddressSpaceManager } from "../address-space.ts";
import { OpcuaWriteQueue } from "../opcua-write-queue.ts";

interface QueueWarning {
  readonly message: string;
  readonly context: string;
}

interface QueueWrite {
  readonly assetId: string;
  readonly memberName: string;
  readonly value: unknown;
}

function createQueueBus() {
  const warnings: QueueWarning[] = [];
  const bus = {
    emit(
      type: "engine:error" | "engine:warn",
      event:
        | { readonly error: Error; readonly context: string }
        | { readonly message: string; readonly context: string },
    ) {
      if (type === "engine:warn" && "message" in event) {
        warnings.push(event);
      }
    },
  } as ConstructorParameters<typeof OpcuaWriteQueue>[0];

  return { bus, warnings };
}

function createManager(
  existingAssets: ReadonlySet<string>,
  writes: QueueWrite[],
): AddressSpaceManager {
  return {
    hasAsset(assetId: string): boolean {
      return existingAssets.has(assetId);
    },
    updateMemberValue(
      assetId: string,
      memberName: string,
      variant: { readonly value?: unknown },
    ): boolean {
      writes.push({ assetId: assetId, memberName, value: variant.value });
      return existingAssets.has(assetId);
    },
  } as unknown as AddressSpaceManager;
}

function createSnapshot(assetId: string, memberCount: number): AssetGraphSnapshot {
  const memberDefs = new Map<string, MemberDefinition>();
  const members = new Map<string, MemberValue>();

  for (let i = 0; i < memberCount; i++) {
    const memberName = `sensor_${String(i).padStart(3, "0")}`;
    memberDefs.set(memberName, {
      kind: "variable",
      dataType: "Double",
      access: "read",
      unit: undefined,
      euRange: undefined,
    });
    members.set(memberName, { value: i, timestamp: 1, quality: "good" });
  }

  const node: AssetNodeSnapshot = {
    id: assetId,
    assetType: "test-asset",
    modelNamespace: undefined,
    displayName: assetId,
    browsePath: ["site", assetId],
    memberDefs,
    methodDefs: new Map(),
    members,
    parameters: {},
    operatingHours: 0,
    lifecycleStage: "running",
    activeFaults: new Set(),
  };

  return { assets: new Map([[assetId, node]]) };
}

describe("OpcuaWriteQueue", () => {
  test("caps pending writes and purges writes for removed assets", () => {
    const { bus, warnings } = createQueueBus();
    const queue = new OpcuaWriteQueue(bus, (timestamp) => timestamp * 1000);

    for (let i = 0; i < 10_005; i++) {
      const change: MemberChanged = {
        assetId: `removed-${String(i).padStart(5, "0")}`,
        memberName: "value",
        value: i,
        quality: "good",
      };
      queue.upsertWrite(change);
    }

    expect(queue.pendingCount).toBe(10_000);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.context).toBe("opcua:write-queue-overflow");

    const writes: QueueWrite[] = [];
    const manager = createManager(new Set(), writes);
    const result = queue.drain(manager, { assets: new Map() }, 8192, true);

    expect(result).toEqual({ published: 0, attempted: 0, errors: 0 });
    expect(queue.pendingCount).toBe(0);
    expect(writes).toHaveLength(0);
  });

  test("seed respects write budget and resumes without duplicate writes", () => {
    const { bus } = createQueueBus();
    const queue = new OpcuaWriteQueue(bus, (timestamp) => timestamp * 1000);
    const graph = createSnapshot("device-1", 600);
    const writes: QueueWrite[] = [];
    const manager = createManager(new Set(["device-1"]), writes);

    queue.upsertSeed("device-1");

    const first = queue.seed(manager, graph, 512, true);
    expect(first).toEqual({ published: 512, attempted: 512, errors: 0 });
    expect(writes).toHaveLength(512);

    const second = queue.seed(manager, graph, 512, true);
    expect(second).toEqual({ published: 88, attempted: 88, errors: 0 });
    expect(writes).toHaveLength(600);
    expect(new Set(writes.map((write) => write.memberName)).size).toBe(600);

    const third = queue.seed(manager, graph, 512, true);
    expect(third).toEqual({ published: 0, attempted: 0, errors: 0 });
  });
});
