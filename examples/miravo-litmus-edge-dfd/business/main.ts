import { Database } from "bun:sqlite";
import { rename, rm } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { SQL } from "bun";
import { type Completion, receipt, releaseFor, snapshot } from "./journal.ts";

function required(key: string) {
  const value = Bun.env[key];
  if (!value?.trim()) throw new Error(`Set ${key} before starting Detroit business.`);
  return value;
}

async function record(tx: SQL, row: Completion) {
  const [order] = await tx`SELECT order_id,quantity,product,accepted_at<=${row.recordedAt} AS timely
 FROM business_orders JOIN business_acceptances USING(order_id)
 WHERE run_id=${row.runId} AND lot_seq=${row.lotSeq}`;
  if (!order) {
    const [known] = await tx`SELECT 1 FROM business_requests WHERE run_id=${row.runId} LIMIT 1`;
    if (!known) return;
    throw new Error(
      `Missing accepted order at completion ${row.sequence}. Restore the matching request and acceptance.`,
    );
  }
  if (order.product !== row.productCode)
    throw new Error(
      `Product mismatch at completion ${row.sequence}. Restore the matching journal row.`,
    );
  if (!order.timely)
    throw new Error(
      `Completion ${row.sequence} precedes acceptance. Reconcile journal timestamps.`,
    );
  const { station, previous, history } = receipt(row, Number(order.quantity));
  await tx`INSERT INTO business_receipts(source_seq,order_id,serial_id,station,disposition,occurred_at,history,previous_state)
 SELECT ${row.sequence},${order.order_id},${row.serialId},${station},${row.disposition},${row.recordedAt},${history}::text::jsonb,
 CASE WHEN ${previous}::text IS NULL THEN 'reserved'
 WHEN EXISTS(SELECT FROM business_receipts WHERE serial_id=${row.serialId} AND station=${previous} AND order_id=${order.order_id} AND disposition='good' AND previous_state<>'gap') THEN ${previous}::text ELSE 'gap' END
 ON CONFLICT(serial_id,station) DO NOTHING`;
}

async function propose(tx: SQL) {
  await tx`INSERT INTO business_proposals(run_id,request_id,asset,occurred_at,reason,source_id)
 SELECT r.run_id, r.request_id, e.root_asset, to_timestamp(e.started_ms/1000.0),e.summary,e.id
 FROM correlation_events e CROSS JOIN LATERAL (
 SELECT run_id, request_seq, 'service:' || run_id || ':' || e.started_ms || ':' || e.event_id AS request_id FROM business_requests
 WHERE planned_at<=to_timestamp(e.started_ms/1000.0) ORDER BY planned_at DESC,request_seq DESC LIMIT 1
 ) r WHERE e.site='Detroit' AND e.started_ms<=extract(epoch FROM now())*1000
 AND (EXISTS(SELECT FROM business_orders o WHERE o.run_id=r.run_id)
      OR EXISTS(SELECT FROM business_requests newer WHERE newer.request_seq>r.request_seq AND newer.run_id<>r.run_id))
 AND NOT EXISTS(SELECT FROM business_proposals p WHERE p.request_id=r.request_id)
 ORDER BY e.id LIMIT 64 ON CONFLICT DO NOTHING`;
}

async function cycle(sql: SQL, db: Database) {
  return sql.begin(async (tx) => {
    const [cursor] = await tx`SELECT request_seq,completion_seq FROM business_cursor FOR UPDATE`;
    let request = Number(cursor.request_seq);
    let completion = Number(cursor.completion_seq);
    const { requests, completions, caughtUp } = snapshot(db, request, completion);
    let pending: ReturnType<typeof releaseFor> | undefined;
    let shortage: string | undefined;
    for (const row of requests) {
      const order = releaseFor(row);
      const { runId, orderId, lotSeq, productCode, revision, material, quantity, plannedAt } =
        order;
      const [match] = await tx`WITH registered AS (
 INSERT INTO business_requests(request_seq,run_id,order_id,product,quantity,planned_at)
 VALUES (${row.sequence},${runId},${orderId},${productCode},${quantity},${plannedAt})
 ON CONFLICT DO NOTHING RETURNING 1
 ) SELECT 1 FROM registered UNION ALL SELECT 1 FROM business_requests
 WHERE request_seq=${row.sequence} AND order_id=${orderId} AND product=${productCode} AND quantity=${quantity} AND planned_at=${plannedAt}`;
      if (!match) throw new Error("Order cursor mismatch. Restore the matching journal volume.");
      if (row.sequence !== request) {
        const inserted =
          await tx`INSERT INTO business_orders(request_seq,run_id,order_id,lot_seq,product,revision,material,quantity,planned_at)
 SELECT ${row.sequence},${runId},${orderId},${lotSeq},${productCode},${revision},${material},${quantity},${plannedAt}
 WHERE (SELECT available FROM ops_inventory WHERE material=${material}) >= ${quantity}::bigint RETURNING order_id`;
        if (!inserted.length) {
          if (
            !row.acceptedAt &&
            requests.some((next) => next.sequence > row.sequence && next.runId !== runId)
          ) {
            request = row.sequence;
            continue;
          }
          shortage = material;
          break;
        }
        request = row.sequence;
      }
      if (row.acceptedAt) {
        await tx`INSERT INTO business_acceptances VALUES (${orderId},${row.acceptedAt}) ON CONFLICT DO NOTHING`;
      } else if (caughtUp && row === requests.at(-1)) pending = order;
    }
    if (caughtUp) {
      for (const row of completions) {
        if (
          shortage &&
          requests.some(
            (order) =>
              order.sequence > request && order.runId === row.runId && order.lotSeq === row.lotSeq,
          )
        )
          break;
        if (row.version === 1 && row.flow === "detroit") await record(tx, row);
        completion = row.sequence;
      }
      await propose(tx);
    }
    if (request !== Number(cursor.request_seq) || completion !== Number(cursor.completion_seq))
      await tx`UPDATE business_cursor SET request_seq=${request},completion_seq=${completion}`;
    return { pending, shortage };
  });
}

const heartbeat = "/tmp/business-ready";
async function main() {
  const journal = required("JOURNAL_PATH");
  const release = required("RELEASE_PATH");
  if (!isAbsolute(journal) || !isAbsolute(release))
    throw new Error("Use absolute paths for JOURNAL_PATH and RELEASE_PATH.");
  if (required("PGUSER") !== "detroit_business" || required("PGDATABASE") !== "acme")
    throw new Error("Use PGUSER=detroit_business and PGDATABASE=acme.");
  const sql = new SQL({
    adapter: "postgres",
    hostname: required("PGHOST"),
    username: "detroit_business",
    password: required("PGPASSWORD"),
    database: "acme",
    max: 1,
    connectionTimeout: 5,
  });
  let db: Database | undefined;
  while (true) {
    try {
      db ??= new Database(journal, { readonly: true });
      const { pending, shortage } = await cycle(sql, db);
      if (pending) {
        await Bun.write(`${release}.next`, JSON.stringify(pending));
        await rename(`${release}.next`, release);
      } else await rm(release, { force: true });
      if (shortage)
        throw new Error(
          `Insufficient ${shortage} stock. Reconcile reservations and replenish before release.`,
        );
      await Bun.write(heartbeat, String(Date.now()));
      await Bun.sleep(1000);
    } catch (error) {
      db?.close();
      db = undefined;
      await rm(heartbeat, { force: true });
      console.error(
        "Detroit business: check journal, PostgreSQL and release mount. Retrying in 3s.",
        error instanceof Error ? error.message : "Unknown failure",
      );
      await Bun.sleep(3000);
    }
  }
}
if (import.meta.main) {
  if (Bun.argv.includes("--health"))
    process.exit(
      Date.now() -
        Number(
          await Bun.file(heartbeat)
            .text()
            .catch(() => ""),
        ) <
        15000
        ? 0
        : 1,
    );
  await main();
}
