import { describe, expect, test } from "bun:test";
import { pouchSvg } from "../src/floor/geometry/converting";
import { waterSkidSvg } from "../src/floor/geometry/plant-skids";
import { kitFor } from "../src/floor/kit/kit";
import { drawBelts } from "../src/floor/layouts/proveit-kestrel-pharma/flow-scenery";
import { P } from "../src/floor/layouts/proveit-kestrel-pharma/scene";
import { cureProgress } from "../src/floor/runtime/drivers/curing";
import { productionNote } from "../src/floor/ui/asset-panel";
import { FakeFeed } from "./floor-fakes";

describe("Kestrel floor readings", () => {
  test("the curing bar holds still through a cure excursion while wall age keeps rising", () => {
    const feed = new FakeFeed();
    const hold = (age: number, cured: number, left: number) => {
      feed.members.set("room/oldest_lot_age_h", age);
      feed.members.set("room/oldest_lot_cured_h", cured);
      feed.members.set("room/next_release_h", left);
      return cureProgress(feed, "room");
    };
    expect(hold(24, 24, 72)).toBeCloseTo(0.25, 6);
    expect(hold(28, 24, 72)).toBeCloseTo(0.25, 6);
    expect(hold(30, 26, 70)).toBeCloseTo(26 / 96, 6);
    expect(hold(0, 0, 0)).toBe(0);
  });

  test("only the patch and pouch belts carry a stream; cartons and cases ride as movers", () => {
    const streams = [...drawBelts(kitFor(P)).matchAll(/data-stream="([a-z]+)"/g)].map((m) => m[1]);
    expect(streams).toEqual(["patch", "pouch"]);
  });

  test("the purified-water UV lamp is drawn as a lit tube, not an empty path", () => {
    const uv = waterSkidSvg(kitFor(P), "pw").match(/class="pf-uv"[^>]* d="([^"]*)"/)?.[1] ?? "";
    expect(uv).toMatch(/^M[-\d.]+ [-\d.]+L[-\d.]+ [-\d.]+$/);
  });

  test("the pouch printer fault mark wraps the printer head itself", () => {
    const printer = pouchSvg(kitFor(P), "pouch").match(/<g data-printer="[^"]*">(.*?)<\/g>/)?.[1];
    expect(printer?.length ?? 0).toBeGreaterThan(0);
    expect(printer).not.toContain("data-andon");
  });
});

describe("asset panel production note", () => {
  const line = {
    line: "gel",
    stations: ["mixer-1", "mixer-2", "coater", "dock"].map((id) => ({
      id,
      state: "running",
      good: 0,
      scrap: 0,
    })),
    buffers: [
      { after: "mixer-1", level: 400, capacity: 1600 },
      { after: "coater", level: 3, capacity: 40 },
    ],
  };

  test("a parallel mixer is not called the end of the line; only the last station is", () => {
    expect(productionNote(line, "mixer-1")).toBe("buffer 400/1600");
    expect(productionNote(line, "mixer-2")).toBeUndefined();
    expect(productionNote(line, "dock")).toBe("end of line");
    expect(productionNote(undefined, "dock")).toBeUndefined();
  });
});
