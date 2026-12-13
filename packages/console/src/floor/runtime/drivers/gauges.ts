import { lineOnTop } from "@/floor/kit/iso";
import { $, $$, nums, setAttr } from "../dom";
import { clamp01, ease } from "../math";
import { assetOf, type DriverScene } from "./driver";

/** A gauge no rule drives reads `undefined`: it rests at 0 and carries `data-unwired`. */
interface GaugeRules {
  needle(name: string, assetId: string): number | undefined;
  bar(assetId: string): number | undefined;
  alertsHigh(assetId: string): boolean;
  ready(): boolean;
}

interface Gauges {
  draw(dt: number, t: number): void;
}

const JITTER = new Set(["press"]);

export function createGauges(scene: DriverScene, rules: GaugeRules): Gauges {
  const { svg, P, feed } = scene;
  const needleAt = (x: number, y: number, z: number, r: number, v: number): string => {
    const a = -Math.PI * 0.75 + clamp01(v) * Math.PI * 1.5;
    return lineOnTop(
      [x - Math.sin(a) * r * 0.22, y + Math.cos(a) * r * 0.22],
      [x + Math.sin(a) * r * 0.7, y - Math.cos(a) * r * 0.7],
      z + 0.2,
      P,
    );
  };
  const needles = $$(svg, "[data-needle]").map((n) => ({
    n,
    id: n.dataset.needle ?? "",
    asset: assetOf(n),
    at: nums(n.dataset.at),
    face: n.dataset.face ? nums(n.dataset.face) : null,
    v: 0,
    rate: 0,
  }));
  const bars = $$(svg, "[data-bar]").map((n) => ({
    n,
    id: n.dataset.bar ?? "",
    box: nums(n.dataset.x),
    v: 0,
  }));
  const sparks = $$(svg, "[data-spark]").map((n) => ({
    n,
    id: n.dataset.spark ?? "",
    fill: $(svg, `[data-spark-fill="${n.dataset.spark}"]`),
    box: nums(n.dataset.box),
    hist: [] as number[],
  }));
  let lastSample = Number.NaN;

  return {
    draw(dt, t) {
      const still = scene.reducedMotion();
      for (const nd of needles) {
        const raw = rules.needle(nd.id, nd.asset);
        setAttr(nd.n, "data-unwired", raw === undefined ? "" : null);
        const want = clamp01(raw ?? 0);
        nd.rate += ((want - nd.v) * 90 - nd.rate * 13) * dt;
        nd.v += nd.rate * dt;
        if (still) nd.v = want;
        const jitter = JITTER.has(nd.id) ? Math.sin(t * 31 + nd.id.length) * 0.003 : 0;
        if (nd.face) {
          const [gx = 0, gz = 0, gr = 0] = nd.face;
          const a = -Math.PI * 0.75 + clamp01(nd.v + jitter) * Math.PI * 1.5;
          setAttr(
            nd.n,
            "d",
            `M${(gx - Math.sin(a) * gr * 0.2).toFixed(2)} ${(-gz + Math.cos(a) * gr * 0.2).toFixed(2)}L${(gx + Math.sin(a) * gr * 0.74).toFixed(2)} ${(-gz - Math.cos(a) * gr * 0.74).toFixed(2)}`,
          );
        } else {
          const [x = 0, y = 0, top = 0, r = 0] = nd.at;
          setAttr(nd.n, "d", needleAt(x, y, top, r, nd.v + jitter));
        }
      }

      for (const b of bars) {
        const raw = rules.bar(b.id);
        setAttr(b.n, "data-unwired", raw === undefined ? "" : null);
        b.v = ease(b.v, clamp01(raw ?? 0), dt, 0.5, still);
        const [x0 = 0, x1 = 0, z0 = 0, z1 = 0] = b.box;
        setAttr(b.n, "d", `M${x0} ${-z1}H${(x0 + (x1 - x0) * b.v).toFixed(2)}V${-z0}H${x0}Z`);
        setAttr(b.n, "data-s", b.v > 0.9 && rules.alertsHigh(b.id) ? "hi" : null);
      }
      const simT = feed.simTime();
      if (simT !== lastSample && rules.ready()) {
        lastSample = simT;
        for (const s of sparks) {
          const v = clamp01(rules.bar(s.id) ?? 0);
          if (!s.hist.length) for (let i = 0; i < 27; i++) s.hist.push(v);
          s.hist.push(v);
          if (s.hist.length > 28) s.hist.shift();
          const [x0 = 0, x1 = 0, z0 = 0, z1 = 0] = s.box;
          const pts = s.hist.map((hv, i): [number, number] => [
            x0 + ((x1 - x0) * (i + 28 - s.hist.length)) / 27,
            -(z0 + 0.4 + hv * (z1 - z0 - 0.8)),
          ]);
          const d = pts
            .map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)} ${y.toFixed(2)}`)
            .join("");
          setAttr(s.n, "d", d);
          const last = pts[pts.length - 1];
          const first = pts[0];
          setAttr(
            s.fill,
            "d",
            last && first && pts.length > 1
              ? `${d}L${last[0].toFixed(2)} ${-z0}L${first[0].toFixed(2)} ${-z0}Z`
              : "",
          );
        }
      }
    },
  };
}
