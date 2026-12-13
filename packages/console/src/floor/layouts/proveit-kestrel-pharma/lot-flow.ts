/**
 * How lots move between Kestrel's machines, from the plant flow's counts and buffers only. A
 * station's output count steps and one unit leaves it: a kit tote from the booth, a gel transfer
 * from the kettle or a mixer, a rack from the coater or a curing room, a carton, a case, a case
 * loaded into the trailer. Queues show the stage buffers (less units still on their way), and a
 * queue that shrinks with no arrival sends its head unit on into the machine it feeds.
 */
import { iso } from "@/floor/kit/iso";
import type { Vec3 } from "@/floor/kit/types";
import { $$, nums, setAttr } from "@/floor/runtime/dom";
import { clamp01 } from "@/floor/runtime/math";
import { createMovers, createSteps } from "@/floor/runtime/movers";
import type { FloorScene } from "@/floor/runtime/scene";
import { BELT_Z } from "../../geometry/converting";
import { palletLayerTop } from "../../geometry/dock";
import type { KestrelIds } from "./assets";
import { BELTS } from "./flow-scenery";
import { CASES_PER_LAYER, createPalletStack, layerOf, stagingTarget } from "./pallet-stack";
import {
  AISLE_Y,
  BOOTH_AT,
  CART_AT,
  CUTTER_AT,
  doorX,
  GANTRY_X,
  GANTRY_Y,
  GANTRY_Z,
  KETTLE_AT,
  LINE_Y,
  LOAD_Y,
  LOAD_Z,
  PALLETS,
  QUEUE_A,
  QUEUE_B,
  QUEUE_CUT,
  ROOM_Y1,
  TOTE_SLOTS,
  TRAILER,
} from "./scene";

/** The one runway trolley carries cases in and loads out at this speed. */
const HOIST_SPEED = 30;
const SPEED: Readonly<Record<string, number>> = {
  tote: 26,
  rack: 34,
  carton: 30,
  case: HOIST_SPEED,
  load: HOIST_SPEED,
};
/** Units sent in the same update set off this far apart, so they never travel stacked. */
const STAGGER_S = 1;
/** A hoisted case hangs under the runway beam, clear of the scanner's beacon and the tallest full stack. */
const HOIST_Z = GANTRY_Z - 10;
/** A lift the trolley could not start within this many seconds is not drawn: the count still moves. */
const HOIST_BACKLOG_S = 12;
const GEL_PULSE_S = 6;
const FAMILY_OF_PRODUCT = [0, 0, 0, 0, 0, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 5, 5, 5];

type Queue = "totes" | "roomB" | "roomA" | "cut";

interface LotFlow {
  draw(dt: number): void;
  data(): void;
  gelSpeed(route: string): number;
  family(assetId: string): string;
  inbound(assetId: string): number;
  clear(): void;
}

export function createLotFlow(scene: FloorScene<KestrelIds>): LotFlow {
  const { svg, P, feed, ids } = scene;
  const steps = createSteps(2);
  const movers = createMovers(
    svg,
    P,
    (kind) => SPEED[kind] ?? 30,
    ([x, y]) =>
      Math.abs(x - GANTRY_X) < 0.5 && y >= GANTRY_Y[0] && y <= GANTRY_Y[1] ? GANTRY_Z - 3 : null,
  );
  /** With reduced motion no unit travels: counts, queues and the staging lane still follow the plant. */
  const send: typeof movers.send = (...trip) => !scene.reducedMotion() && movers.send(...trip);
  let wasStill = false;
  const slots = new Map<string, SVGElement[]>();
  for (const el of $$(svg, "[data-queue]")) {
    const [q = "", i = "0"] = (el.dataset.queue ?? "").split(":");
    const list = slots.get(q) ?? [];
    list[Number(i)] = el;
    slots.set(q, list);
  }
  const rolls = $$(svg, "[data-rackroll]");
  const feedSight = $$(svg, "[data-sight]:not([data-of])")[0];
  const streams = new Map(
    $$(svg, "[data-stream]").map((el) => [
      el.dataset.stream ?? "",
      { el, run: nums(el.dataset.run), phase: 0 },
    ]),
  );
  const qa = $$(svg, "[data-qa]")[0];
  const trailer = $$(svg, "[data-trailer]")[0];
  const door = $$(svg, "[data-dockdoor]")[0];
  const light = $$(svg, "[data-docklight]")[0];
  const pallets = $$(svg, "[data-pallet]");
  const pulses = new Map<string, number>();
  const lastProduct = new Map<string, number>();
  const lastLot = new Map<string, string>();
  const levels = new Map<Queue, number>();
  let clock = 0;
  /** The trolley: when its last booked lift ends, and the runway y it ends at. */
  let hoist = { free: 0, y: LOAD_Y };
  const stack = createPalletStack();

  const family = (id: string): string => {
    const p = Math.round(feed.num(id, "product_id"));
    return p > 0 ? String(FAMILY_OF_PRODUCT[p] ?? "") : "";
  };
  const prevFamily = (id: string): string => {
    const p = lastProduct.get(id) ?? 0;
    return p > 0 ? String(FAMILY_OF_PRODUCT[p] ?? "") : "";
  };
  const buffer = (after: string): number =>
    feed.buffers().find((b) => b.after === after)?.level ?? 0;
  const at = (x: number, y: number, z = 0): Vec3 => [x, y, z];
  const aisle = (x: number): Vec3 => at(x, AISLE_Y);
  const intoDoor = (x: number): Vec3 => at(x, ROOM_Y1 - 2);
  const queuePts: Readonly<Record<Queue, readonly Vec3[]>> = {
    totes: TOTE_SLOTS,
    roomB: QUEUE_B,
    roomA: QUEUE_A,
    cut: QUEUE_CUT,
  };
  const palletLayers = [...pallets].sort((a, b) =>
    (a.dataset.pallet ?? "").localeCompare(b.dataset.pallet ?? "", "en", { numeric: true }),
  );
  /** The top of the case layer that holds the `n`th staged case (counting from 1). */
  const palletTop = (n: number): Vec3 => {
    const i = Math.min(palletLayers.length - 1, layerOf(n));
    const [p = 0, lv = 0] = (palletLayers[i]?.dataset.pallet ?? "").split(":").map(Number);
    const [x = 0, y = 0] = PALLETS[p] ?? [];
    return at(x, y, palletLayerTop(lv));
  };
  const queueKind = (q: Queue): string => (q === "totes" ? "tote" : "rack");
  const lengthOf = (path: readonly Vec3[]): number =>
    path.reduce((n, b, i) => {
      const a = path[i - 1];
      return a ? n + Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) : n;
    }, 0);
  /**
   * Sends a unit whose `lift` (from its pick point under the runway to its drop) needs the one
   * trolley, after a `lead` path of its own. The lift waits for the trolley to finish its last
   * lift and run empty to the pick point. Returns when the lift starts and ends; null when that is
   * too far ahead or no unit is free.
   */
  const hoisted = (
    kind: "case" | "load",
    lead: readonly Vec3[],
    lift: readonly Vec3[],
    tail: readonly Vec3[],
    fam: string,
    earliest: number,
  ): { start: number; end: number } | null => {
    const pick = lift[0] as Vec3;
    const drop = lift[lift.length - 1] as Vec3;
    const leadS = lengthOf([...lead, pick]) / HOIST_SPEED;
    const start = Math.max(
      earliest + leadS,
      hoist.free + Math.abs(hoist.y - pick[1]) / HOIST_SPEED,
    );
    if (start - clock > HOIST_BACKLOG_S) return null;
    if (!send(kind, [...lead, ...lift, ...tail], fam, start - leadS - clock)) return null;
    const end = start + lengthOf(lift) / HOIST_SPEED;
    hoist = { free: end, y: drop[1] };
    return { start, end };
  };
  /** The dock loads only onto a docked trailer through an open door, as the dock publishes. */
  const docked = (): boolean =>
    feed.num(ids.dock, "trailer_present") > 0 && feed.num(ids.dock, "door_open") > 0;
  const waiting = (q: Queue, level: number): number =>
    Math.max(0, level - queuePts[q].reduce((n, p) => n + movers.inFlight(queueKind(q), p), 0));
  const showQueue = (q: Queue, level: number) => {
    const n = Math.min(waiting(q, level), queuePts[q].length);
    for (const [i, el] of (slots.get(q) ?? []).entries()) setAttr(el, "data-on", i < n ? "" : null);
  };
  const toQueue = (q: Queue, level: number): Vec3 | null => {
    const i = Math.min(level, queuePts[q].length) - 1;
    return i >= 0 ? (queuePts[q][i] ?? null) : null;
  };

  const levelOf: Readonly<Record<Queue, () => number>> = {
    totes: () => Math.round(buffer(ids.booth) / 400),
    roomB: () => buffer(ids.coater),
    roomA: () => buffer(ids.roomB),
    cut: () => buffer(ids.roomA),
  };
  const drain = (q: Queue, arrived: number): number => {
    const now = levelOf[q]();
    const before = levels.get(q);
    levels.set(q, now);
    return before === undefined ? 0 : Math.max(0, before + arrived - now);
  };

  /**
   * Units arriving at queue `q` along `from`: each waits in its queue slot, or goes straight on along
   * `onward` when the queue is empty. Then one unit leaves the queue head along `onward` for each the
   * queue gave up beyond the arrivals that went straight on, so every arrival moves once.
   */
  function relay(
    q: Queue,
    arrivals: number,
    from: (end: Vec3) => readonly Vec3[],
    fam: string,
    onward: readonly Vec3[],
    onwardFam = "",
  ): void {
    const level = levelOf[q]();
    let direct = 0;
    for (let i = 0; i < arrivals; i++) {
      const slot = toQueue(q, level - (arrivals - 1 - i));
      if (!slot) direct++;
      const path = slot ? [...from(slot), slot] : [...from(onward[0] as Vec3), ...onward];
      send(queueKind(q), path, fam, i * STAGGER_S);
    }
    const head = queuePts[q][0] as Vec3;
    for (let i = 0; i < drain(q, arrivals) - direct; i++)
      send(queueKind(q), [head, ...onward], onwardFam, i * STAGGER_S);
  }

  function stations(): void {
    if (!feed.station(ids.dock)) return;
    const good = (id: string): number => feed.station(id)?.good ?? 0;
    const totes = steps.take("booth", good(ids.booth), 400);
    relay(
      "totes",
      totes,
      (end) => [at(BOOTH_AT[0], BOOTH_AT[1] + 34), at(BOOTH_AT[0] + 24, end[1])],
      family(ids.booth),
      [at(KETTLE_AT[0] - 22, KETTLE_AT[1] + 4)],
      family(ids.kettle),
    );
    if (steps.take("kettle", good(ids.kettle), 400)) pulses.set("gel:kettle", GEL_PULSE_S);
    for (const [i, id] of [ids.mix1, ids.mix2].entries()) {
      const lot = feed.text(id, "lot_id") ?? "";
      if (lot && lastLot.has(id) && lot !== lastLot.get(id)) {
        pulses.set(`gel:in${i}`, GEL_PULSE_S);
        if (i === 0) pulses.set("gel:hdr", GEL_PULSE_S);
      }
      lastLot.set(id, lot);
      if (steps.take(`mix${i}`, good(id), 400)) {
        pulses.set(`gel:out${i}`, GEL_PULSE_S);
        pulses.set("gel:coat", GEL_PULSE_S);
      }
    }
    const racks = steps.take("coater", good(ids.coater));
    relay(
      "roomB",
      racks,
      () => [at(CART_AT[0], CART_AT[1]), aisle(CART_AT[0])],
      prevFamily(ids.coater),
      [aisle(doorX("inB")), intoDoor(doorX("inB"))],
    );
    const outB = steps.take("roomB", good(ids.roomB));
    relay(
      "roomA",
      outB,
      () => [intoDoor(doorX("outB")), aisle(doorX("outB"))],
      prevFamily(ids.roomB),
      [aisle(doorX("inA")), intoDoor(doorX("inA"))],
    );
    const outA = steps.take("roomA", good(ids.roomA));
    relay(
      "cut",
      outA,
      () => [intoDoor(doorX("outA")), aisle(doorX("outA")), aisle(QUEUE_CUT[0]?.[0] ?? 0)],
      prevFamily(ids.roomA),
      [at(CUTTER_AT[0] - 30, CUTTER_AT[1] + 2)],
    );
    const belt = (name: string) => BELTS.find((b) => b.name === name);
    const carton = belt("carton");
    for (let i = steps.take("cartoner", good(ids.cartoner)); i > 0 && carton; i--)
      send("carton", [at(carton.x0, LINE_Y, BELT_Z + 1), at(carton.x1, LINE_Y, BELT_Z + 1)]);
    const kase = belt("case");
    const packed = steps.take("case", good(ids.casePacker));
    for (let i = 0; i < packed && kase; i++) {
      const top = palletTop(stack.next(1) ?? 1);
      const pick = at(GANTRY_X, LINE_Y, BELT_Z + 1);
      const lift = hoisted(
        "case",
        [at(kase.x0, LINE_Y, BELT_Z + 1)],
        [pick, at(GANTRY_X, LINE_Y, HOIST_Z), at(GANTRY_X, top[1], HOIST_Z), top],
        [],
        family(ids.casePacker),
        clock + i * STAGGER_S,
      );
      if (lift) stack.book(1, lift.end);
    }
    const loaded = steps.take("dock", good(ids.dock));
    for (let i = 0; i < loaded && docked(); i++) {
      const slot = stack.next(-1);
      if (slot === null) break;
      const top = palletTop(slot);
      const lift = hoisted(
        "load",
        [],
        [
          top,
          at(GANTRY_X, top[1], HOIST_Z),
          at(GANTRY_X, LOAD_Y, HOIST_Z),
          at(GANTRY_X, LOAD_Y, LOAD_Z),
        ],
        [at(TRAILER.x + 14, LOAD_Y, LOAD_Z)],
        "",
        clock + i * STAGGER_S,
      );
      stack.book(-1, lift ? lift.start : clock);
    }
    stack.settle(
      stagingTarget(
        buffer(ids.casePacker),
        stack.projected(),
        palletLayers.length * CASES_PER_LAYER,
        docked(),
      ),
      performance.now() / 1000,
    );
    for (const id of [ids.coater, ids.roomB, ids.roomA])
      lastProduct.set(id, feed.num(id, "product_id"));
  }

  return {
    data() {
      for (const q of ["totes", "roomB", "roomA", "cut"] as const) showQueue(q, levelOf[q]());
      const cart = Math.floor(clamp01(feed.num(ids.coater, "rack_progress") / 100) * 10);
      for (const el of rolls)
        setAttr(el, "data-on", Number(el.dataset.rackroll) < cart ? "" : null);
      if (feedSight) {
        const [x = 0, y = 0, z0 = 0, z1 = 0] = nums(feedSight.dataset.sight);
        const v = clamp01(buffer(ids.mix1) / 400);
        setAttr(feedSight, "d", v > 0.01 ? segmentOf(x, y, z0, z0 + (z1 - z0) * v) : "");
      }
      const status = feed.text(ids.dock, "qa_status") ?? "none";
      setAttr(qa, "data-s", status === "none" ? null : status);
      const loading = movers.inFlight("load") > 0;
      const present = loading || feed.num(ids.dock, "trailer_present") > 0;
      setAttr(trailer, "style", present ? null : "display:none");
      setAttr(light, "data-on", feed.num(ids.dock, "dock_light_on") > 0 ? "" : null);
      if (door) {
        const [x = 0, y0 = 0, y1 = 0, h = 0] = nums(door.dataset.dockdoor);
        const open = loading ? 1 : clamp01(feed.num(ids.dock, "door_position_pct") / 100);
        const closed = h * (1 - open);
        setAttr(door, "d", closed > 0.5 ? quadOf(x, y0, y1, h - closed, h) : "");
      }
      const layers = Math.min(pallets.length, Math.ceil(stack.shown() / CASES_PER_LAYER));
      for (const [i, el] of palletLayers.entries()) setAttr(el, "data-on", i < layers ? "" : null);
    },
    draw(dt) {
      const still = scene.reducedMotion();
      if (still && !wasStill) movers.clear();
      wasStill = still;
      clock += dt;
      stack.advance(clock);
      stations();
      for (const [k, v] of pulses) pulses.set(k, Math.max(0, v - dt));
      movers.draw(dt);
      for (const [name, s] of streams) {
        const source = name === "patch" ? ids.cutter : name === "pouch" ? ids.pouch : "";
        const running = !!source && feed.station(source)?.state === "running";
        const rate = clamp01(
          feed.num(source, name === "patch" ? "cuts_per_min" : "pouches_per_min") / 335,
        );
        if (running && !still) s.phase = (s.phase + rate * dt * 2) % 1;
        const [x0 = 0, x1 = 0, y = 0, z = 0] = s.run;
        setAttr(s.el, "d", running ? dashes(x0, x1, y, z, s.phase) : "");
      }
    },
    gelSpeed(route) {
      return (pulses.get(route) ?? 0) > 0 ? 18 : 0;
    },
    family,
    inbound(id) {
      const door = id === ids.roomB ? doorX("inB") : id === ids.roomA ? doorX("inA") : Number.NaN;
      return Number.isNaN(door) ? 0 : movers.inFlight("rack", intoDoor(door));
    },
    clear() {
      movers.clear();
      hoist = { free: clock, y: LOAD_Y };
      stack.clear();
      steps.reset();
      levels.clear();
      lastLot.clear();
    },
  };

  function segmentOf(x: number, y: number, z0: number, z1: number): string {
    return pathOf([at(x, y, z0), at(x, y, z1)]);
  }
  function quadOf(x: number, y0: number, y1: number, z0: number, z1: number): string {
    return `${pathOf([at(x, y0, z0), at(x, y1, z0), at(x, y1, z1), at(x, y0, z1)])}Z`;
  }
  function dashes(x0: number, x1: number, y: number, z: number, phase: number): string {
    const pitch = 4;
    let d = "";
    for (let x = x0 + phase * pitch; x < x1 - 1; x += pitch)
      d += `${pathOf([at(x, y - 2.5, z + 0.3), at(x + 1.6, y - 2.5, z + 0.3), at(x + 1.6, y + 2.5, z + 0.3), at(x, y + 2.5, z + 0.3)])}Z`;
    return d;
  }
  function pathOf(pts: readonly Vec3[]): string {
    return pts
      .map((p, i) => {
        const [sx, sy] = iso(p, P);
        return `${i ? "L" : "M"}${sx.toFixed(1)} ${sy.toFixed(1)}`;
      })
      .join("");
  }
}
