import { z } from "zod";

const event = z.object({
  event_id: z.string().min(1),
  status: z.enum(["open", "closed"]),
  started_ms: z.number().int().positive(),
  ended_ms: z.number().int().nonnegative().nullable(),
  duration_s: z.number().nonnegative().nullable(),
  site: z.literal("Detroit"),
  area: z.string().min(1),
  line: z.string().min(1),
  station: z.string(),
  category: z.string(),
  reason: z.string(),
});
const record = z.object({ partition: z.literal(0), offset: z.number().int(), value: z.string() });

function parse(line: string, source: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    throw new Error(`Invalid JSON in ${source}. Check the native Kafka mapping and rpk output.`);
  }
}

const run = z.object({
  runId: z.string().trim().min(1),
  runStart: z.number().int(),
  runEnd: z.number().int().nullable(),
});

interface Window {
  runStart: number;
  runEnd: number | null;
  from: number;
  to: number;
  stopped: number;
}

function transitions(rows: string[], source: "Kafka" | "SQL", window: Window) {
  const facts = new Map<string, string>();
  const seen = new Set<string>();
  let duringPause = false;
  for (const [offset, row] of rows.entries()) {
    const result = event.safeParse(parse(row, source));
    if (!result.success)
      throw new Error(`Invalid ${source} transition. Check downtime field names and types.`);
    const e = result.data;
    const id = JSON.stringify([e.event_id, e.status]);
    if (seen.has(id)) throw new Error(`Duplicate ${source} transition. Check delivery retries.`);
    seen.add(id);
    const at = e.status === "open" ? e.started_ms : e.ended_ms;
    if (!at) throw new Error("Missing closing time. Check the downtime mapping.");
    if (
      e.started_ms < window.runStart ||
      at < e.started_ms ||
      (window.runEnd !== null && at >= window.runEnd)
    ) {
      throw new Error(`${source} event crosses a run boundary. Start a fresh capture.`);
    }
    if (source === "Kafka") {
      if (at < window.from || at >= window.to) continue;
      if (offset >= window.stopped) duringPause = true;
    }
    facts.set(id, JSON.stringify({ ...e, ended_ms: e.ended_ms || null }));
  }
  if (source === "Kafka" && (!duringPause || facts.size < 3)) {
    throw new Error(
      "Need three in-window transitions including a delivery during pause. Start a longer capture.",
    );
  }
  return facts;
}

export function compare(
  first: string[],
  resumed: string[],
  replay: string[],
  sql: string[],
  end: number,
  window: Window,
) {
  if (
    first.length !== 2 ||
    !resumed.length ||
    first.length + resumed.length !== end ||
    replay.length !== end
  ) {
    throw new Error(
      "Incomplete capture. Check group offsets, retention and the final high watermark.",
    );
  }
  if (window.from < window.runStart || (window.runEnd !== null && window.to > window.runEnd)) {
    throw new Error("Capture spans multiple runs. Start a fresh capture.");
  }
  const group = first.concat(resumed);
  const payloads = replay.map((line, offset) => {
    const a = record.safeParse(parse(line, "replay"));
    const b = record.safeParse(parse(group[offset], "consumer group"));
    if (
      !a.success ||
      !b.success ||
      a.data.offset !== offset ||
      b.data.offset !== offset ||
      a.data.value !== b.data.value
    ) {
      throw new Error(
        `Replay mismatch at offset ${offset}. Check the committed offset and topic retention.`,
      );
    }
    return a.data.value;
  });
  const stream = transitions(payloads, "Kafka", window);
  const database = transitions(sql, "SQL", window);
  if (
    database.size !== stream.size ||
    [...stream].some(([id, value]) => database.get(id) !== value)
  ) {
    throw new Error(
      `SQL mismatch (${database.size} SQL, ${stream.size} Kafka). Check both delivery windows and event fields.`,
    );
  }
  return { first: first.length, resumed: resumed.length, replayed: end, matched: database.size };
}

if (import.meta.main) {
  const [, , dir, output, end, from, to, stopped] = Bun.argv;
  async function lines(file: string) {
    const text = (await Bun.file(file).text()).trim();
    return text ? text.split("\n") : [];
  }
  try {
    const initial = run.safeParse(await Bun.file(`${dir}/run`).json());
    const resolved = run.safeParse(await Bun.file(`${output}/run`).json());
    if (
      !initial.success ||
      !resolved.success ||
      initial.data.runId !== resolved.data.runId ||
      initial.data.runStart !== resolved.data.runStart
    ) {
      throw new Error("Unknown or changed run. Check ops_runs and start a fresh capture.");
    }
    const window = {
      ...resolved.data,
      from: Number(from),
      to: Number(to),
      stopped: Number(stopped),
    };
    const counts = compare(
      await lines(`${dir}/first`),
      await lines(`${dir}/committed/resumed`),
      await lines(`${output}/replay`),
      await lines(`${output}/sql`),
      Number(end),
      window,
    );
    console.log(JSON.stringify({ ...window, ...counts }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Check the capture directory.");
    process.exitCode = 1;
  }
}
