import { z } from "zod";

const event = z.object({
  event_id: z.string().min(1),
  status: z.enum(["open", "closed"]),
  started_ms: z.number().int().positive(),
  ended_ms: z.number().int().nonnegative().nullish(),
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

interface Window {
  from: number;
  to: number;
  stopped: number;
}

function transitions(rows: string[], source: string, window?: Window) {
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
    if (window) {
      const at = e.status === "open" ? e.started_ms : e.ended_ms;
      if (!at) throw new Error("Missing closing time. Check the downtime mapping.");
      if (at < window.from || at >= window.to) continue;
      if (offset >= window.stopped) duringPause = true;
    }
    facts.set(id, JSON.stringify({ ...e, ended_ms: e.ended_ms || null }));
  }
  if (window && (!duringPause || facts.size < 3)) {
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
  const database = transitions(sql, "SQL");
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
    const window = { from: Number(from), to: Number(to), stopped: Number(stopped) };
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
