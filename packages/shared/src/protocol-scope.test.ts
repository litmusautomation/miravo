import { describe, expect, test } from "bun:test";
import type { ProtocolScopeContext } from "./protocol-scope.ts";
import { deriveGlobalScope, resolveProtocolScope } from "./protocol-scope.ts";

function makeTemplate(protocols?: Record<string, unknown>) {
  return {
    kind: "MiravoTemplate" as const,
    version: "1" as const,
    name: "test",
    areas: [],
    ...(protocols !== undefined ? { protocols } : {}),
  };
}

function makeCtx(overrides?: {
  templateProtocols?: Record<string, unknown>;
  areaScope?: string[];
  lineScope?: string[];
  twinScope?: string[];
}): ProtocolScopeContext {
  const { templateProtocols, areaScope, lineScope, twinScope: assetScope } = overrides ?? {};
  return {
    template: makeTemplate(templateProtocols ?? { mqtt: {}, opcua: {} }),
    area: {
      name: "area-1",
      lines: [],
      ...(areaScope ? { protocol_scope: areaScope } : {}),
    },
    line: {
      name: "line-1",
      assets: [],
      ...(lineScope ? { protocol_scope: lineScope } : {}),
    },
    asset: {
      model: "pump",
      count: 1,
      variation: 0,
      ...(assetScope ? { protocol_scope: assetScope } : {}),
    },
  } as ProtocolScopeContext;
}

describe("deriveGlobalScope", () => {
  test("returns undefined when no protocols configured", () => {
    expect(deriveGlobalScope(makeTemplate())).toBeUndefined();
  });

  test("returns undefined when protocols is present but empty", () => {
    expect(deriveGlobalScope(makeTemplate({}))).toBeUndefined();
  });

  test("returns mqtt when only mqtt configured", () => {
    expect(deriveGlobalScope(makeTemplate({ mqtt: {} }))).toEqual(["mqtt"]);
  });

  test("returns all configured protocols", () => {
    expect(deriveGlobalScope(makeTemplate({ mqtt: {}, opcua: {}, modbus: {} }))).toEqual([
      "mqtt",
      "opcua",
      "modbus",
    ]);
  });

  test("includes protocol even with full config", () => {
    expect(deriveGlobalScope(makeTemplate({ opcua: { port: 4840 } }))).toEqual(["opcua"]);
  });
});

describe("resolveProtocolScope", () => {
  test("falls through to global when no overrides", () => {
    const ctx = makeCtx({ templateProtocols: { mqtt: {}, opcua: {} } });
    expect(resolveProtocolScope(ctx)).toEqual(["mqtt", "opcua"]);
  });

  test("area scope overrides global", () => {
    const ctx = makeCtx({
      templateProtocols: { mqtt: {}, opcua: {} },
      areaScope: ["opcua"],
    });
    expect(resolveProtocolScope(ctx)).toEqual(["opcua"]);
  });

  test("line scope overrides area scope", () => {
    const ctx = makeCtx({
      templateProtocols: { mqtt: {}, opcua: {} },
      areaScope: ["opcua"],
      lineScope: ["mqtt"],
    });
    expect(resolveProtocolScope(ctx)).toEqual(["mqtt"]);
  });

  test("asset scope overrides line scope", () => {
    const ctx = makeCtx({
      templateProtocols: { mqtt: {}, opcua: {} },
      areaScope: ["opcua"],
      lineScope: ["mqtt"],
      twinScope: ["modbus"],
    });
    expect(resolveProtocolScope(ctx)).toEqual(["modbus"]);
  });

  test("asset scope overrides global directly", () => {
    const ctx = makeCtx({
      templateProtocols: { mqtt: {}, opcua: {}, modbus: {} },
      twinScope: ["opcua"],
    });
    expect(resolveProtocolScope(ctx)).toEqual(["opcua"]);
  });

  test("returns undefined when no protocols configured and no overrides", () => {
    const ctx: ProtocolScopeContext = {
      template: makeTemplate(),
      area: { name: "a", lines: [] },
      line: { name: "l", assets: [] },
      asset: { model: "m", count: 1, variation: 0 },
    };
    expect(resolveProtocolScope(ctx)).toBeUndefined();
  });
});
