import { iso, sideRing, translateAlong } from "@/floor/kit/iso";
import type { Vec3 } from "@/floor/kit/types";
import { $, $$, fade, make, nums, setAttr } from "./dom";
import { dot } from "./fx-kit";
import { clamp01, ease, PI2 } from "./math";
import type { FloorScene } from "./scene";
import { spinPath } from "./shapes";

interface MachineFx {
  draw(dt: number, t: number, eyeOn: boolean): void;
  resync(): void;
}

function createCncFx(scene: FloorScene, cncSpinEl: SVGElement) {
  const { P, feed } = scene;
  const group = cncSpinEl.closest<SVGGElement>("[data-asset]");
  if (!group?.dataset.asset) throw new Error("Place the CNC spindle inside its asset group.");
  const id = group.dataset.asset;
  const m = { cncSpin: 0, cncHead: 0, cncRpm: 0 };
  const head = $(group, '[data-move="cnc-head"]');
  const carouselG = $(group, "[data-carousel]");
  const [cax = 0, cay = 0, caz = 0, car = 0] = nums(carouselG?.dataset.carousel);
  const carousel = {
    rings: Array.from({ length: 12 }, () =>
      make("path", { class: "iso-line", "data-tone": "lo" }, carouselG),
    ),
    tools: Array.from({ length: 12 }, () =>
      make("path", { class: "iso-line", "data-tone": "mid" }, carouselG),
    ),
    angle: 0,
    target: 0,
  };
  let lastCnc = -1;

  const mistBox = $(group, "[data-mist]");
  const mistAt = nums(mistBox?.dataset.mist);
  const mist = Array.from({ length: 14 }, (_, i) => ({
    el: make("circle", { class: "sf-mist", style: "display:none" }, mistBox),
    seed: i * 1.37,
  }));
  return {
    resync() {
      lastCnc = -1;
    },
    draw(dt: number, t: number) {
      const still = scene.reducedMotion();
      const cncSt = feed.station(id);
      const cncRun = cncSt?.state === "running";

      m.cncRpm = ease(m.cncRpm, feed.num(id, "spindle_speed_feedback"), dt, 0.8, still);
      if (!still) m.cncSpin += (m.cncRpm / 8500) * 2.4 * PI2 * dt;
      m.cncHead = ease(
        m.cncHead,
        cncRun ? -3.2 - 0.8 * Math.sin(t * 0.8) * Math.min(1, feed.num(id, "feed_rate") / 1750) : 2,
        dt,
        0.5,
        still,
      );
      setAttr(head, "transform", translateAlong(P, [0, 0, m.cncHead]));
      setAttr(cncSpinEl, "d", spinPath(P, "z", [-266, 30, 0], 4.2, 44.3, 49.7, m.cncSpin, 8));

      if (cncSt) {
        if (lastCnc >= 0 && cncSt.good > lastCnc) carousel.target += PI2 / 12;
        lastCnc = cncSt.good;
      }
      carousel.angle = ease(carousel.angle, carousel.target, dt, 0.35, still);
      carousel.rings.forEach((ring, i) => {
        const a = carousel.angle + (i * PI2) / 12;
        const c: Vec3 = [cax, cay + car * Math.cos(a), caz + car * Math.sin(a)];
        setAttr(ring, "d", sideRing(c, 1.5, "x", P));
        setAttr(carousel.tools[i], "d", sideRing(c, 0.6, "x", P));
        setAttr(ring, "data-tone", Math.abs(Math.sin(a / 2 - Math.PI / 4)) < 0.14 ? "lit" : "lo");
      });

      const cutting = cncRun ? 1 : 0;
      for (const p of mist) {
        const ph = (t * 1.7 + p.seed) % 1;
        const a = p.seed * 4.1 + t * 0.6;
        const r = 1.6 + ph * 5;
        const [sx, sy] = iso(
          [
            (mistAt[0] ?? 0) + Math.cos(a) * r,
            (mistAt[1] ?? 0) + Math.sin(a) * r,
            (mistAt[2] ?? 0) - 2 + ph * 3 - ph * ph * 5,
          ],
          P,
        );
        dot(p.el, sx, sy);
        p.el.setAttribute("r", (0.25 + ph * 0.5).toFixed(2));
        fade(p.el, (cutting * Math.sin(Math.PI * ph) * 0.7).toFixed(2));
      }
    },
  };
}

export function createMachineFx(
  scene: FloorScene<{ readonly press: string; readonly wash?: string }>,
): MachineFx {
  const { svg, P, feed, ids } = scene;
  const K = P.scale;
  const cncs = $$(svg, '[data-spin="cnc"]').map((el) => createCncFx(scene, el));
  const m = { washing: 0, flash: 0 };
  const steamBox = $(svg, "[data-steam]");
  const steamAt = nums(steamBox?.dataset.steam);
  const steam = Array.from({ length: steamBox ? 7 : 0 }, (_, i) => ({
    el: make("circle", { class: "sf-steam", style: "display:none" }, steamBox),
    seed: i / 7,
  }));
  const beams = $$(svg, "[data-beam]");
  const oil = $(svg, "[data-oil]");
  const oilBox = nums(oil?.dataset.oil);
  const flash = $(svg, "[data-flash]");
  return {
    resync() {
      for (const cnc of cncs) cnc.resync();
    },
    draw(dt, t, eyeOn) {
      for (const cnc of cncs) cnc.draw(dt, t);
      const still = scene.reducedMotion();
      m.washing = ease(
        m.washing,
        ids.wash && feed.station(ids.wash)?.state === "running" ? 1 : 0,
        dt,
        2.5,
        still,
      );
      for (const p of steam) {
        const ph = (t * 0.22 + p.seed) % 1;
        const [sx, sy] = iso(
          [
            (steamAt[0] ?? 0) + ph * 6 + Math.sin(t + p.seed * 9) * 1.5,
            (steamAt[1] ?? 0) - ph * 3,
            (steamAt[2] ?? 0) + ph * 26,
          ],
          P,
        );
        dot(p.el, sx, sy);
        p.el.setAttribute("r", ((1.6 + ph * 6) * K * 0.6).toFixed(2));
        fade(p.el, (m.washing * Math.sin(Math.PI * ph) ** 1.5 * 0.16).toFixed(3));
      }

      const pressSt = feed.station(ids.press);
      const pressOn = !!pressSt && pressSt.state !== "off_shift";
      const scan = pressOn ? Math.floor(t * 14) % (beams.length + 6) : -1;
      for (const [i, b] of beams.entries()) setAttr(b, "data-on", i === scan ? "" : null);
      const lvl = clamp01(feed.num(ids.press, "oil_level", 90) / 100);
      const [ox0 = 0, oz0 = 0, ox1 = 0, oz1 = 0] = oilBox;
      setAttr(oil, "d", `M${ox0} ${-(oz0 + (oz1 - oz0) * lvl)}H${ox1}V${-oz0}H${ox0}Z`);
      m.flash = eyeOn ? 1 : m.flash * Math.exp(-dt / 0.25);
      if (flash) flash.style.opacity = (m.flash * 0.55).toFixed(2);
    },
  };
}
