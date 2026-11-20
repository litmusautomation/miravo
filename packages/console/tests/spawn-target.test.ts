import { describe, expect, test } from "bun:test";
import { readyPreviewIds, resolveSpawnTarget } from "../src/lib/spawn-target.ts";

describe("resolveSpawnTarget", () => {
  test("empty input leaves naming to the server default", () => {
    expect(resolveSpawnTarget("  ")).toEqual({});
  });

  test("a trailing counter is an exact asset ID", () => {
    expect(resolveSpawnTarget("pump-007")).toEqual({ assetName: "pump-007" });
  });

  test("anything else is a generated-name prefix", () => {
    expect(resolveSpawnTarget(" press ")).toEqual({ assetPrefix: "press" });
    expect(resolveSpawnTarget("line-a")).toEqual({ assetPrefix: "line-a" });
  });
});

describe("readyPreviewIds", () => {
  const base = { settled: true, isSuccess: true, isFetching: false, data: ["pump-001"] };

  test("a settled, successful, idle preview yields its IDs", () => {
    expect(readyPreviewIds(base)).toEqual(["pump-001"]);
  });

  test("a background refetch keeps isSuccess and old data but yields no IDs", () => {
    expect(readyPreviewIds({ ...base, isFetching: true })).toBeNull();
  });

  test("an unsettled input or a non-success preview yields no IDs", () => {
    expect(readyPreviewIds({ ...base, settled: false })).toBeNull();
    expect(readyPreviewIds({ ...base, isSuccess: false, data: undefined })).toBeNull();
  });
});
