import type { Database } from "bun:sqlite";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { basename, isAbsolute, relative, sep } from "node:path";
import type { MiravoEvents } from "@miravo/core";
import type { MiravoTemplate } from "@miravo/shared";
import { z } from "zod";

type Lot = MiravoEvents["flow:lot"];
const products = new Map([
  ["DET-A", { revision: "A1", material: "4140" }],
  ["DET-B", { revision: "B1", material: "4340" }],
]);

function containsPath(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

export function orderTemplateGuard(release: string | undefined, journal: string | undefined) {
  if (release === undefined) return;
  if (
    !journal ||
    !isAbsolute(journal) ||
    !isAbsolute(release) ||
    containsPath(release, journal) ||
    containsPath(journal, release)
  )
    throw new Error(
      "Set MIRAVO_ORDER_RELEASE and MIRAVO_SERIAL_JOURNAL to distinct absolute file paths. Neither file can be a parent of the other.",
    );
  const name = basename(release);
  if (name === "." || name === ".." || release.endsWith("/") || release.endsWith(sep))
    throw new Error("Set MIRAVO_ORDER_RELEASE to a JSON filename, not a directory path.");
  let file: ReturnType<typeof lstatSync>;
  try {
    file = lstatSync(release, { throwIfNoEntry: false });
  } catch (cause) {
    throw new Error(
      "Cannot inspect MIRAVO_ORDER_RELEASE. Check that all parent paths are accessible directories.",
      { cause },
    );
  }
  if (file && !file.isFile())
    throw new Error(
      "Set MIRAVO_ORDER_RELEASE to a regular JSON file path, not a directory or link.",
    );
  return validateOrderTemplate;
}

function validateOrderTemplate(template: MiravoTemplate | undefined, extra: number): void {
  const flow = template?.flows?.[0];
  if (
    extra ||
    template?.flows?.length !== 1 ||
    !flow?.serials ||
    flow.name !== "detroit" ||
    flow.schedule.some(({ product }) => !products.has(product))
  )
    throw new Error(
      "MIRAVO_ORDER_RELEASE requires one template with a single serial flow named 'detroit' scheduled for DET-A or DET-B. Select the Detroit template or unset MIRAVO_ORDER_RELEASE.",
    );
}

function readRelease(path: string): unknown {
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = fstatSync(fd);
    if (!file.isFile() || file.size > 4096) return;
    const bytes = Buffer.alloc(file.size);
    if (readSync(fd, bytes) !== bytes.length) return;
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function expectedRelease(lot: Lot, plannedAt: string) {
  const product = products.get(lot.productCode);
  if (!product) throw new Error("Use DET-A or DET-B for business orders.");
  return z.strictObject({
    version: z.literal(1),
    runId: z.literal(lot.runId),
    flow: z.literal(lot.flow),
    lotSeq: z.literal(lot.lotSeq),
    productCode: z.literal(lot.productCode),
    quantity: z.literal(lot.quantity),
    orderId: z.literal(`DET-${lot.runId}-${lot.lotSeq}`),
    revision: z.literal(product.revision),
    material: z.literal(product.material),
    plannedAt: z.literal(plannedAt),
  });
}

export function orderGate(db: Database, path: string) {
  db.exec(`CREATE TABLE IF NOT EXISTS order_requests (
    sequence INTEGER PRIMARY KEY,
    runId TEXT NOT NULL,
    flow TEXT NOT NULL,
    lotSeq INTEGER NOT NULL CHECK (lotSeq >= 1),
    productCode TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    requestedAt TEXT NOT NULL,
    orderId TEXT UNIQUE,
    acceptedAt TEXT,
    UNIQUE(runId, flow, lotSeq)
  ) STRICT`);
  const request = db.query(`INSERT INTO order_requests
    (runId, flow, lotSeq, productCode, quantity, requestedAt) VALUES (?, ?, ?, ?, ?, ?)`);
  const accept = db.query(`UPDATE order_requests SET orderId = ?, acceptedAt = ?
    WHERE runId = ? AND flow = ? AND lotSeq = ? AND orderId IS NULL AND acceptedAt IS NULL`);
  let pending: { runId: string; schema: ReturnType<typeof expectedRelease> } | undefined;
  return (lot: Lot) => {
    const { runId, flow, lotSeq, productCode, quantity } = lot;
    if (pending?.runId !== runId) {
      const requestedAt = new Date().toISOString();
      const schema = expectedRelease(lot, requestedAt);
      const result = request.run(runId, flow, lotSeq, productCode, quantity, requestedAt);
      if (result.changes !== 1)
        throw new Error("Order request not recorded. Check journal constraints.");
      pending = { runId, schema };
    }
    const release = pending.schema.safeParse(readRelease(path));
    if (!release.success) return lot.wait();
    const result = accept.run(release.data.orderId, new Date().toISOString(), runId, flow, lotSeq);
    if (result.changes !== 1)
      throw new Error(
        "Order acceptance not recorded. Reconcile the pending order before restarting.",
      );
    pending = undefined;
  };
}
