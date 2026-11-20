import { describe, expect, test } from "bun:test";
import { depthOf, insetPlan, iso, pathOf } from "../src/floor/kit/iso";
import { kitFor } from "../src/floor/kit/kit";
import { FLOOR, P } from "../src/floor/layouts/smart-factory/scene";

const flat = { origin: [0, 0], scale: 1, azimuth: 45, elevation: 30 } as const;

describe("iso projection", () => {
  test("world origin lands on the projection origin", () => {
    expect(iso([0, 0, 0], flat)).toEqual([0, 0]);
  });

  test("raising z moves the point up the screen by cos(elevation) * unit scale", () => {
    const [, y] = iso([0, 0, 10], flat);
    expect(y).toBeCloseTo(-10 * Math.cos(Math.PI / 6) * Math.sqrt(1.6), 6);
  });

  test("the floor plate fits the 1000 x 470 canvas with 26 px padding", () => {
    const corners = [
      iso([FLOOR.x, FLOOR.y, -21], P),
      iso([FLOOR.x + FLOOR.w, FLOOR.y + FLOOR.d, -14], P),
    ];
    for (const [x, y] of corners) {
      expect(x).toBeGreaterThanOrEqual(26 - 1e-6);
      expect(x).toBeLessThanOrEqual(974 + 1e-6);
      expect(y).toBeGreaterThanOrEqual(26 - 1e-6);
      expect(y).toBeLessThanOrEqual(444 + 1e-6);
    }
  });
});

describe("depth ordering", () => {
  test("points nearer the viewer have larger depth", () => {
    const back = depthOf([-50, -50, 0], P);
    const front = depthOf([50, 50, 0], P);
    expect(front).toBeGreaterThan(back);
  });

  test("higher points are nearer the viewer than lower ones at the same x,y", () => {
    expect(depthOf([0, 0, 40], P)).toBeGreaterThan(depthOf([0, 0, 0], P));
  });
});

describe("path formatting", () => {
  test("rounds to one decimal and drops trailing .0", () => {
    expect(
      pathOf([
        [1.04, 2],
        [3.26, -0.04],
      ]),
    ).toBe("M1 2L3.3 0");
  });

  test("closed paths end in Z and empty input yields an empty string", () => {
    expect(
      pathOf(
        [
          [0, 0],
          [1, 1],
        ],
        true,
      ),
    ).toBe("M0 0L1 1Z");
    expect(pathOf([])).toBe("");
  });
});

describe("plans", () => {
  test("insetPlan shrinks every side and the corner radius", () => {
    expect(insetPlan({ x: 0, y: 0, w: 20, d: 10, r: 3 }, 2)).toEqual({
      x: 2,
      y: 2,
      w: 16,
      d: 6,
      r: 1,
    });
    expect(insetPlan({ x: 0, y: 0, w: 20, d: 10, r: 1 }, 2).r).toBe(0);
  });
});

describe("kit data hooks", () => {
  const K = kitFor(P);

  test("andon tower carries one lamp per colour bound to the asset id", () => {
    const svg = K.andon("cnc-9", 0, 0, 0);
    expect(svg.match(/data-andon="cnc-9"/g)).toHaveLength(3);
    for (const c of ["g", "a", "r"]) expect(svg).toContain(`data-c="${c}"`);
  });

  test("buffer exposes one slot per cell", () => {
    const svg = K.buffer("b7", 0, 0, 7);
    expect(svg.match(/data-slot="b7:\d"/g)).toHaveLength(7);
  });

  test("conveyor reports the belt surface height", () => {
    expect(K.conveyor(0, 40, 0, 10, 20).top).toBe(21);
  });
});
