import type { Kit } from "../kit/kit";
import type { Plan } from "../kit/types";

export function walkwaySvg(K: Kit, bench: Plan): string {
  const { k, P, L, slab, screws } = K;
  const x0 = bench.x + 5;
  const x1 = bench.x + bench.w - 5;
  const tags = [-284, -136, 112]
    .map((x) => {
      const plan = { x, y: 49.6, w: 12, d: 3.6, r: 0.6 };
      return (
        slab(plan, 0, 0.5, { tone: "lo", crease: "none" }, 2, 0) +
        L(k.lineOnTop([x + 1.6, 51.4], [x + 7.6, 51.4], 0.5, P), { tone: "mid", free: true }) +
        screws([[x + 10.4, 51.4]], 0.5)
      );
    })
    .join("");
  return (
    L([55, 57.4].map((y) => k.lineOnTop([x0, y], [x1, y], 0, P)).join(""), {
      className: "sf-walk",
    }) + tags
  );
}
