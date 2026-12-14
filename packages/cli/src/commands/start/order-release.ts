import type { Database } from "bun:sqlite";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { MiravoEvents } from "@miravo/core";
import type { MiravoTemplate } from "@miravo/shared";
import { z } from "zod";

type Lot = MiravoEvents["flow:run"];
const products = new Map([
  ["DET-A", { revision: "A1", material: "4140", nominal: 40 }],
  ["DET-B", { revision: "B1", material: "4340", nominal: 42 }],
]);

function containsPath(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

function sqlitePaths(path: string): string[] {
  return [path, `${path}-journal`, `${path}-wal`, `${path}-shm`];
}

function storagePath(path: string): string {
  let parent = dirname(path);
  while (parent !== dirname(parent) && !lstatSync(parent, { throwIfNoEntry: false }))
    parent = dirname(parent);
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1))
    throw new Error(`Use a regular file without links for ${path}.`);
  return join(realpathSync(parent), relative(parent, path));
}

function orderPaths(release: string) {
  return [release, `${release}.next`, ...sqlitePaths(`${release}.lock`)];
}

function overlaps(a: string[], b: string[]) {
  return a.some((x) => b.some((y) => containsPath(x, y) || containsPath(y, x)));
}

export function guardPresenterStorage(audit: string, journal: string, release?: string) {
  const others = [...sqlitePaths(journal), ...(release ? orderPaths(release) : [])];
  if (overlaps(sqlitePaths(audit).map(storagePath), others.map(storagePath)))
    throw new Error(
      `Keep presenter audit ${audit} separate from MIRAVO_SERIAL_JOURNAL ${journal}${release ? ` and MIRAVO_ORDER_RELEASE ${release}` : ""}, including SQLite sidecars.`,
    );
}

export function orderTemplateGuard(release: string | undefined, journal: string | undefined) {
  if (release === undefined) return;
  if (!journal || !isAbsolute(journal) || !isAbsolute(release))
    throw new Error(
      "Set MIRAVO_ORDER_RELEASE and MIRAVO_SERIAL_JOURNAL to distinct absolute file paths. Neither file can be a parent of the other.",
    );
  const name = basename(release);
  if (name === "." || name === ".." || release.endsWith("/") || release.endsWith(sep))
    throw new Error("Set MIRAVO_ORDER_RELEASE to a JSON filename, not a directory path.");
  let orders: string[];
  let sqlite: string[];
  try {
    orders = orderPaths(release).map(storagePath);
    sqlite = sqlitePaths(journal).map(storagePath);
  } catch (cause) {
    throw new Error(
      "Cannot inspect MIRAVO_ORDER_RELEASE or MIRAVO_SERIAL_JOURNAL. Use regular files without links and accessible parent directories.",
      { cause },
    );
  }
  if (overlaps(orders, sqlite))
    throw new Error(
      "Use distinct MIRAVO_ORDER_RELEASE and MIRAVO_SERIAL_JOURNAL paths, including .next, .lock and SQLite sidecars. Neither file can be a parent of the other.",
    );
  return validateOrderTemplate;
}

const route = [
  "cnc-op10",
  "cnc-op20",
  "robot-transfer",
  "press-op40",
  "conveyor-inspect",
  "robot-pack",
];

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
  const stages = route.map((id) =>
    flow.stages.find(({ stations }) => stations[0]?.replace(/^acme-detroit-/, "") === id),
  );
  if (
    flow.stages.length !== route.length ||
    stages.some(
      (stage, i) =>
        stage?.mode !== "batch" ||
        stage.stations.length !== 1 ||
        stage.from?.[0] !== stages[i - 1]?.id,
    )
  )
    throw new Error(
      "MIRAVO_ORDER_RELEASE requires the six-station Detroit route. Use acme-detroit.miravo.yaml with its original station IDs and connections.",
    );
  const source = stages[0];
  const gauge = stages[4];
  const recipes = source?.mode === "batch" && source.machining?.recipes;
  if (
    !recipes ||
    gauge?.mode !== "batch" ||
    gauge.inspection?.recheck_mm !== 0.003 ||
    flow.schedule.some(({ product }) => {
      const recipe = recipes.find((r) => r.product === product);
      return recipe?.nominal_mm !== products.get(product)?.nominal || recipe?.tolerance_mm !== 0.02;
    })
  )
    throw new Error(
      "MIRAVO_ORDER_RELEASE requires Detroit recipes. Restore the original OP10 dimensions and inspection recheck limits.",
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
  const previous = db
    .query<{ last: string | null }, []>(`SELECT max(stamp) AS last FROM (
    SELECT max(requestedAt) AS stamp FROM order_requests
    UNION ALL SELECT max(acceptedAt) FROM order_requests
    UNION ALL SELECT max(recordedAt) FROM completions
  )`)
    .get()?.last;
  let floor = previous ? Date.parse(previous) : -Infinity;
  function timestamp(newRun = false) {
    floor = Math.max(floor + (newRun ? 1 : 0), Date.now());
    return new Date(floor).toISOString();
  }
  const request = db.query(`INSERT INTO order_requests
    (runId, flow, lotSeq, productCode, quantity, requestedAt) VALUES (?, ?, ?, ?, ?, ?)`);
  const accept = db.query(`UPDATE order_requests SET orderId = ?, acceptedAt = ?
    WHERE runId = ? AND flow = ? AND lotSeq = ? AND orderId IS NULL AND acceptedAt IS NULL`);
  let pending: { runId: string; schema: ReturnType<typeof expectedRelease> } | undefined;
  function ensureRequest(lot: Lot) {
    const { runId, flow, lotSeq, productCode, quantity } = lot;
    if (pending?.runId !== runId) {
      const requestedAt = timestamp(lotSeq === 1);
      const schema = expectedRelease(lot, requestedAt);
      const result = request.run(runId, flow, lotSeq, productCode, quantity, requestedAt);
      if (result.changes !== 1)
        throw new Error("Order request not recorded. Check journal constraints.");
      pending = { runId, schema };
    }
    return pending.schema;
  }
  function check(lot: MiravoEvents["flow:lot"]) {
    if (!ensureRequest(lot).safeParse(readRelease(path)).success) lot.wait();
  }
  function commit({ runId, flow, lotSeq }: Lot) {
    const result = accept.run(`DET-${runId}-${lotSeq}`, timestamp(), runId, flow, lotSeq);
    if (result.changes !== 1)
      throw new Error(
        "Order acceptance not recorded. Reconcile the pending order before restarting.",
      );
    pending = undefined;
  }
  return { ensureRequest, check, commit, timestamp };
}
