import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadTemplate, validateFullTemplate } from "../../../packages/core/src/config-loader.ts";
import { createEngine } from "../../../packages/core/src/engine.ts";
import { daySeconds, Ledger } from "./campaign-ledger.ts";
import { intervention, makeTrace, Recovery, start, traceSeconds } from "./campaign-trace.ts";
import { Utilities } from "./campaign-utilities.ts";

const path = join(import.meta.dir, "../miravo/acme-detroit/acme-detroit.miravo.yaml");
const usage =
  "Usage: bun scripts/campaign.ts --out NEW_DIRECTORY [--seed UINT32] [--days 1..90 | --minutes 10..1440 | --pair]";

export interface BootOptions {
  isolateFaults?: boolean;
  isolatePumpFlowGaps?: boolean;
  spindleHours?: number;
}

export async function boot(seed?: number, options: BootOptions = {}) {
  const template = await loadTemplate(path);
  if (options.spindleHours !== undefined) {
    if (!Number.isFinite(options.spindleHours) || options.spindleHours < 0)
      throw new Error("Set spindleHours to a finite, nonnegative age in hours.");
    const spindle = template.areas
      .flatMap((area) => area.lines)
      .flatMap((line) => line.assets)
      .find((a) => a.id === "cnc-op10");
    if (!spindle) throw new Error("Restore cnc-op10 before setting spindle age.");
    spindle.starting_hours = options.spindleHours;
  }
  if (options.isolateFaults) {
    if (!template.settings) throw new Error("Restore Detroit settings before isolating faults.");
    template.settings.random_faults = false;
  }
  const validation = await validateFullTemplate(path, [
    join(import.meta.dir, "../../../packages/content/models"),
  ]);
  if (!validation.valid)
    throw new Error(validation.issues.map((i) => `${i.message} ${i.fix}`).join("\n"));
  if (options.isolatePumpFlowGaps) {
    const flow = validation.models.get("centrifugal-pump")?.members["flow_rate"];
    const gap =
      flow?.kind === "variable" && flow.observation_effects?.find((e) => e.type === "gap");
    if (!gap)
      throw new Error(
        "Restore the centrifugal-pump flow_rate gap effect before isolating dropouts.",
      );
    gap.probability = 0;
  }
  const effectiveSeed = seed ?? template.settings?.seed;
  if (
    effectiveSeed === undefined ||
    !Number.isInteger(effectiveSeed) ||
    effectiveSeed < 0 ||
    effectiveSeed > 0xffffffff
  )
    throw new Error(usage);
  const shifts = template.shifts;
  if (
    shifts?.start !== "mon 06:00" ||
    shifts.timezone_offset_h !== -4 ||
    shifts.pattern.map((s) => s.start).join() !== "06:00,14:00,22:00"
  )
    throw new Error("Align the campaign anchor and shifts with Detroit's fixed UTC-04 calendar.");
  const engine = createEngine({
    factoryName: "detroit-campaign",
    seed: effectiveSeed,
    tickIntervalMs: 1000,
    timeMultiplier: 1,
    persistence: { enabled: false },
  });
  const errors: Error[] = [];
  engine.bus.on("engine:error", ({ error }) => errors.push(error));
  const { runtime } = engine;
  for (const model of validation.models.values()) runtime.registerModel(model);
  runtime.lines.configure(template);
  runtime.setTemplateRandomFaults("detroit", template.settings?.random_faults ?? true);
  for (const area of template.areas)
    for (const line of area.lines)
      for (const a of line.assets) {
        if (!a.id) throw new Error("Assign a Detroit equipment ID before running the campaign.");
        runtime.spawn(a.model, a.count, {
          assetName: a.id,
          templateId: "detroit",
          variation: a.variation,
          ...(a.parameters && { parameterOverrides: a.parameters }),
          ...(a.inputs && { inputBindings: a.inputs }),
          ...(a.starting_hours !== undefined && { startingHours: a.starting_hours }),
          ...(a.maintenance && { maintenance: a.maintenance }),
        });
      }
  const digest = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([template, ...validation.models.values()]))
    .digest("hex");
  const ids = [...runtime.getAssets().keys()];
  return {
    engine,
    tick() {
      engine.scheduler.tick();
      if (errors.length) throw errors[0];
      for (const id of ids)
        if (engine.scheduler.isQuarantined(id))
          throw new Error(`Resolve the ${id} quarantine before continuing.`);
    },
    inject(asset: string, fault: string) {
      if (runtime.triggerFault(asset, fault) !== "triggered")
        throw new Error(`Restore the ${asset} ${fault} drill.`);
    },
    seed: effectiveSeed,
    digest,
    shifts: shifts.pattern.map((s) => `${s.start}-${s.end}`),
  };
}

interface Options {
  out: string;
  seconds: number;
  seed?: number | undefined;
  scenario?: "control" | "leak";
}

async function run(options: Options) {
  const { seconds, out, scenario } = options;
  const { engine, tick, inject, seed, digest, shifts } = await boot(options.seed);
  const { graph, runtime, scheduler } = engine;
  const ledger = new Ledger(shifts, seconds);
  const recovery = new Recovery();
  const read = (id: string, key: string) => {
    const value = graph.getNode(id)?.members.get(key)?.value;
    if (typeof value !== "number" || !Number.isFinite(value))
      throw new Error(`Restore numeric ${id}.${key}.`);
    return value;
  };
  const text = (id: string, key: string) => {
    const value = graph.getNode(id)?.members.get(key)?.value;
    if (typeof value !== "string") throw new Error(`Restore ${id}.${key}.`);
    return value;
  };
  let utilities = new Utilities(engine);
  let peakHeapBytes = 0;
  let trace: Awaited<ReturnType<typeof makeTrace>> | undefined;
  let second = 0;
  const incidents: { second: number; assetId: string; event: string; fault?: string }[] = [];
  engine.bus.on("asset:maintenance", (service) => {
    incidents.push({ second, event: "maintenance", ...service });
  });
  for (const event of ["fault:triggered", "fault:cleared"] as const) {
    engine.bus.on(event, ({ assetId, fault }) => {
      incidents.push({ second, event, assetId, fault });
    });
  }
  const dir = join(out, "private", scenario ?? "campaign");
  await mkdir(dir, { recursive: true });
  const serials = Bun.file(join(dir, "serials.jsonl")).writer();
  engine.bus.on("flow:serial", (event) => {
    ledger.complete(event, second);
    const { history, ...part } = event;
    if (scenario && event.station === "robot-pack" && event.disposition === "good") {
      const press = history.find((step) => step.station === "press-op40")?.handedOff;
      const packed = history.at(-1)?.handedOff;
      if (press && packed) recovery.shipped(event.serialSeq, press, packed);
    }
    serials.write(
      `${JSON.stringify({ sequence: ledger.completions, ...part, step: history.at(-1), trueDimensionMm: event.trueDimensionMm })}\n`,
    );
  });
  const began = performance.now();
  const days = [];
  try {
    for (second = 1; second <= seconds; second++) {
      if (scenario === "leak" && second === intervention + 1)
        inject("compressor-001", "valve_leak");
      tick();
      ledger.start(read, text, second);
      const line = runtime.lines.summary()[0];
      if (line?.line !== "detroit") throw new Error("Restore the Detroit serial flow.");
      ledger.reconcile(read, line.buffers, second);
      const pressure = utilities.sample();
      if (scenario) {
        trace ??= await makeTrace(ledger.runId);
        trace.sample(engine, second);
        const press = graph.getNode("press-op40");
        if (!press) throw new Error("Restore the Detroit press before checking recovery.");
        recovery.sample(press.activeFaults.has("air_pressure_loss"), second, pressure);
      }
      if (second % 600 === 0 || second === seconds)
        peakHeapBytes = Math.max(peakHeapBytes, process.memoryUsage().heapUsed);
      if (second !== ledger.endSecond) continue;
      const day = {
        day: Math.ceil(second / daySeconds),
        ...ledger.closeDay(),
        incidents: incidents.splice(0),
        utilities: utilities.report(),
        peakHeapBytes,
        elapsedWallSeconds: (performance.now() - began) / 1000,
      };
      days.push(day);
      await serials.flush();
      await Bun.write(
        join(dir, `day-${day.day}.json`),
        JSON.stringify({ runId: ledger.runId, seed, digest, ...day }),
      );
      console.error(
        `${ledger.runId} ${second}s: ${day.shipped} packed, ${day.scrap} scrap, ${day.closingWip} in process`,
      );
      utilities = new Utilities(engine, utilities.meter);
    }
  } catch (error) {
    throw new Error(`Inspect ${dir} at ${second}s, seed ${seed}.`, { cause: error });
  } finally {
    await serials.end();
    scheduler.stop();
  }
  const wallSeconds = (performance.now() - began) / 1000;
  const firstPackSeconds = ledger.firstPack?.history.at(-1)?.handedOff;
  if (!firstPackSeconds)
    throw new Error("Investigate missing packed parts before accepting this campaign.");
  if (scenario) recovery.verify(scenario === "leak");
  const recording = trace?.finish();
  let baselineSha256: string | undefined;
  if (recording) {
    const through = new Date(Date.parse(start) + intervention * 1000).toISOString();
    const baseline = recording.observations.filter((sample) => sample.observedAt <= through);
    baselineSha256 = new Bun.CryptoHasher("sha256").update(JSON.stringify(baseline)).digest("hex");
    await Bun.write(join(out, `${ledger.runId}.json`), JSON.stringify(recording));
  }
  const report = {
    version: 1,
    runId: ledger.runId,
    startedAt: start,
    clock: "accelerated",
    seed,
    configSha256: digest,
    bun: Bun.version,
    seconds,
    wallSeconds,
    daysPerWallHour: seconds / 24 / wallSeconds,
    peakHeapBytes,
    heapSampleIntervalSeconds: 600,
    serialBytes: Bun.file(join(dir, "serials.jsonl")).size,
    firstPackSeconds,
    firstPack: ledger.firstPack,
    firstScrap: ledger.firstScrap,
    completions: ledger.completions,
    ...ledger.total.report(),
    wip: ledger.active.size,
    atEndSecond: ledger.daily.report(),
    days,
    ...(scenario && {
      scenario,
      baselineSha256,
      interventionAt: scenario === "leak" ? intervention : null,
      recovery,
    }),
  };
  await Bun.write(join(dir, "report.json"), JSON.stringify(report, null, 2));
  return report;
}

export async function campaign(args: string[]) {
  const {
    values: { out, days, minutes, pair, seed },
  } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      days: { type: "string" },
      minutes: { type: "string" },
      pair: { type: "boolean" },
      seed: { type: "string" },
    },
  });
  const duration = Number(minutes ?? days ?? 1);
  if (
    !out ||
    [days, minutes, pair].filter((v) => v !== undefined).length > 1 ||
    !Number.isInteger(duration) ||
    (minutes !== undefined ? duration < 10 || duration > 1440 : duration < 1 || duration > 90) ||
    (seed !== undefined && (!/^\d+$/.test(seed) || Number(seed) > 0xffffffff))
  )
    throw new Error(usage);
  const options = {
    out,
    seed: seed === undefined ? undefined : Number(seed),
    seconds: pair ? traceSeconds : duration * (minutes !== undefined ? 60 : daySeconds),
  };
  await mkdir(out, { mode: 0o700 });
  if (!pair) return [await run(options)];
  const control = await run({ ...options, scenario: "control" });
  const leak = await run({ ...options, scenario: "leak" });
  if (
    !control.baselineSha256 ||
    control.baselineSha256 !== leak.baselineSha256 ||
    control.shipped <= leak.shipped
  )
    throw new Error("Check pre-intervention alignment and lost output in the paired reports.");
  return [control, leak];
}

if (import.meta.main)
  for (const {
    runId,
    firstPackSeconds,
    attempted,
    shipped,
    scrap,
    wip,
    daysPerWallHour,
  } of await campaign(Bun.argv.slice(2)))
    console.log(
      JSON.stringify({ runId, firstPackSeconds, attempted, shipped, scrap, wip, daysPerWallHour }),
    );
