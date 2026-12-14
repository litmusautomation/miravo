import type { MiravoEvents } from "../../../packages/core/src/event-bus.ts";
import { type BootOptions, boot } from "./campaign.ts";
import { Recovery } from "./campaign-trace.ts";

export const cases = [
  "01",
  "02",
  "03",
  "04",
  "05",
  "06",
  "07",
  "08",
  "09",
  "10",
  "normal",
  "ambiguous",
] as const;
export type Case = (typeof cases)[number];
export const demandStart = 265;
export const pulseSeconds = 22;
export const receiverTau = 45;
export const boostHz = 50;
export const inspectionSeconds = 300;
type Mode =
  | "control"
  | "healthy"
  | "air"
  | "gap"
  | "bearing"
  | "scheduled"
  | "early"
  | "cooling"
  | "peak"
  | "drain"
  | "stagger"
  | "grid"
  | "repair";
export const modes: Record<Case, Mode> = {
  "01": "air",
  "02": "gap",
  "03": "bearing",
  "04": "scheduled",
  "05": "cooling",
  "06": "scheduled",
  "07": "scheduled",
  "08": "peak",
  "09": "grid",
  "10": "repair",
  normal: "control",
  ambiguous: "air",
};
const source = "cnc-op10",
  drive = "vfd-001",
  air = "compressor-001",
  gen = "genset-001";
export const channels = {
  pressure: [air, "header_pressure"],
  current: [air, "motor_current"],
  airFlow: [air, "discharge_flow"],
  load: [source, "spindle_load"],
  vibration: [source, "vibration_x"],
  temperature: [source, "bearing_temp"],
  sump: [source, "sump_temp"],
  state: [source, "state_label"],
  product: [source, "product_code"],
  cut: [source, "good_count"],
  finish: ["cnc-op20", "good_count"],
  transfer: ["robot-transfer", "good_count"],
  press: ["press-op40", "state_label"],
  inspected: ["conveyor-inspect", "good_count"],
  scrap: ["conveyor-inspect", "scrap_count"],
  packed: ["robot-pack", "good_count"],
  flow: ["pump-coolant", "flow_rate"],
  supply: ["chiller-001", "supply_temp"],
  frequency: [drive, "output_frequency"],
  drivePower: [drive, "output_power"],
  grid: [gen, "grid_kw"],
  unserved: [gen, "unserved_kw"],
  generated: [gen, "load_actual"],
  fuel: [gen, "fuel_consumed_total"],
  fuelRate: [gen, "fuel_rate"],
  production: [gen, "production_kw"],
} as const;
export type Channel = keyof typeof channels;
export const keys = Object.keys(channels) as Channel[];
type Value = number | string | boolean | null;
interface Sample {
  second: number;
  readings: Record<Channel, Value>;
  sourceSeconds: Partial<Record<Channel, number>>;
  bad: Channel[];
  pressFault: boolean;
  inhibited: boolean;
  setup: boolean;
}
type Completion = MiravoEvents["flow:serial"];
export async function run(seed: number, mode: Mode, seconds: number, options?: BootOptions) {
  const { engine, inject, tick, digest, shifts } = await boot(seed, options);
  const { runtime, graph, bus, scheduler } = engine;
  const time = () => scheduler.getSimulationTime();
  const member = (id: string, key: string) => graph.getNode(id)?.members.get(key);
  const samples: Sample[] = [];
  const completions: Completion[] = [];
  const steps: { second: number; action: string }[] = [];
  const record = (action: string) => steps.push({ second: time(), action });
  const recovery = new Recovery();
  const events: { second: number; type: string; assetId: string; fault?: string }[] = [];
  for (const type of ["fault:triggered", "fault:cleared"] as const)
    bus.on(type, ({ assetId, fault }) => events.push({ second: time(), type, assetId, fault }));
  bus.on("asset:maintenance", ({ assetId }) =>
    events.push({ second: time(), type: "asset:maintenance", assetId }),
  );
  bus.on("flow:serial", (e) => {
    completions.push(e);
    if (e.station === "robot-pack" && e.disposition === "good") {
      const transfer = e.history.find((h) => h.station === "robot-transfer")?.handedOff;
      const press = e.history.find((h) => h.station === "press-op40")?.handedOff;
      const packed = e.history.at(-1)?.handedOff;
      if (
        transfer &&
        transfer > Math.max(recovery.clearedAt ?? Infinity, recovery.restoredAt ?? Infinity) &&
        press &&
        packed
      )
        recovery.shipped(e.serialSeq, press, packed);
    }
  });
  function fault(id: string, name: string) {
    inject(id, name);
    record(`${id}: ${name}`);
  }
  function set(id: string, key: string, value: number | boolean) {
    if (!runtime.setMemberValue(id, key, value)) throw new Error(`Restore writable ${id}.${key}.`);
    record(`${id}.${key} = ${value}`);
  }
  function recharge(value: number) {
    if (!runtime.setParameter(air, "load_pressure", value).success)
      throw new Error("Restore compressor load pressure control.");
    record(`compressor-001.load_pressure = ${value}`);
  }
  const long = mode === "scheduled" || mode === "early";
  const initialPressure = runtime.getAsset(air)?.parameters["load_pressure"];
  let previous: Value = null;
  let resumeAt: number | undefined;
  let spindleStage: string | undefined;
  for (let t = 0; t < seconds; t++) {
    if (t === 250) {
      if (mode === "bearing" || mode === "healthy")
        spindleStage = runtime.getAsset(source)?.lifecycleStage;
      switch (mode) {
        case "air":
          fault(air, "valve_leak");
          break;
        case "gap":
          record("withhold MQTT observations for 180 seconds; physical simulation unchanged");
          break;
        case "bearing":
          fault(source, "bearing_wear");
          break;
        case "cooling":
          fault(drive, "overcurrent");
          break;
        case "grid":
          set(gen, "grid_available", false);
          break;
        case "repair":
          fault(drive, "input_phase_loss");
          break;
        case "control":
        case "healthy":
        case "early":
        case "scheduled":
        case "peak":
        case "drain":
        case "stagger":
          break;
        default: {
          const exhaustive: never = mode;
          throw new Error(`Unsupported intervention ${exhaustive}.`);
        }
      }
    }
    if (mode === "grid" && t === 310) set(gen, "grid_available", true);
    if (mode === "gap" && t === 430) record("resume observation selection");
    if (mode === "cooling" && t === 1150) {
      if (!runtime.clearFault(drive, "overcurrent"))
        throw new Error("Check drive trip duration before clearing.");
      record("clear drive overcurrent");
    }
    if (mode === "peak" || mode === "drain" || mode === "stagger") {
      const before = samples[demandStart - 1]?.readings.cut;
      const cut = samples.at(-1)?.readings.cut;
      if (
        resumeAt === undefined &&
        typeof before === "number" &&
        typeof cut === "number" &&
        cut > before
      ) {
        set(source, "run_command", false);
        resumeAt = t + inspectionSeconds;
      }
      if (t === resumeAt) set(source, "run_command", true);
    }
    if (mode === "peak" || mode === "stagger") {
      const boostStart = demandStart + (mode === "stagger" ? receiverTau : 0);
      if (t === demandStart) {
        previous = member(drive, "frequency_setpoint")?.value ?? null;
        if (typeof previous !== "number") throw new Error("Restore numeric drive setpoint.");
        if (mode === "stagger") set(drive, "frequency_setpoint", previous);
        recharge(8.2);
      }
      if (t === boostStart) set(drive, "frequency_setpoint", boostHz);
      if (t === boostStart + pulseSeconds) {
        if (typeof previous !== "number") throw new Error("Restore numeric drive setpoint.");
        set(drive, "frequency_setpoint", previous);
      }
      if (t === demandStart + pulseSeconds) {
        if (typeof initialPressure !== "number")
          throw new Error("Restore numeric compressor load pressure.");
        recharge(initialPressure);
      }
    }
    if (mode === "early" && t === 14500) {
      if (member(source, "stop_reason")?.value !== "break")
        throw new Error("Align insert reset with the scheduled break.");
      runtime.resetMembers(source, ["tool_wear_pct"]);
      record("early insert reset during break");
    }
    tick();
    const second = time();
    if (second !== t + 1) throw new Error("Use one second per Detroit tick.");
    if (long && second % 30 !== 0) continue;
    const readings = {} as Record<Channel, Value>;
    const sourceSeconds: Partial<Record<Channel, number>> = {};
    const bad: Channel[] = [];
    for (const key of keys) {
      const [id, signal] = channels[key];
      const m = member(id, signal);
      if (m) sourceSeconds[key] = m.timestamp;
      if (m && m.quality !== "good") bad.push(key);
      readings[key] = m?.quality === "good" ? m.value : null;
    }
    const pressFault = graph.getNode("press-op40")?.activeFaults.has("air_pressure_loss") ?? false;
    const misgrip =
      graph.getNode("robot-transfer")?.activeFaults.has("gripper_misgrip") ||
      graph.getNode("robot-pack")?.activeFaults.has("gripper_misgrip");
    if (typeof readings.pressure === "number")
      recovery.sample(pressFault || Boolean(misgrip), second, readings.pressure);
    samples.push({
      second,
      readings,
      sourceSeconds,
      bad,
      pressFault,
      inhibited: member(source, "coolant_run_inhibit")?.value === 1,
      setup: member(source, "stop_reason")?.value === "changeover",
    });
  }
  const runId = completions[0]?.runId;
  if (!runId || completions.some((e) => e.runId !== runId || e.flow !== "detroit"))
    throw new Error("Capture one Detroit serial run.");
  return {
    runId,
    mode,
    seed,
    seconds,
    digest,
    shifts,
    options,
    spindleStage,
    steps,
    events,
    recovery,
    samples,
    completions,
  };
}
export type Run = Awaited<ReturnType<typeof run>>;

export class MissingMeasurement extends Error {}

export function gap(r: Run, t: number, key: Channel) {
  const quality = r.samples[t - 1]?.bad.includes(key) ? "bad" : "missing";
  return `${r.mode}: ${quality} ${key} at second ${t}`;
}
export function value(r: Run, t: number, key: Channel) {
  const sample = r.samples[t - 1];
  const n = sample?.readings[key];
  if (
    sample?.second !== t ||
    sample.bad.includes(key) ||
    typeof n !== "number" ||
    !Number.isFinite(n)
  )
    throw new MissingMeasurement(gap(r, t, key));
  return n;
}
