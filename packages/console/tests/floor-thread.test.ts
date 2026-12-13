import { describe, expect, test } from "bun:test";
import { createThread } from "../src/floor/runtime/drivers/thread";

const noRolls = { querySelectorAll: () => [] } as unknown as ParentNode;
const dist = (a: readonly number[], b: readonly number[]) =>
  Math.hypot((a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0));

describe("threaded web", () => {
  test("a web between two equal rolls runs straight across their tops", () => {
    const pts = createThread(noRolls, [0, 20, 5, 0, 40, 20, 5, 0]).points();
    expect(pts[0]?.[0]).toBeCloseTo(0, 6);
    expect(pts[0]?.[1]).toBeCloseTo(25, 6);
    expect(pts.at(-1)?.[0]).toBeCloseTo(40, 6);
    expect(pts.at(-1)?.[1]).toBeCloseTo(25, 6);
  });

  test("a web leaving a roll for a fixed point leaves it on a tangent", () => {
    const [cx, cz, r, px, pz] = [0, 20, 8, 30, 30];
    const [tx = 0, tz = 0] = createThread(noRolls, [cx, cz, r, 0, px, pz, 0, 0]).points()[0] ?? [];
    expect(dist([tx, tz], [cx, cz])).toBeCloseTo(r, 6);
    expect((tx - cx) * (px - tx) + (tz - cz) * (pz - tz)).toBeCloseTo(0, 6);
    expect(tz).toBeGreaterThan(cz);
  });

  test("a web wraps over a roller between two rolls, never through it", () => {
    const pts = createThread(noRolls, [-40, 20, 6, 0, 0, 30, 5, 0, 40, 20, 6, 0]).points();
    for (const pt of pts) {
      expect(dist(pt, [-40, 20])).toBeGreaterThanOrEqual(6 - 1e-6);
      expect(dist(pt, [0, 30])).toBeGreaterThanOrEqual(5 - 1e-6);
      expect(dist(pt, [40, 20])).toBeGreaterThanOrEqual(6 - 1e-6);
    }
    expect(Math.max(...pts.map((p) => p[1]))).toBeCloseTo(35, 1);
  });
});
