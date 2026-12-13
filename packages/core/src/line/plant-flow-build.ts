import type { PlantFlow, PlantStage } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import type { Shifts } from "./calendar.ts";
import { STATES } from "./members.ts";
import { trailerOf } from "./plant-flow-dock.ts";
import {
  ledgerOf,
  newLot,
  type Placement,
  placementOf,
  pushRun,
  type ScheduleCursor,
  stepCursor,
} from "./plant-flow-material.ts";
import type { Flow, FlowEnv, FlowStation, Stage } from "./plant-flow-types.ts";

const fail = (flow: PlantFlow, message: string, fix: string): never => {
  throw new MiravoError(`Flow '${flow.name}': ${message}`, fix);
};

/** Checks the schema cannot: routes, release order, and seeds that fit their buffers. */
export function validateFlow(flow: PlantFlow): void {
  const source = flow.stages.find((s) => !s.from?.length);
  if (source?.mode === "hold")
    fail(
      flow,
      `source stage '${source.id}' cannot be a hold.`,
      "Make the source a batch or rate stage.",
    );
  const downstream = (id: string): PlantStage[] => flow.stages.filter((s) => s.from?.includes(id));
  const reach = reachableProducts(flow);
  for (const stage of flow.stages) {
    const next = downstream(stage.id);
    if (next.length > 0)
      for (const code of reach.get(stage.id) ?? [])
        if (!next.some((n) => !n.products || n.products.includes(code)))
          fail(
            flow,
            `no stage after '${stage.id}' accepts product '${code}'.`,
            `Add '${code}' to the products of a stage that follows '${stage.id}'.`,
          );
    if (stage.mode === "batch" && stage.from?.length && (stage.buffer?.capacity ?? 0) < stage.take)
      fail(
        flow,
        `buffer of '${stage.id}' holds less than one cycle (take ${stage.take}).`,
        `Raise buffer.capacity to at least ${stage.take}.`,
      );
    const seed = stage.buffer?.seed;
    const seeded = seed || (stage.mode === "hold" ? stage.seed : undefined);
    if (seeded && !flow.schedule.some((e) => !stage.products || stage.products.includes(e.product)))
      fail(
        flow,
        `'${stage.id}' is seeded but admits no scheduled product.`,
        "Add a scheduled product to the stage's products or remove its seed.",
      );
    if (seed && seed.lots * seed.units_per_lot > (stage.buffer?.capacity ?? 0) + 1e-9)
      fail(
        flow,
        `the seed of '${stage.id}' exceeds its buffer capacity.`,
        "Lower buffer.seed or raise buffer.capacity.",
      );
    if (
      stage.mode === "hold" &&
      stage.seed &&
      stage.seed.lots * stage.seed.units_per_lot > stage.capacity + 1e-9
    )
      fail(
        flow,
        `the seed of hold '${stage.id}' exceeds its capacity.`,
        "Lower seed or raise capacity.",
      );
    if (stage.release && !ancestorsOf(flow, stage.id).has(stage.release.after_stage))
      fail(
        flow,
        `release of '${stage.id}' names '${stage.release.after_stage}', which does not feed it.`,
        "Set release.after_stage to a stage upstream of this one.",
      );
    if (stage.release) {
      const around = reachableProducts(flow, stage.release.after_stage).get(stage.id);
      for (const code of around ?? [])
        fail(
          flow,
          `product '${code}' reaches '${stage.id}' without passing '${stage.release.after_stage}', so its lots would skip the lab tests.`,
          `Route '${code}' through '${stage.release.after_stage}' or set release.after_stage to a stage every route passes.`,
        );
      checkCureBeforeRelease(flow, stage, reach);
    }
  }
}

/**
 * QA decides a lot once, so every cure-controlled hold a lot of the releasing stage passes must come
 * before `after_stage`: the lot is then complete, and its cure flag final, when its tests start.
 */
function checkCureBeforeRelease(
  flow: PlantFlow,
  stage: PlantStage,
  reach: Map<string, Set<string>>,
): void {
  const after = stage.release?.after_stage ?? "";
  const before = ancestorsOf(flow, after).add(after);
  for (const hold of flow.stages) {
    if (hold.mode !== "hold" || !hold.control || before.has(hold.id)) continue;
    const shared = [...(reach.get(hold.id) ?? [])].filter((code) => reach.get(stage.id)?.has(code));
    if (shared.length > 0)
      fail(
        flow,
        `cure-controlled hold '${hold.id}' does not come before '${after}', the stage after which '${stage.id}' tests its lots (product '${shared[0]}' passes both), so a cure excursion could flag a lot after QA decided it.`,
        `Place '${hold.id}' upstream of '${after}', or set release.after_stage of '${stage.id}' to a stage after '${hold.id}'.`,
      );
  }
}

/**
 * Products that can arrive at each stage: the scheduled ones at the source, then each stage's
 * admitted share of what its upstream stages pass on, plus any admitted product its seed may hold.
 * Nothing leaves `blocked`, so the result also shows which products, seeded stock included, reach a
 * stage around it.
 */
function reachableProducts(flow: PlantFlow, blocked?: string): Map<string, Set<string>> {
  const scheduled = new Set(flow.schedule.map((e) => e.product));
  const reach = new Map<string, Set<string>>();
  /** Stock seeded after `blocked` is released at boot; elsewhere it still owes the tests. */
  const preReleased = (stage: PlantStage): boolean =>
    blocked !== undefined && (stage.id === blocked || ancestorsOf(flow, stage.id).has(blocked));
  const resolve = (stage: PlantStage): Set<string> => {
    const known = reach.get(stage.id);
    if (known) return known;
    const codes = new Set<string>();
    reach.set(stage.id, codes);
    const from = stage.from ?? [];
    const admits = (code: string): boolean => !stage.products || stage.products.includes(code);
    if (from.length === 0) for (const code of scheduled) codes.add(code);
    for (const id of from) {
      const up = flow.stages.find((s) => s.id === id);
      if (!up || up.id === blocked) continue;
      for (const code of resolve(up)) if (admits(code)) codes.add(code);
    }
    const seeded = stage.mode === "hold" ? stage.seed || stage.buffer?.seed : stage.buffer?.seed;
    if (seeded && !preReleased(stage))
      for (const code of scheduled) if (admits(code)) codes.add(code);
    return codes;
  };
  for (const stage of flow.stages) resolve(stage);
  return reach;
}

function ancestorsOf(flow: PlantFlow, id: string, seen = new Set<string>()): Set<string> {
  for (const stage of flow.stages)
    if (stage.id === id)
      for (const from of stage.from ?? [])
        if (!seen.has(from)) {
          seen.add(from);
          ancestorsOf(flow, from, seen);
        }
  return seen;
}

function newStation(id: string, stage: Stage): FlowStation {
  return {
    id,
    stage,
    state: "idle",
    reason: "",
    times: new Map(STATES.map((s) => [s, 0])),
    scheduled: 0,
    good: 0,
    scrap: 0,
    actual: 0,
    phase: "idle",
    work: undefined,
    progress: 0,
    started: 0,
    factor: 1,
    lastProduct: undefined,
    lastCleanMin: 0,
    cleaned: false,
    cleanUntil: 0,
    effects: { derate: 1, scrap: 0, stop: "" },
    cycleRng: undefined,
    counts: new Map(),
    previous: { lot: undefined, n: 0 },
    uncontrolled: false,
    shortCycles: 0,
    shipping: {
      trailer: -1,
      destination: 0,
      totals: (trailerOf(stage)?.destinations ?? []).map(() => 0),
      rng: undefined,
    },
  };
}

/** Build a flow's runtime graph and seed its buffers and holds at `time`. */
export function buildFlow(config: PlantFlow, shifts: Shifts, env: FlowEnv, time: number): Flow {
  validateFlow(config);
  const stages: Stage[] = config.stages.map((stage) => ({
    config: stage,
    tracked: !!config.serials,
    stock:
      stage.mode === "batch" && stage.stock && config.serials
        ? {
            transferSeconds: stage.stock.transfer_s,
            lotSize: config.serials.pieces_per_lot,
            received: config.serials.pieces_per_lot,
            consumed: 0,
            refillAt: Infinity,
          }
        : undefined,
    id: stage.id,
    stations: [],
    upstream: [],
    downstream: [],
    ancestors: new Set(),
    buffer: [],
    room: [],
    released: 0,
    rejected: 0,
    lastDecision: undefined,
  }));
  const byId = new Map(stages.map((s) => [s.id, s]));
  for (const stage of stages) {
    for (const id of stage.config.stations) stage.stations.push(newStation(id, stage));
    for (const from of stage.config.from ?? []) {
      const up = byId.get(from);
      if (up) {
        stage.upstream.push(up);
        up.downstream.push(stage);
      }
    }
  }
  const ordered: Stage[] = [];
  const visit = (stage: Stage): void => {
    if (ordered.includes(stage)) return;
    for (const up of stage.upstream) visit(up);
    ordered.push(stage);
  };
  for (const stage of stages) visit(stage);
  for (const stage of ordered)
    for (const up of stage.upstream) {
      stage.ancestors.add(up);
      for (const a of up.ancestors) stage.ancestors.add(a);
    }
  const flow: Flow = {
    name: config.name,
    config,
    runId: crypto.randomUUID(),
    shifts,
    stages: ordered,
    byId,
    products: new Map(config.products.map((p) => [p.code, p])),
    lots: [],
    env,
    nextSeq: 1,
    epoch: time,
    sourceLots: 0,
    cursor: { entry: 0, done: 0 },
    qaRng: new Map(),
  };
  seedFlow(flow, time);
  return flow;
}

/** Seed holds (ages spread evenly over the dwell) and buffers, downstream first so the oldest lots number first. */
function seedFlow(flow: Flow, time: number): void {
  const entries = flow.config.schedule.length;
  let cursor: ScheduleCursor = { entry: 0, done: 0 };
  const nextProduct = (stage: Stage): Placement => {
    for (let tries = 0; tries < entries; tries++) {
      const placement = placementOf(flow, cursor);
      const admitted =
        !stage.config.products || stage.config.products.includes(placement.product.code);
      cursor = stepCursor(flow, cursor, !admitted);
      if (admitted) return placement;
    }
    throw new MiravoError(
      `Flow '${flow.name}': stage '${stage.id}' is seeded but admits no scheduled product.`,
      "Add a scheduled product to the stage's products or remove its seed.",
    );
  };
  for (const stage of [...flow.stages].reverse()) {
    const config = stage.config;
    if (config.mode === "hold" && config.seed) {
      const { lots, units_per_lot } = config.seed;
      for (let i = 0; i < lots; i++) {
        const age = (config.dwell_s * (lots - 1 - i)) / lots;
        seedLot(flow, stage, stage.room, nextProduct(stage), units_per_lot, time - age, true);
      }
    }
    const seed = config.buffer?.seed;
    if (seed)
      for (let i = 0; i < seed.lots; i++)
        seedLot(flow, stage, stage.buffer, nextProduct(stage), seed.units_per_lot, time, false);
    const head = stage.buffer[0];
    if (head)
      for (const s of stage.stations) {
        s.lastProduct = head.product.code;
        s.lastCleanMin = head.lot.cleanAfterMin;
      }
  }
}

function seedLot(
  flow: Flow,
  stage: Stage,
  runs: Stage["buffer"],
  placement: Placement,
  units: number,
  enteredAt: number,
  inRoom: boolean,
): void {
  const lot = newLot(flow, placement, enteredAt, units, false);
  const run = pushRun(runs, lot, units, enteredAt);
  run.enteredAt = enteredAt;
  run.waitingSince = enteredAt;
  const ledger = ledgerOf(lot, stage);
  ledger.seeded += units;
  if (inRoom) {
    ledger.taken += units;
    ledger.firstIn = enteredAt;
  }
  for (const releasing of flow.stages) {
    const after = flow.byId.get(releasing.config.release?.after_stage ?? "");
    if (after && stage.ancestors.has(after))
      lot.qa.set(releasing.id, {
        status: "released",
        decideAt: enteredAt,
        failed: 0,
        failedMask: 0,
        reason: "passed",
      });
  }
}
