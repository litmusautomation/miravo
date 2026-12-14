import { createContext, Script } from "node:vm";
import { scripts } from "./analytics";
import { start } from "./campaign-trace";

export const asset = "cnc-op20";
const inputs = ["cnc-op10", asset] as const;
export type Frame = Record<(typeof inputs)[number], Reading>;
export const onset = 1801;
export const service = onset + 480;
export const end = service + 600;
export const epoch = Date.parse(start);

export interface Reading {
  run_id: string;
  state_label: string | null;
  product_id: number | null;
  spindle_load: number | null;
  vibration_x: number | null;
  vibration_y: number | null;
  vibration_z: number | null;
  bearing_temp: number | null;
  tool_wear_pct: number | null;
}

interface Output {
  timestamp?: number;
  cnc_op20_history_min?: number;
  cnc_op20_vibration_trend_per_h?: number;
}

export async function loadForecast() {
  const file = Bun.file(`${import.meta.dir}/../le-setup/le-template.json`);
  const { analytics2 } = await file.json();
  const processors = analytics2.Processors.filter((p: { Name: string }) => p.Name === "forecast");
  const source = processors[0]?.Config.settings.script;
  const twins = processors[0]?.InputEvents.map(
    (id: string) => analytics2.Processors.find((p: { ID: string }) => p.ID === id)?.Name,
  );
  if (
    processors.length !== 1 ||
    twins.join() !== "op10-twin,op20-twin" ||
    !source ||
    source !== scripts.get("forecast") ||
    processors[0].State.script !== source
  )
    throw new Error("Regenerate the Detroit export before qualifying forecast.");
  return {
    script: new Script(source, { filename: "forecast" }),
    sha256: new Bun.CryptoHasher("sha256").update(source).digest("hex"),
  };
}

export function replay(script: Script) {
  const variables = new Map<string, string>();
  let now = epoch;
  const context = createContext({
    Date: { now: () => now },
    inputProcessors: () => inputs,
    variableGet: (k: string) => variables.get(k),
    variableSet: (k: string, v: string) => variables.set(k, v),
  });
  return (second: number, frame: Frame): Output => {
    if (frame["cnc-op10"].run_id !== frame[asset].run_id)
      throw new Error("Replay CNC observations from the same run.");
    now = epoch + second * 1000;
    context.values = Object.fromEntries(
      inputs.map((id) => [
        id,
        { timestamp: now, metadata: { asset: id }, measurements: frame[id] },
      ]),
    );
    context.result = {};
    script.runInContext(context);
    if (
      Object.keys(context.result).some((key) =>
        /_(bearing_hours_to_limit|tool_hours_to_change)$/.test(key),
      )
    )
      throw new Error(
        "Remove uncalibrated lifetime outputs before qualifying the trend processor.",
      );
    return context.result;
  };
}

class Phase {
  samples = 0;
  load = 0;
  vibration = 0;
  temperature = 0;
  thresholdAt: number | null = null;
  trendAt: number | null = null;
  publications = 0;
  slopes = 0;
  firstHistoryMinutes: number | null = null;

  observe(second: number, m: Reading, out: Output) {
    const {
      spindle_load: load,
      vibration_x: x,
      vibration_y: y,
      vibration_z: z,
      bearing_temp: temp,
    } = m;
    if (
      m.state_label !== "running" ||
      m.product_id !== 1 ||
      load === null ||
      load < 10 ||
      load > 28 ||
      x === null ||
      y === null ||
      z === null ||
      temp === null ||
      m.tool_wear_pct === null
    )
      return;
    const rms = Math.hypot(x, y, z) / Math.sqrt(3);
    this.samples++;
    this.load += load;
    this.vibration += rms;
    this.temperature += temp;
    if (rms >= 2.8) this.thresholdAt ??= second;
    if (out.timestamp !== epoch + second * 1000 || out.cnc_op20_history_min === undefined) return;
    this.publications++;
    this.firstHistoryMinutes ??= out.cnc_op20_history_min ?? null;
    const slope = out.cnc_op20_vibration_trend_per_h;
    if (slope === undefined) return;
    this.slopes++;
    if (slope > 0) this.trendAt ??= second;
  }

  report() {
    const mean = (sum: number) => (this.samples ? sum / this.samples : null);
    return {
      samples: this.samples,
      meanLoadPct: mean(this.load),
      meanRmsMmPerS: mean(this.vibration),
      meanBearingC: mean(this.temperature),
      publications: this.publications,
      slopes: this.slopes,
      firstHistoryMinutes: this.firstHistoryMinutes,
      trendAt: this.trendAt,
      thresholdAt: this.thresholdAt,
    };
  }
}

export class History {
  private before = new Phase();
  private during = new Phase();
  private after = new Phase();

  observe(second: number, m: Reading, out: Output) {
    const phase = second < onset ? this.before : second < service ? this.during : this.after;
    phase.observe(second, m, out);
  }

  report(wear: boolean) {
    const during = this.during.report();
    const after = this.after.report();
    function score(first: number | null) {
      const eligible = during.samples > 0;
      return {
        miss: wear && eligible ? first === null : null,
        falseAlert: !wear && eligible ? first !== null : null,
        leadSeconds: wear && first !== null ? service - first : null,
      };
    }
    return {
      before: this.before.report(),
      during,
      after,
      postMinusDuringRmsMmPerS:
        after.meanRmsMmPerS !== null && during.meanRmsMmPerS !== null
          ? after.meanRmsMmPerS - during.meanRmsMmPerS
          : null,
      forecast: score(during.trendAt),
      threshold: score(during.thresholdAt),
    };
  }
}
