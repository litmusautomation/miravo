import type { Database } from "bun:sqlite";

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

export function snapshot(db: Database, request: number, completion: number) {
  return db.transaction(() => {
    const requests = db
      .query<Request, [number]>(
        "SELECT * FROM order_requests WHERE sequence >= ? ORDER BY sequence LIMIT 33",
      )
      .all(request);
    if (request && requests[0]?.sequence !== request)
      throw new Error("Missing order cursor. Restore the matching journal volume.");
    const completions =
      requests.length === 33
        ? []
        : db
            .query<Completion, [number]>(
              `SELECT sequence,version,flow,runId,lotSeq,productCode,serialId,serialSeq,station,disposition,recordedAt,history FROM completions WHERE sequence > ? ORDER BY sequence LIMIT 128`,
            )
            .all(completion);
    return { requests: requests.slice(0, 32), completions, caughtUp: requests.length < 33 };
  })();
}
