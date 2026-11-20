import type {
  AssetGraphSnapshot,
  MemberAccess,
  MemberDataType,
  MemberDefinition,
  MemberScalar,
  MemberValue,
  MemberWriteResult,
  ProtocolConfig,
} from "@miravo/shared";
import type { ModbusAdapterBus, ModbusWriteTarget } from "./adapter.ts";

interface TestErrorEvent {
  readonly error: Error;
  readonly context: string;
}

interface TestWarnEvent {
  readonly message: string;
  readonly context: string;
}

interface TestDebugEvent {
  readonly message: string;
  readonly context: string;
}

export function createTestBus(): {
  bus: ModbusAdapterBus;
  errors: TestErrorEvent[];
  warnings: TestWarnEvent[];
  debugs: TestDebugEvent[];
} {
  const errors: TestErrorEvent[] = [];
  const warnings: TestWarnEvent[] = [];
  const debugs: TestDebugEvent[] = [];

  const bus: ModbusAdapterBus = {
    emit(
      type: "engine:error" | "engine:warn" | "engine:debug",
      event:
        | { readonly error: Error; readonly context: string }
        | { readonly message: string; readonly context: string },
    ) {
      if (type === "engine:error") {
        errors.push(event as TestErrorEvent);
      } else if (type === "engine:warn") {
        warnings.push(event as TestWarnEvent);
      } else {
        debugs.push(event as TestDebugEvent);
      }
    },
  };

  return { bus, errors, warnings, debugs };
}

export function createTestConfig(overrides?: Record<string, unknown>): ProtocolConfig {
  return {
    name: "modbus",
    enabled: true,
    port: 0,
    host: "127.0.0.1",
    ...overrides,
  } as ProtocolConfig;
}

interface TestMember {
  readonly name: string;
  readonly dataType: MemberDataType;
  readonly value?: MemberScalar;
  readonly access?: MemberAccess;
}

export function createTestSnapshot(
  assetInputs: Array<{ id: string; members: TestMember[] }>,
): AssetGraphSnapshot {
  const assets = new Map<
    string,
    AssetGraphSnapshot["assets"] extends ReadonlyMap<string, infer V> ? V : never
  >();

  for (const inst of assetInputs) {
    const memberDefs = new Map<string, MemberDefinition>();
    const members = new Map<string, MemberValue>();

    for (const m of inst.members) {
      memberDefs.set(m.name, {
        kind: "variable",
        dataType: m.dataType,
        access: m.access ?? "read",
        unit: undefined,
        euRange: undefined,
      });
      members.set(m.name, {
        value: m.value ?? 0,
        timestamp: 1,
        quality: "good",
      });
    }

    assets.set(inst.id, {
      id: inst.id,
      assetType: "test-model",
      modelNamespace: undefined,
      displayName: inst.id,
      browsePath: ["test", inst.id],
      memberDefs,
      methodDefs: new Map(),
      members,
      parameters: {},
      operatingHours: 0,
      lifecycleStage: "normal",
      activeFaults: new Set(),
    });
  }

  return { assets };
}

interface WriteCall {
  readonly assetId: string;
  readonly memberName: string;
  readonly value: MemberScalar;
}

export function createMockEngine(
  verdict?: (assetId: string, memberName: string, value: MemberScalar) => MemberWriteResult,
): { engine: ModbusWriteTarget; calls: WriteCall[] } {
  const calls: WriteCall[] = [];

  const engine: ModbusWriteTarget = {
    runtime: {
      setMembersAtomic(assetId, writes): MemberWriteResult {
        for (const write of writes) {
          const result = verdict?.(assetId, write.member, write.value) ?? { success: true };
          if (!result.success) return result;
        }
        for (const write of writes) {
          calls.push({ assetId, memberName: write.member, value: write.value });
        }
        return { success: true };
      },
    },
  };

  return { engine, calls };
}
