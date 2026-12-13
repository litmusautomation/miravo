import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { AssetGraph } from "../../../packages/core/src/asset-graph.ts";
import { AssetRuntime } from "../../../packages/core/src/asset-runtime.ts";
import { loadAssetModel } from "../../../packages/core/src/config-loader.ts";
import { createEventBus } from "../../../packages/core/src/event-bus.ts";
import { FaultEngine } from "../../../packages/core/src/fault-engine.ts";
import { LifecycleEngine } from "../../../packages/core/src/lifecycle.ts";
import { createSeededRNG } from "../../../packages/core/src/rng.ts";
import { Scheduler } from "../../../packages/core/src/scheduler.ts";

const MODELS_DIR = resolve(import.meta.dir, "../../../packages/content/models");
const TICK_MS = 1000;
const TIME_MULTIPLIER = 300;
const SEEDS = [1, 2, 3] as const;

interface Case {
  readonly model: string;
  readonly fault: string;
  readonly stoppedMembers: readonly string[];
  readonly runningMember: string;
}

const CASES: readonly Case[] = [
  {
    model: "air-compressor",
    fault: "bearing_seizure",
    stoppedMembers: ["running"],
    runningMember: "running",
  },
  {
    model: "centrifugal-pump",
    fault: "bearing_seizure",
    stoppedMembers: ["running"],
    runningMember: "running",
  },
  {
    model: "ac-induction-motor",
    fault: "winding_burnout",
    stoppedMembers: ["running"],
    runningMember: "running",
  },
  {
    model: "cnc-spindle",
    fault: "spindle_seizure",
    stoppedMembers: ["running"],
    runningMember: "running",
  },
  {
    model: "belt-conveyor",
    fault: "drive_failure",
    stoppedMembers: ["running"],
    runningMember: "running",
  },
  {
    model: "hydraulic-press",
    fault: "pump_failure",
    stoppedMembers: ["ram_speed", "press_force"],
    runningMember: "system_pressure",
  },
  {
    model: "industrial-robot",
    fault: "collision_stop",
    stoppedMembers: ["axis_load_pct"],
    runningMember: "axis_load_pct",
  },
  {
    model: "industrial-chiller",
    fault: "compressor_seizure",
    stoppedMembers: ["compressor_stage"],
    runningMember: "compressor_stage",
  },
  {
    model: "cooling-tower",
    fault: "gearbox_failure",
    stoppedMembers: ["fan_speed_pct", "fan_running"],
    runningMember: "fan_speed_pct",
  },
  {
    model: "rotary-die-cutter",
    fault: "die_cylinder_seizure",
    stoppedMembers: ["web_speed"],
    runningMember: "web_speed",
  },
  {
    model: "pouching-machine",
    fault: "seal_bar_burnout",
    stoppedMembers: ["pouches_per_min"],
    runningMember: "pouches_per_min",
  },
  {
    model: "cartoner",
    fault: "cam_drive_failure",
    stoppedMembers: ["cartons_per_min"],
    runningMember: "cartons_per_min",
  },
  {
    model: "case-packer",
    fault: "erector_drive_failure",
    stoppedMembers: ["cases_per_min"],
    runningMember: "cases_per_min",
  },
  {
    model: "dispensing-booth",
    fault: "fan_failure",
    stoppedMembers: ["running"],
    runningMember: "running",
  },
  {
    model: "process-kettle",
    fault: "agitator_failure",
    stoppedMembers: ["running"],
    runningMember: "running",
  },
  {
    model: "vacuum-planetary-mixer",
    fault: "gearbox_failure",
    stoppedMembers: ["running"],
    runningMember: "running",
  },
  {
    model: "slot-die-coater",
    fault: "drive_failure",
    stoppedMembers: ["running"],
    runningMember: "running",
  },
  {
    model: "curing-room",
    fault: "circulation_fan_seizure",
    stoppedMembers: ["circulation_fan_speed"],
    runningMember: "circulation_fan_speed",
  },
  {
    model: "purified-water-system",
    fault: "loop_pump_seizure",
    stoppedMembers: ["loop_flow_m3h"],
    runningMember: "loop_flow_m3h",
  },
];

async function boot(name: string, seed: number) {
  const model = await loadAssetModel(resolve(MODELS_DIR, `${name}.asset.yaml`));
  const bus = createEventBus();
  const graph = new AssetGraph();
  const lifecycleEngine = new LifecycleEngine();
  const faultEngine = new FaultEngine();
  const runtime = new AssetRuntime(bus, graph, createSeededRNG(seed), lifecycleEngine, faultEngine);
  const scheduler = new Scheduler(
    { tickIntervalMs: TICK_MS, timeMultiplier: TIME_MULTIPLIER },
    runtime,
    graph,
    lifecycleEngine,
    faultEngine,
    bus,
  );
  runtime.registerModel(model);
  runtime.spawn(name, 1);
  const [id] = graph.getNodes().keys();
  if (!id) throw new Error("No asset spawned");
  const node = graph.getNode(id);
  if (!node) throw new Error("Asset node missing");
  const critical = model.lifecycle?.stages.find((s) => s.name === "critical");
  if (!critical) throw new Error(`${name} has no critical stage`);
  const minCriticalHours = Math.min(...critical.duration_hours);
  return { graph, id, node, runtime, scheduler, minCriticalHours };
}

function isDown(value: unknown): boolean {
  return value === false || (typeof value === "number" && Math.abs(value) < 1);
}

describe("End-of-life failure", () => {
  for (const c of CASES) {
    describe(c.model, () => {
      test(`${c.fault} trips within the critical stage, stays down, and Maintain restores it`, async () => {
        for (const seed of SEEDS) {
          const { graph, id, node, runtime, scheduler, minCriticalHours } = await boot(
            c.model,
            seed,
          );
          scheduler.tick();
          expect(runtime.maintainAsset(id, { reason: "manual", stage: "critical" })).toBe(true);
          const startHours = node.operatingHours;

          let tripped = false;
          while (node.operatingHours - startHours < minCriticalHours) {
            scheduler.tick();
            if (node.activeFaults.has(c.fault)) {
              tripped = true;
              break;
            }
          }
          expect(tripped).toBe(true);
          expect(node.lifecycleStage).toBe("critical");

          for (let i = 0; i < 200; i++) scheduler.tick();
          expect(node.activeFaults.has(c.fault)).toBe(true);
          for (const member of c.stoppedMembers) {
            expect(isDown(graph.getNode(id)?.members.get(member)?.value)).toBe(true);
          }

          expect(runtime.maintainAsset(id, { reason: "manual" })).toBe(true);
          expect(node.activeFaults.size).toBe(0);
          let ranAgain = false;
          for (let i = 0; i < 400 && !ranAgain; i++) {
            scheduler.tick();
            ranAgain = !isDown(graph.getNode(id)?.members.get(c.runningMember)?.value);
          }
          expect(ranAgain).toBe(true);
          expect(node.activeFaults.has(c.fault)).toBe(false);
        }
      });
    });
  }
});
