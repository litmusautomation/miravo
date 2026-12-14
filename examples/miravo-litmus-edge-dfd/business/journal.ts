import { Database } from "bun:sqlite";
import { rename, rm } from "node:fs/promises";

interface Request {
  sequence: number;
  runId: string;
  flow: string;
  lotSeq: number;
  productCode: string;
  quantity: number;
  requestedAt: string;
  orderId: string | null;
  acceptedAt: string | null;
}
export interface Completion {
  version: number;
  flow: string;
  sequence: number;
  runId: string;
  lotSeq: number;
  productCode: string;
  serialId: string;
  serialSeq: number;
  station: string;
  disposition: string;
  recordedAt: string;
  history: string;
}

export function releaseFor(row: Request) {
  const { runId, flow, lotSeq, productCode, quantity, requestedAt: plannedAt } = row;
  const orderId = `DET-${runId}-${lotSeq}`;
  if (
    flow !== "detroit" ||
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(runId) ||
    !Number.isSafeInteger(lotSeq) ||
    lotSeq < 1 ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    !["DET-A", "DET-B"].includes(productCode) ||
    new Date(plannedAt).toISOString() !== plannedAt ||
    (row.orderId !== null && row.orderId !== orderId) ||
    (row.acceptedAt === null) !== (row.orderId === null) ||
    (row.acceptedAt !== null &&
      (new Date(row.acceptedAt).toISOString() !== row.acceptedAt || row.acceptedAt < plannedAt))
  ) {
    throw new Error(
      `Invalid order request ${row.sequence}. Check the Detroit journal and schedule.`,
    );
  }
  const standard = productCode === "DET-A";
  return {
    version: 1,
    runId,
    flow,
    lotSeq,
    productCode,
    quantity,
    orderId,
    revision: standard ? "A1" : "B1",
    material: standard ? "4140" : "4340",
    plannedAt,
  };
}

const route = [
  "cnc-op10",
  "cnc-op20",
  "robot-transfer",
  "press-op40",
  "conveyor-inspect",
  "robot-pack",
];
function stationId(value: string) {
  return value.replace(/^acme-detroit-/, "");
}

export function receipt(row: Completion, quantity: number) {
  const station = stationId(row.station);
  const index = route.indexOf(station);
  const start = (row.lotSeq - 1) * quantity;
  if (
    index < 0 ||
    !Number.isSafeInteger(row.serialSeq) ||
    row.serialSeq <= start ||
    row.serialSeq > start + quantity ||
    row.serialId !== `${row.runId}:${row.serialSeq}`
  ) {
    throw new Error(
      `Unexpected serial or station at receipt ${row.sequence}. Check the Detroit route and lot size.`,
    );
  }
  const history = JSON.parse(row.history);
  if (!Array.isArray(history) || !history.length || history.at(-1)?.disposition !== row.disposition)
    throw new Error(`Invalid history at receipt ${row.sequence}. Check the serial journal.`);
  const measured = history.map(
    ({ station, disposition, started, finished, handedOff, machining, inspection }) => ({
      station: stationId(station),
      disposition,
      started,
      finished,
      handedOff,
      machining: machining && { wearMember: machining.wearMember, wearPct: machining.wearPct },
      inspection: inspection && {
        unit: inspection.unit,
        lower: inspection.lower,
        upper: inspection.upper,
        readings: inspection.readings.map(
          ({
            attempt,
            time,
            measured,
            decision,
          }: {
            attempt: number;
            time: number;
            measured: number;
            decision: string;
          }) => ({ attempt, time, measured, decision }),
        ),
      },
    }),
  );
  if (
    measured.at(-1)?.station !== station ||
    measured.some((step) => !route.includes(step.station))
  )
    throw new Error(`Invalid station history at receipt ${row.sequence}. Check the Detroit route.`);
  return { station, previous: route[index - 1] ?? null, history: JSON.stringify(measured) };
}

interface Poll {
  pending?: ReturnType<typeof releaseFor> | undefined;
  shortage?: string | undefined;
}

export async function publish(release: string, poll: () => Promise<Poll>) {
  using lock = new Database(`${release}.lock`);
  lock.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
  try {
    const { pending, shortage } = await poll();
    if (pending) {
      await Bun.write(`${release}.next`, JSON.stringify(pending));
      await rename(`${release}.next`, release);
    } else await rm(release, { force: true });
    return shortage;
  } finally {
    lock.exec("ROLLBACK");
  }
}

export function snapshot(
  db: Database,
  request: number,
  completion: number,
  firstReceipt = Infinity,
) {
  return db.transaction(() => {
    const requests = db
      .query<Request, [number]>(
        "SELECT * FROM order_requests WHERE sequence >= ? ORDER BY sequence LIMIT 33",
      )
      .all(request);
    if (request && requests[0]?.sequence !== request)
      throw new Error("Missing order cursor. Restore the matching journal volume.");
    let expected = request || 1;
    for (const row of requests) {
      if (row.sequence !== expected)
        throw new Error(
          `Missing order sequence ${expected}. Restore the matching journal before replay.`,
        );
      expected++;
    }
    if (completion && !db.query("SELECT 1 FROM completions WHERE sequence = ?").get(completion)) {
      throw new Error(
        `Missing completion cursor ${completion}. Restore the matching journal volume.`,
      );
    }
    const completions =
      requests.length === 33 || !requests.length
        ? []
        : db
            .query<Completion, [number]>(
              `SELECT sequence,version,flow,runId,lotSeq,productCode,serialId,serialSeq,station,disposition,recordedAt,history FROM completions WHERE sequence > ? ORDER BY sequence LIMIT 128`,
            )
            .all(completion);
    const first = db
      .query<Pick<Request, "requestedAt">, []>(
        "SELECT requestedAt FROM order_requests ORDER BY sequence LIMIT 1",
      )
      .get();
    const knownRun = db.query("SELECT 1 FROM order_requests WHERE runId = ? LIMIT 1");
    let previous = completion;
    let legacyThrough = completion;
    for (const row of completions) {
      if (
        legacyThrough === previous &&
        row.sequence < firstReceipt &&
        first &&
        row.recordedAt < first.requestedAt &&
        new Date(row.recordedAt).toISOString() === row.recordedAt &&
        !knownRun.get(row.runId)
      ) {
        legacyThrough = row.sequence;
      } else if (row.sequence !== previous + 1) {
        throw new Error(
          `Missing completion sequence ${previous + 1} through ${row.sequence - 1}. Restore the missing journal rows to resume replay.`,
        );
      }
      previous = row.sequence;
    }
    const caughtUp = requests.length < 33;
    return {
      requests: requests.slice(0, 32),
      completions,
      legacyThrough,
      caughtUp,
      drained: caughtUp && requests.length > 0 && completions.length < 128,
    };
  })();
}
