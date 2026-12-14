import { Script } from "node:vm";

export const { analytics2 } = await Bun.file(
  `${import.meta.dir}/../le-setup/le-template.json`,
).json();
export const start = Date.UTC(2026, 11, 13, 22);
export const stations = [
  "cnc-op10",
  "cnc-op20",
  "robot-transfer",
  "press-op40",
  "conveyor-inspect",
  "robot-pack",
];

export function oeeAfterBreak() {
  const send = processor("oee-calc");
  send(-1000, "conveyor-inspect", {
    run_id: "first",
    state_label: "down_planned",
    scheduled_time_s: 0,
    time_down_planned_s: 0,
    time_running_s: 0,
    good_count: 0,
    scrap_count: 0,
    ideal_cycle_time: 45,
  });
  return (ms: number, asset: string, measurements: Fields) =>
    send(ms, asset, { time_down_planned_s: 1, ...measurements });
}

export function power(
  send: ReturnType<typeof processor>,
  t: number,
  good: number,
  drive: number | null,
  skip = "",
) {
  let first: Fields | undefined;
  if (t === 0 && skip !== "conveyor-inspect") {
    send(-1000, "conveyor-inspect", { run_id: "first", scheduled_time_s: 0 });
  }
  for (const asset of ["vfd-001", "compressor-001", "chiller-001", ...stations]) {
    if (asset === skip) continue;
    const row = send(t * 1000, asset, {
      run_id: "first",
      scheduled_time_s: t + 1,
      state_label: "running",
      power_draw: 10,
      motor_current: 0,
      output_power: drive,
      good_count: good,
    });
    if (row.timestamp) first ??= row;
  }
  return first ?? {};
}
export type Fields = Record<string, unknown>;

export function processor(name: string, state = new Map<string, string>()) {
  const p = analytics2.Processors.find((item: { Name: string }) => item.Name === name);
  const script = new Script(p.Config.settings.script, { filename: name });
  return (ms: number, asset: string, measurements: Fields, extra: Fields = {}, receipt = ms) => {
    const result: Fields = {};
    const key = asset || "detector";
    script.runInNewContext(
      {
        result,
        Date: { now: () => start + receipt },
        values: { [key]: { metadata: { asset }, measurements, timestamp: start + ms, ...extra } },
        inputProcessors: () => [key],
        variableGet: (k: string) => state.get(k),
        variableSet: (k: string, v: string) => state.set(k, v),
      },
      { timeout: 100 },
    );
    return result;
  };
}
