import { start } from "./campaign-trace.ts";
import type { Observation, Signal } from "./evidence.ts";
import type { TrialEvidence } from "./trials.ts";
import type { Run } from "./trials-run.ts";

export const iso = (t: number) => new Date(Date.parse(start) + t * 1000).toISOString();

export function serialReceipts(completions: Run["completions"], from: number, to: number) {
  const parts = [];
  for (const e of completions) {
    const step = e.history.at(-1);
    if (!step) continue;
    const t = step.handedOff ?? step.finished;
    if (t < from || t >= to) continue;
    const gauge = step.inspection;
    parts.push({
      at: iso(t),
      started: iso(step.started),
      station: e.station,
      serial: e.serialId,
      lot: e.lotId,
      product: e.productCode,
      disposition: e.disposition,
      inspection: gauge && {
        unit: gauge.unit,
        lower: gauge.lower,
        upper: gauge.upper,
        readings: gauge.readings.map((m) => ({ at: iso(m.time), measured: m.measured })),
      },
    });
  }
  return parts;
}

const key = ({ asset, signal }: Signal | Observation) => `${asset}.${signal}`;
const clock = (iso: string) => iso.slice(11, 19);
const rounded = (value: number) => Number(value.toFixed(5));
const mean = (xs: number[]) => rounded(xs.reduce((sum, n) => sum + n, 0) / xs.length);

export function operatorJSON({ recording, parts, ...header }: TrialEvidence) {
  const { catalog, observations, transitions } = recording;
  const fields = Object.entries(header).map(
    ([name, value]) => `"${name}":${JSON.stringify(value)}`,
  );
  const rows = (items: unknown[]) =>
    items.map((item, i) => JSON.stringify(item) + (i === items.length - 1 ? "" : ","));
  return [
    `{${fields.join(",")},"recording":{"catalog":${JSON.stringify(catalog)},"observations":[`,
    ...rows(observations),
    `],"transitions":${JSON.stringify(transitions)}},"parts":[`,
    ...rows(parts),
    "]}",
  ].join("\n");
}

interface Snapshot {
  at: string;
  readings: Map<string, Observation>;
  firstLine?: number;
}

function timeline({ from, to, intervalSeconds, recording }: TrialEvidence) {
  const step = intervalSeconds * 1000;
  const start = Date.parse(recording.catalog.startedAt);
  const first = start + Math.ceil((Date.parse(from) - start) / step) * step;
  const rows: Snapshot[] = [];
  const end = Date.parse(to);
  for (let at = first; at < end; at += step)
    rows.push({ at: new Date(at).toISOString(), readings: new Map() });
  for (const [index, observation] of recording.observations.entries()) {
    const row = rows[(Date.parse(observation.observedAt) - first) / step];
    if (!row || row.readings.has(key(observation)))
      throw new Error("Capture one Detroit reading per signal and snapshot inside the UTC window.");
    row.firstLine ??= index + 2;
    row.readings.set(key(observation), observation);
  }
  return rows;
}

function gaps(rows: Snapshot[], name: string) {
  const ranges: string[] = [];
  for (let i = 0; i < rows.length; ) {
    const row = rows[i];
    if (!row) break;
    const quality = row.readings.get(name)?.quality;
    const start = i++;
    if (quality === "good") continue;
    while (i < rows.length && rows[i]?.readings.get(name)?.quality === quality) i++;
    ranges.push(
      `${name} ${quality ?? "absent"} ${clock(row.at)}..${clock(rows[i - 1]?.at ?? row.at)} n=${i - start}`,
    );
  }
  return ranges;
}

function cell(rows: Snapshot[], signal: Signal) {
  const values = rows.flatMap((row) => {
    const reading = row.readings.get(key(signal));
    return reading?.quality === "good" ? [reading.value] : [];
  });
  if (!values.length) return "-";
  const coverage = values.length < rows.length ? `(${values.length}/${rows.length})` : "";
  if (signal.unit === "count") return `${values[0]}->${values.at(-1)}${coverage}`;
  if (values.every((v) => typeof v === "number")) return `${mean(values)}${coverage}`;
  return [...new Set(values)].map((v) => JSON.stringify(v)).join("/") + coverage;
}

function demand(rows: Snapshot[], interval: number) {
  const meters = new Map([
    ["grid", "genset-001.grid_kw"],
    ["production", "genset-001.production_kw"],
    ["air", "compressor-001.motor_current"],
    ["drive", "vfd-001.output_power"],
    ["frequency", "vfd-001.output_frequency"],
  ]);
  const lines: string[] = [];
  for (const [label, meter] of meters) {
    let max = -Infinity;
    let peak: Snapshot | undefined;
    for (const row of rows) {
      const n = row.readings.get(meter)?.value;
      if (typeof n === "number" && n > max) {
        peak = row;
        max = n;
      }
    }
    if (!peak) continue;
    const values = [];
    for (const [name, signal] of meters) {
      const n = peak.readings.get(signal)?.value;
      values.push(`${name}=${typeof n === "number" ? rounded(n) : "-"}`);
    }
    lines.push(`${clock(peak.at)} L${peak.firstLine} ${values.join(" ")} (first ${label} maximum)`);
  }
  if (!lines.length) return lines;
  lines.unshift(
    "",
    "Concurrent readings: grid and production kW, air motor A, drive kW, frequency Hz. Do not sum with grid.",
  );
  const kw = rows.map((row) => row.readings.get("genset-001.grid_kw")?.value);
  if (interval === 1 && kw.length > 1 && kw.every((n) => typeof n === "number")) {
    const energy = kw.slice(1).reduce((sum, n) => sum + n, 0) / 3600;
    lines.push(
      `First to last snapshot: estimated ${rounded(energy)} kWh, ${rounded(energy * 0.12)} USD (sum right-end grid kW / 3600; assumed 0.12 USD/kWh, no demand charge).`,
    );
  } else lines.push("No energy estimate without continuous one-second grid samples.");
  return lines;
}

function measurements(rows: Snapshot[], signals: Signal[]) {
  const lines: string[] = [];
  for (const s of signals) {
    const name = key(s);
    const values = rows.flatMap(({ at, readings }) => {
      const n = readings.get(name)?.value;
      return typeof n === "number" ? [{ at, n }] : [];
    });
    let range = "";
    if (values.length) {
      const low = values.reduce((a, b) => (a.n <= b.n ? a : b));
      const high = values.reduce((a, b) => (a.n >= b.n ? a : b));
      range = ` min=${rounded(low.n)}@${clock(low.at)} max=${rounded(high.n)}@${clock(high.at)}`;
    }
    lines.push(
      `${s.displayTag} ${s.equipment} (${s.protocol}) ${name} [${s.unit ?? "text"}]${range}`,
    );
  }
  const missing = signals.flatMap((s) => gaps(rows, key(s)));
  lines.push(
    "",
    "Non-good or absent snapshots (inclusive; not evidence of zero):",
    ...missing.slice(0, 50),
  );
  if (!missing.length) lines.push("None");
  if (missing.length > 50) lines.push(`${missing.length - 50} further ranges in raw data.`);
  lines.push(
    "",
    "Inclusive UTC groups: good-snapshot means, first->last counts, distinct text, (good/expected) if partial, - no good value. L = first raw line.",
  );
  const size = Math.ceil(rows.length / 20);
  const groups = Map.groupBy(signals, (s) => {
    if (!s.unit || s.unit === "count") return "production";
    if (s.asset === "genset-001") return "power";
    if (s.asset === "compressor-001" || s.asset === "cnc-op10") return "air and machining";
    return "cooling";
  });
  for (const columns of groups.values()) {
    lines.push("", `UTC | L | ${columns.map(key).join(" | ")}`);
    for (let i = 0; i < rows.length; i += size) {
      const group = rows.slice(i, i + size);
      const first = group[0],
        last = group.at(-1);
      if (first && last)
        lines.push(
          `${clock(first.at)}..${clock(last.at)} | ${first.firstLine ?? "-"} | ${columns.map((s) => cell(group, s)).join(" | ")}`,
        );
    }
  }
  return lines;
}

function receipts(parts: TrialEvidence["parts"], firstLine: number) {
  if (!parts.length) return [];
  const lines = [
    "",
    `Serial receipts L${firstLine}..${firstLine + parts.length - 1}. Receipts within window only; starts and earlier attempts may precede it. Packing is not shipment or an independent gauge.`,
  ];
  const indexed = parts.map((part, i) => ({ ...part, line: firstLine + i }));
  for (const [lot, events] of Map.groupBy(indexed, (p) => `${p.lot} ${p.product}`)) {
    const packed = new Map(
      events
        .filter((p) => p.station === "robot-pack" && p.disposition === "good")
        .map((p) => [p.serial, p]),
    );
    const inspected = events.flatMap((p) => (p.inspection ? [{ ...p, ...p.inspection }] : []));
    const rechecked = inspected.filter((p) => p.readings.length > 1);
    const scrap = inspected.filter((p) => p.disposition === "scrap");
    lines.push(
      `${lot} inspected=${inspected.length} rechecked=${rechecked.length} scrap=${scrap.length} packed=${packed.size} (scrap at inspection only)`,
    );
    const packs = [...packed.values()];
    for (const p of packs.length <= 10 ? packs : [packs[0], packs.at(-1)]) {
      if (!p) continue;
      const cut = events.find((i) => i.station === "cnc-op10" && i.serial === p.serial);
      const gauge = inspected.find((i) => i.serial === p.serial);
      const last = gauge?.readings.at(-1);
      lines.push(
        `Pack L${p.line} ${p.serial}@${p.at.slice(11, 23)} roughing start=${cut ? `${cut.started.slice(11, 23)} L${cut.line}` : "-"} inspection=${last && gauge ? `${rounded(last.measured)} ${gauge.unit} L${gauge.line}` : "-"}`,
      );
    }
    if (!inspected.length) continue;
    const limits = new Set(inspected.map((p) => `${p.lower}..${p.upper} ${p.unit}`));
    lines.push(
      `Inspection limits ${[...limits].join(", ")}. Last reading per receipt: min/mean/max. L = group start.`,
    );
    const size = Math.ceil(inspected.length / 10);
    for (let i = 0; i < inspected.length; i += size) {
      const group = inspected.slice(i, i + size);
      const first = group[0],
        last = group.at(-1);
      if (!first || !last) continue;
      const values = group.flatMap((p) => p.readings.at(-1)?.measured ?? []);
      const range = values.length
        ? `${rounded(Math.min(...values))}/${mean(values)}/${rounded(Math.max(...values))}`
        : "-";
      lines.push(
        `${clock(first.at)}..${clock(last.at)} L${first.line} n=${values.length} ${range} scrap=${group.filter((p) => p.disposition === "scrap").length}`,
      );
    }
    const details = inspected.filter((p) => p.readings.length > 1 || p.disposition === "scrap");
    if (!details.length) continue;
    lines.push(
      "Rechecks and inspection scrap: measured@UTC, recorded disposition, good pack receipt if observed.",
    );
    for (const p of details.slice(0, 50)) {
      const pack = packed.get(p.serial);
      const values = p.readings
        .map((r) => {
          const side = r.measured > p.upper ? " above" : r.measured < p.lower ? " below" : "";
          return `${rounded(r.measured)}@${r.at.slice(11, 23)}${side}`;
        })
        .join(" -> ");
      lines.push(
        `L${p.line} ${p.serial} ${values} ${p.disposition} pack=${pack ? `${pack.at.slice(11, 23)} L${pack.line}` : "-"}`,
      );
    }
    if (details.length > 50) lines.push(`${details.length - 50} more in raw receipts.`);
  }
  return lines;
}

export function summarize(evidence: TrialEvidence, sha256: string) {
  const {
    recording: { catalog, observations },
    from,
    to,
    scope,
    intervalSeconds,
  } = evidence;
  const rows = timeline(evidence);
  const lines = [
    scope,
    `Run ${catalog.runId} [${from}, ${to}) every ${intervalSeconds} s. Times below are UTC on ${from.slice(0, 10)}.`,
    `Raw JSON SHA-256 ${sha256}. Read in 40-line portions (1-based offset, limit 40).`,
    observations.length
      ? `L1 catalog; observations L2..${observations.length + 1}, one per line (index = line - 2).`
      : "L1 catalog; no observations.",
  ];
  if (catalog.signals.some((s) => s.asset === "cnc-op10"))
    lines.push(
      "Line: cnc-op10 -> cnc-op20 -> robot-transfer -> press-op40 -> conveyor-inspect -> robot-pack.",
      "Site: compressor-001 supplies both robots and press; vfd-001 drives pump-coolant; pump and chiller-001 serve both CNCs. genset-001 meters site power.",
    );
  lines.push(
    ...demand(rows, intervalSeconds),
    ...receipts(evidence.parts, observations.length + 3),
    "",
    ...measurements(rows, catalog.signals),
  );
  return `${lines.join("\n")}\n`;
}
