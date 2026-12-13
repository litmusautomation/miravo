import type { PlantStage } from "@miravo/shared";
import { EPS, type Flow, type FlowStation, type Stage } from "./plant-flow-types.ts";

type Trailer = NonNullable<Extract<PlantStage, { mode: "rate" }>["trailer"]>;

export const trailerOf = (stage: Stage): Trailer | undefined =>
  stage.config.mode === "rate" ? stage.config.trailer : undefined;

interface Cycle {
  /** Trailers since the flow started. */
  readonly index: number;
  /** Seconds into the current trailer cycle. */
  readonly phase: number;
}

function cycleAt(flow: Flow, trailer: Trailer, time: number): Cycle {
  const length = trailer.dock_s + trailer.swap_s;
  const elapsed = Math.max(0, time - flow.epoch);
  const index = Math.floor((elapsed + EPS) / length);
  return { index, phase: Math.max(0, elapsed - index * length) };
}

/** A trailer is at the dock; its door opens `door_s` after it docks and closes `door_s` before it leaves. */
export function trailerDocked(flow: Flow, trailer: Trailer, time: number): boolean {
  return cycleAt(flow, trailer, time).phase < trailer.dock_s - EPS;
}

/** Cases may leave: the trailer is docked and the door is open. */
export function loadingOpen(flow: Flow, trailer: Trailer, time: number): boolean {
  const { phase } = cycleAt(flow, trailer, time);
  return phase >= trailer.door_s - EPS && phase < trailer.dock_s - trailer.door_s - EPS;
}

/** Next time after `time` the trailer docks, the door opens or closes, or the trailer leaves. */
export function nextTrailerEvent(flow: Flow, trailer: Trailer, time: number): number {
  const { index, phase } = cycleAt(flow, trailer, time);
  const length = trailer.dock_s + trailer.swap_s;
  const edges = [trailer.door_s, trailer.dock_s - trailer.door_s, trailer.dock_s, length];
  const edge = edges.find((e) => e > phase + EPS) ?? length;
  return flow.epoch + index * length + edge;
}

/** Count the trailers that have docked and draw the destination of a new one, by weight. */
export function syncShipment(flow: Flow, s: FlowStation, time: number): void {
  const trailer = trailerOf(s.stage);
  if (!trailer) return;
  const { index } = cycleAt(flow, trailer, time);
  if (index === s.shipping.trailer) return;
  s.shipping.trailer = index;
  const destinations = trailer.destinations;
  if (!destinations) return;
  s.shipping.rng ??= flow.env.fork(s.id, "plant-flow-destination");
  const total = destinations.reduce((n, d) => n + d.weight, 0);
  const pick = (s.shipping.rng?.next() ?? 0) * total;
  let upTo = 0;
  s.shipping.destination = destinations.length - 1;
  for (const [i, d] of destinations.entries()) {
    upTo += d.weight;
    if (pick < upTo) {
      s.shipping.destination = i;
      break;
    }
  }
}

/** Count cases loaded onto the current trailer against its destination. */
export function recordShipped(s: FlowStation, units: number): void {
  const total = s.shipping.totals[s.shipping.destination];
  if (total !== undefined) s.shipping.totals[s.shipping.destination] = total + units;
}
