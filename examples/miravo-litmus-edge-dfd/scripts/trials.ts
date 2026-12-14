import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadTemplate } from "../../../packages/core/src/config-loader.ts";
import { start } from "./campaign-trace.ts";
import { buildCatalog } from "./catalog.ts";
import { type Recording, recordingSchema } from "./evidence.ts";
import { bearingEnd, bearingOptions } from "./trials-bearing.ts";
import { check } from "./trials-checks.ts";
import { demandEnd } from "./trials-demand.ts";
import { operatorJSON, summarize } from "./trials-evidence.ts";
import { channels, keys, MissingMeasurement, type Run, run } from "./trials-run.ts";

const cases = [
  { id: "01", mode: "air", control: "control", seconds: 720 },
  { id: "02", mode: "gap", control: "control", seconds: 720 },
  { id: "03", mode: "bearing", control: "healthy", seconds: bearingEnd },
  { id: "04", mode: "scheduled", control: "early", seconds: 24000 },
  { id: "05", mode: "cooling", control: "control", seconds: 2200 },
  { id: "06", mode: "scheduled", control: "early", seconds: 24000 },
  { id: "07", mode: "scheduled", control: "early", seconds: 24000 },
  { id: "08", mode: "peak", control: "drain", seconds: 900 },
  { id: "09", mode: "grid", control: "control", seconds: 720 },
  { id: "10", mode: "repair", control: "control", seconds: 2200 },
  { id: "normal", mode: "control", control: "control", seconds: 720 },
  { id: "ambiguous", mode: "air", control: "control", seconds: 720 },
] as const;
export type Case = (typeof cases)[number]["id"];

const usage =
  "Use bun scripts/trials.ts --out NEW_DIR --seed UINT32 [--case 01..10|normal|ambiguous] [--shuffle].";
const iso = (t: number) => new Date(Date.parse(start) + t * 1000).toISOString();
const hash = (text: string) => new Bun.CryptoHasher("sha256").update(text).digest("hex");
function window(id: Case, r: Run, baseline: Run, stagger?: Run) {
  switch (id) {
    case "04":
    case "06":
    case "07": {
      const boundary = r.completions.find((e) => e.serialSeq === 400 && e.station === "cnc-op10")
        ?.history[0]?.finished;
      if (!boundary) throw new Error("Extend the Detroit run through the first order.");
      if (id === "04") return [Math.floor(boundary) - 4500, Math.ceil(boundary)] as const;
      if (id === "06") return [Math.floor(boundary) - 300, Math.ceil(boundary) + 1500] as const;
      return [1, r.seconds + 1] as const;
    }
    case "08":
      if (!stagger) throw new Error("Run the staggered comparison.");
      return [230, demandEnd(r, baseline, stagger) + 1] as const;
    case "05":
      return [180, 1151] as const;
    case "10":
      return [180, 1801] as const;
    case "02":
      return [180, 501] as const;
    default:
      return [180, 381] as const;
  }
}
function bundle(id: Case, r: Run, source: unknown, [from, to]: readonly [number, number]) {
  const intervalSeconds = r.samples[0]?.second;
  if (!intervalSeconds)
    throw new Error("Capture Detroit snapshots starting at the first interval.");
  const catalog = buildCatalog(source, { runId: r.runId, startedAt: start, clock: "accelerated" });
  const recording: Recording = { catalog, observations: [], transitions: [] };
  const entries = keys
    .filter((k) => id !== "ambiguous" || k === "pressure")
    .map((key) => {
      const [asset, signal] = channels[key];
      const route = catalog.signals.find((x) => x.asset === asset && x.signal === signal);
      if (!route) throw new Error(`Restore deployed route for ${asset}.${signal}.`);
      return { key, route };
    });
  catalog.signals = entries.map((e) => e.route);
  for (const s of r.samples) {
    if (s.second < from || s.second >= to) continue;
    const now = iso(s.second);
    for (const {
      key,
      route: { asset, signal, protocol },
    } of entries) {
      if (id === "02" && protocol === "mqtt" && s.second > 250 && s.second <= 430) continue;
      const value = s.readings[key];
      const sourceSecond = s.sourceSeconds[key];
      const base = {
        asset,
        signal,
        observedAt: now,
        ingestedAt: now,
        sourceAt: sourceSecond === undefined ? null : iso(sourceSecond),
        provenance: "miravo" as const,
      };
      recording.observations.push(
        value === null
          ? { ...base, quality: s.bad.includes(key) ? "bad" : "missing", value: null }
          : { ...base, quality: "good", value },
      );
    }
  }
  const parts = [];
  if (id === "04" || id === "06" || id === "07")
    for (const e of r.completions) {
      const step = e.history.at(-1);
      const t = step?.handedOff ?? step?.finished;
      if (t === undefined || t < from || t >= to) continue;
      const gauge = step?.inspection;
      parts.push({
        at: iso(t),
        station: e.station,
        serial: e.serialId,
        lot: e.lotId,
        product: e.productCode,
        disposition: e.disposition,
        inspection: gauge && {
          unit: gauge.unit,
          lower: gauge.lower,
          upper: gauge.upper,
          readings: gauge.readings
            .filter((m) => m.time >= from && m.time < to)
            .map((m) => ({ at: iso(m.time), measured: m.measured })),
        },
      });
    }
  return {
    version: 1,
    from: iso(from),
    to: iso(to),
    intervalSeconds,
    scope:
      "Detroit simulation. Offline graph snapshots and selected serial receipts, not wire delivery. No independent audit, service, business or Edge records. UTC [from,to); observation IDs are run ID plus zero-based array index.",
    recording: recordingSchema.parse(recording),
    parts,
  };
}
export type TrialEvidence = ReturnType<typeof bundle>;

async function save(path: string, data: unknown) {
  const text = typeof data === "string" ? data : JSON.stringify(data);
  await writeFile(path, text, { flag: "wx", mode: 0o400 });
  return hash(text);
}
export async function trials(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      out: { type: "string" },
      seed: { type: "string" },
      case: { type: "string" },
      shuffle: { type: "boolean" },
    },
  });
  const { out } = values;
  const seed = Number(values.seed);
  const order = cases.filter(({ id }) => values.case === undefined || id === values.case);
  if (!out || !values.seed || !/^\d+$/.test(values.seed) || seed > 0xffffffff || !order.length)
    throw new Error(usage);
  if (values.shuffle)
    order.sort((a, b) => hash(`${seed}:${a.id}`).localeCompare(hash(`${seed}:${b.id}`)));
  const commit = (await Bun.$`git rev-parse HEAD`.cwd(import.meta.dir).quiet()).text().trim();
  const template = await Bun.file(join(import.meta.dir, "../le-setup/le-template.json")).text();
  const source: unknown = JSON.parse(template);
  const plant = await loadTemplate(
    join(import.meta.dir, "../miravo/acme-detroit/acme-detroit.miravo.yaml"),
  );
  const schedule = plant.flows?.find((flow) => flow.name === "detroit")?.schedule;
  await mkdir(out, { mode: 0o700 });
  const priv = join(out, "private"),
    operator = join(out, "operator"),
    readable = join(out, "readable");
  await mkdir(priv, { mode: 0o700 });
  await mkdir(operator, { mode: 0o700 });
  await mkdir(readable, { mode: 0o700 });
  const results = [];
  for (const trial of order) {
    const { id, mode, control, seconds } = trial;
    const caseSeed = (seed + cases.indexOf(trial)) >>> 0;
    const options = mode === "bearing" ? bearingOptions : undefined;
    const baseline = await run(caseSeed, control, seconds, options);
    const subject = await run(caseSeed, mode, seconds, options);
    const stagger = id === "08" ? await run(caseSeed, "stagger", seconds) : undefined;
    const key = crypto.randomUUID();
    const file = `${key}.json`;
    const summary = `${key}.txt`;
    const evidence = bundle(id, subject, source, window(id, subject, baseline, stagger));
    const sha256 = await save(join(operator, file), operatorJSON(evidence));
    const summarySha256 = await save(join(readable, summary), summarize(evidence, sha256));
    const physical = await save(join(priv, `${id}.json`), {
      version: 1,
      start,
      baseline,
      subject,
      stagger,
    });
    let checks: ReturnType<typeof check> | { verified: false; unavailable: string[] };
    try {
      checks = check(id, subject, baseline, evidence.recording, stagger);
    } catch (error) {
      if (!(error instanceof MissingMeasurement)) throw error;
      checks = { verified: false, unavailable: [error.message] };
    }
    if ("unavailable" in checks)
      for (const reason of checks.unavailable ?? []) console.error(`${id}: ${reason}`);
    results.push({
      id,
      caseSeed,
      mode,
      file,
      sha256,
      summary,
      summarySha256,
      physical,
      from: evidence.from,
      to: evidence.to,
      runId: subject.runId,
      baseline: baseline.runId,
      config: subject.digest,
      checks,
    });
    console.error(
      `${id}: physical criteria ${checks.verified ? "met" : "NOT MET"}; Edge unverified`,
    );
  }
  await save(join(priv, "manifest.json"), {
    version: 1,
    site: "acme-detroit",
    commit,
    bun: Bun.version,
    seed,
    clock: "accelerated",
    start,
    schedule,
    templateSha256: hash(template),
    image: null,
    edgeDetection: null,
    scope:
      "Offline only. Checks are physical proxies, not demonstration, operator approval, blind scoring or integration passes. Times in seconds from start. No broker, Edge, database or live writes.",
    results,
  });
  return results.every((r) => r.checks.verified);
}
if (import.meta.path === Bun.main && !(await trials(Bun.argv.slice(2)))) process.exitCode = 1;
