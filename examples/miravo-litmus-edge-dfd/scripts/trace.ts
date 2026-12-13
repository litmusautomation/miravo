import type { MiravoEvents } from "../../../packages/core/src/event-bus.ts";
import { boot } from "./campaign.ts";
import { start } from "./campaign-trace.ts";

type Completion = MiravoEvents["flow:serial"];
const source = "cnc-op10";

export async function trace(scenario: "healthy" | "bearing" | "scheduled" | "early-insert") {
  const short = scenario === "healthy" || scenario === "bearing";
  const { engine, errors, seed, digest, shifts } = await boot(short ? 20261015 : 20261017);
  const { bus, scheduler, runtime, graph } = engine;
  const members = graph.getNode(source)?.members;
  function read(key: string) {
    const value = members?.get(key)?.value;
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error(`Restore numeric ${source}.${key}.`);
    return value;
  }
  const samples = [];
  const completions: Completion[] = [];
  const dimensions = new Map<string, number>();
  const maintenance: (MiravoEvents["asset:maintenance"] & { second: number })[] = [];
  const inserts: { second: number; reason: "break" | "changeover" }[] = [];
  const faults: { second: number; assetId: string; fault: string; active: boolean }[] = [];
  const setup: { second: number; state: string; wear: number }[] = [];
  const time = () => scheduler.getSimulationTime();
  bus.on("asset:maintenance", (e) => maintenance.push({ second: time(), ...e }));
  bus.on("fault:triggered", ({ assetId, fault }) =>
    faults.push({ second: time(), assetId, fault, active: true }),
  );
  bus.on("fault:cleared", ({ assetId, fault }) =>
    faults.push({ second: time(), assetId, fault, active: false }),
  );
  bus.on("flow:serial", (event) => {
    const { trueDimensionMm, ...observation } = event;
    completions.push(observation);
    if (event.station === source && trueDimensionMm !== undefined)
      dimensions.set(event.serialId, trueDimensionMm);
  });
  const seconds = short ? 2200 : 24000;
  while (time() < seconds) {
    if (scenario === "bearing") {
      if (time() === 250) runtime.triggerFault(source, "bearing_wear");
      if (time() === 380 && !runtime.setMemberValue(source, "run_command", false))
        throw new Error("Stop OP10 before servicing the bearing.");
      if (time() === 680) {
        if (
          members?.get("running")?.value !== false ||
          members.get("stop_reason")?.value !== "manual_stop"
        )
          throw new Error("Wait for OP10 to coast down under manual hold before service.");
        if (
          !runtime.maintainAsset(source, { reason: "manual", stage: "degraded" }) ||
          !runtime.setMemberValue(source, "run_command", true)
        )
          throw new Error("Complete bearing service and restore OP10's run command.");
      }
    }
    if (scenario === "early-insert" && time() === 14500) {
      if (members?.get("stop_reason")?.value !== "break")
        throw new Error("Schedule insert replacement during the 10:00 break.");
      runtime.resetMembers(source, ["tool_wear_pct"]);
      inserts.push({ second: time(), reason: "break" });
    }
    const previous = time();
    scheduler.tick();
    if (errors.length) throw errors[0];
    if (time() !== previous + 1)
      throw new Error("Run the Detroit comparison at one second per tick.");
    if (short)
      samples.push({
        second: time(),
        load: read("spindle_load"),
        vibration: read("vibration_x"),
        temperature: read("bearing_temp"),
        power: read("power_draw"),
        running: members?.get("running")?.value,
        stopReason: members?.get("stop_reason")?.value,
        hours: read("runtime_hours"),
        progress: read("cycle_progress"),
        serial: read("serial_seq"),
        completed: read("good_count") + read("scrap_count"),
      });
    if (members?.get("stop_reason")?.value === "changeover") {
      const wear = read("tool_wear_pct");
      const prior = setup.at(-1);
      if (prior && prior.wear > 1 && wear < 0.1)
        inserts.push({ second: time(), reason: "changeover" });
      const state = members.get("state_label")?.value;
      if (typeof state !== "string") throw new Error("Restore the CNC state label during setup.");
      setup.push({ second: time(), state, wear });
    }
  }
  const warningAt = samples.find((s) => s.load >= 60 && s.load < 70 && s.vibration > 9)?.second;
  const runId = completions[0]?.runId;
  if (!runId || completions.some((e) => e.runId !== runId || e.flow !== "detroit"))
    throw new Error("Capture exactly one Detroit run.");
  return {
    observations: { runId, start, samples, completions, setup },
    privateRecord: {
      runId,
      version: 1,
      seed,
      digest,
      shifts,
      seconds,
      scenario,
      warningAt,
      maintenance,
      inserts,
      faults,
      dimensions: Object.fromEntries(dimensions),
    },
  };
}

type Trace = Awaited<ReturnType<typeof trace>>;

export function audit({ observations, privateRecord }: Trace, second: number) {
  if (
    observations.runId !== privateRecord.runId ||
    !Number.isFinite(second) ||
    second > privateRecord.seconds ||
    second < 0
  )
    throw new Error("Use an audit time and physical record from the same run.");
  const packed = observations.completions.filter(
    (e) =>
      e.station === "robot-pack" &&
      e.disposition === "good" &&
      (e.history.at(-1)?.handedOff ?? Infinity) < second,
  );
  const escapes = packed.filter((e) => {
    const inspection = e.history.find((step) => step.inspection)?.inspection;
    const actual = privateRecord.dimensions[e.serialId];
    if (inspection?.readings.at(-1)?.decision !== "accept" || actual === undefined)
      throw new Error(`Restore inspection and machining evidence for ${e.serialId}.`);
    return actual < inspection.lower || actual > inspection.upper;
  });
  const suspect = new Set(escapes.map((e) => e.lotId));
  return {
    runId: observations.runId,
    second,
    escapes: escapes.map((e) => e.serialId),
    holds: packed.filter((e) => suspect.has(e.lotId)).map((e) => e.serialId),
  };
}

if (import.meta.path === Bun.main) {
  const scenario = Bun.argv[2];
  if (
    scenario !== "healthy" &&
    scenario !== "bearing" &&
    scenario !== "scheduled" &&
    scenario !== "early-insert"
  )
    throw new Error(
      "Select healthy, bearing, scheduled or early-insert. Redirect stdout to a private evidence file.",
    );
  const run = await trace(scenario);
  console.log(JSON.stringify({ ...run, audit: audit(run, run.privateRecord.seconds) }));
}
