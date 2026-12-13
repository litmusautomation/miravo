/**
 * Material threaded over rolls and rollers in a machine's x-z plane: a web leaves one roll on a
 * tangent and meets the next on a tangent, wrapping each roller between. Nodes are
 * `x, z, radius, live` groups; a negative radius threads the right-hand side of the direction of
 * travel instead of the left (the top, travelling +x); `live` takes the radius from the machine's
 * `data-roll` at that centre as the runtime sizes it.
 */
import { $$, nums } from "../dom";

type Pt = [number, number];

interface Node {
  readonly x: number;
  readonly z: number;
  readonly r: number;
  readonly roll: SVGElement | null;
}

interface Thread {
  /** The path through the nodes at the rolls' current radii, `x, z` points. */
  points(): Pt[];
}

export function createThread(root: ParentNode, spec: readonly number[]): Thread {
  const rolls = $$(root, "[data-roll]");
  const nodes: Node[] = [];
  for (let i = 0; i + 3 < spec.length; i += 4) {
    const [x = 0, z = 0, r = 0, live = 0] = spec.slice(i, i + 4);
    const roll = live
      ? (rolls.find((el) => {
          const [rx = 0, , rz = 0] = nums(el.dataset.roll);
          return Math.abs(rx - x) < 0.01 && Math.abs(rz - z) < 0.01;
        }) ?? null)
      : null;
    nodes.push({ x, z, r, roll });
  }
  const radius = (n: Node): number => {
    if (!n.roll) return n.r;
    const [, , , , core = 0] = nums(n.roll.dataset.roll);
    return Math.sign(n.r || 1) * (Number(n.roll.dataset.r) || core);
  };
  return {
    points() {
      const rs = nodes.map(radius);
      const legs: [Pt, Pt][] = [];
      for (let i = 1; i < nodes.length; i++) {
        const a = nodes[i - 1] as Node;
        const b = nodes[i] as Node;
        const [ra = 0, rb = 0] = [rs[i - 1], rs[i]];
        const dx = b.x - a.x;
        const dz = b.z - a.z;
        const len = Math.hypot(dx, dz) || 1;
        const s = Math.max(-0.999, Math.min(0.999, (ra - rb) / len));
        const c = Math.sqrt(1 - s * s);
        const nx = (s * dx) / len - (c * dz) / len;
        const nz = (s * dz) / len + (c * dx) / len;
        legs.push([
          [a.x + ra * nx, a.z + ra * nz],
          [b.x + rb * nx, b.z + rb * nz],
        ]);
      }
      const out: Pt[] = [];
      legs.forEach(([from, to], i) => {
        const prev = legs[i - 1];
        const n = nodes[i] as Node;
        const r = Math.abs(rs[i] ?? 0);
        if (prev && r > 0.01) {
          const a0 = Math.atan2(prev[1][1] - n.z, prev[1][0] - n.x);
          let da = Math.atan2(from[1] - n.z, from[0] - n.x) - a0;
          da = ((((da + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
          for (let k = 1; k < 4; k++) {
            const t = a0 + (da * k) / 4;
            out.push([n.x + r * Math.cos(t), n.z + r * Math.sin(t)]);
          }
        }
        out.push(from, to);
      });
      return out;
    },
  };
}
