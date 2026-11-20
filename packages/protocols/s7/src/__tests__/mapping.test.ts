import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCoreStack, createPumpModel } from "../../../../core/src/test-fixtures.ts";
import { planS7Layout } from "../layout.ts";
import { S7MappingStore } from "../mapping.ts";

test("durable S7 ownership survives removal, cold reopen and changed member types", () => {
  const directory = mkdtempSync(join(tmpdir(), "miravo-s7-map-"));
  const path = join(directory, "mapping.sqlite");
  const { runtime, graph } = createCoreStack();
  runtime.registerModel(
    createPumpModel({
      members: { value: { kind: "variable", data_type: "Float", access: "readwrite", default: 3 } },
    }),
  );
  runtime.spawn("pump", 2);
  let store = new S7MappingStore(path);
  try {
    const first = store.allocate(graph.snapshot());
    expect(first.map((b) => [b.assetId, b.dbNumber])).toEqual([
      ["pump-001", 1],
      ["pump-002", 2],
    ]);
    expect(first[1]?.members[0]?.byteOffset).toBe(0);
    runtime.remove("pump-001");
    store.allocate(graph.snapshot());
    store.close();
    store = new S7MappingStore(path);
    const remaining = store.allocate(graph.snapshot());
    expect(remaining[0]?.dbNumber).toBe(2);
    const snapshot = graph.snapshot();
    const node = snapshot.assets.get("pump-002");
    if (!node) throw new Error("Missing fixture asset");
    const def = node.memberDefs.get("value");
    if (!def) throw new Error("Missing fixture definition");
    const changed = {
      assets: new Map([
        [
          node.id,
          { ...node, memberDefs: new Map([["value", { ...def, dataType: "Double" as const }]]) },
        ],
      ]),
    };
    const updated = store.allocate(changed);
    expect(updated[0]?.dbNumber).toBe(2);
    expect(updated[0]?.members[0]?.byteOffset).toBe(4);
    expect(store.allocate(snapshot)[0]?.members[0]?.byteOffset).toBe(0);
    const added = { ...node, id: "pump-003" };
    expect(store.allocate({ assets: new Map([[added.id, added]]) })[0]?.dbNumber).toBe(3);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test.each(["truncated", "unfinished", "missing-table", "overlap"] as const)(
  "existing %s S7 ledger fails closed without reallocating addresses",
  (damage) => {
    const directory = mkdtempSync(join(tmpdir(), "miravo-s7-corrupt-"));
    const path = join(directory, "mapping.sqlite");
    const { runtime, graph } = createCoreStack();
    runtime.registerModel(createPumpModel());
    runtime.spawn("pump", 2);
    const initial = new S7MappingStore(path);
    initial.allocate(graph.snapshot());
    initial.close();
    try {
      if (damage === "truncated" || damage === "unfinished") {
        truncateSync(path, 0);
        if (damage === "unfinished") {
          const partial = new Database(path);
          partial.exec("CREATE TABLE assets (asset TEXT PRIMARY KEY);");
          partial.close();
        }
      } else {
        const db = new Database(path);
        if (damage === "missing-table") db.exec("DROP TABLE members;");
        else {
          const member = db
            .query<{ asset: string; name: string; type: string; offset: number }, []>(
              "SELECT asset,name,type,offset FROM members WHERE asset='pump-001' ORDER BY offset LIMIT 1 OFFSET 1",
            )
            .get();
          if (!member) throw new Error("Fixture needs two members");
          db.query("UPDATE members SET offset=1 WHERE asset=? AND name=? AND type=?").run(
            member.asset,
            member.name,
            member.type,
          );
        }
        db.close();
      }
      const damaged = readFileSync(path);
      runtime.remove("pump-001");
      expect(() => new S7MappingStore(path)).toThrow("Restore its backup");
      expect(readFileSync(path)).toEqual(damaged);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("offline S7 layout matches what an empty ledger allocates", () => {
  const directory = mkdtempSync(join(tmpdir(), "miravo-s7-plan-"));
  const { runtime, graph } = createCoreStack();
  runtime.registerModel(
    createPumpModel({
      members: {
        running: { kind: "variable", data_type: "Boolean", access: "read", default: true },
        speed: { kind: "variable", data_type: "Float", access: "readwrite", default: 1 },
        label: { kind: "variable", data_type: "String", access: "read", default: "a" },
        count: { kind: "variable", data_type: "UInt16", access: "read", default: 0 },
        energy: { kind: "variable", data_type: "Double", access: "read", default: 0 },
      },
    }),
  );
  runtime.spawn("pump", 3);
  const store = new S7MappingStore(join(directory, "mapping.sqlite"));
  try {
    const snapshot = graph.snapshot();
    const allocated = store
      .allocate(snapshot)
      .flatMap((block) =>
        block.members.map((m) => [block.assetId, m.memberName, block.dbNumber, m.byteOffset]),
      );
    const planned = planS7Layout(
      [...snapshot.assets.values()].reverse().map((node) => ({
        assetId: node.id,
        members: new Map([...node.memberDefs].map(([name, def]) => [name, def])),
      })),
    ).map((m) => [m.assetId, m.memberName, m.dbNumber, m.byteOffset]);
    expect(planned).toEqual(allocated);
    expect(planned.slice(0, 5)).toEqual([
      ["pump-001", "count", 1, 0],
      ["pump-001", "energy", 1, 2],
      ["pump-001", "label", 1, 10],
      ["pump-001", "running", 1, 266],
      ["pump-001", "speed", 1, 268],
    ]);
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("offline S7 layout stops at DB65535, as the ledger does", () => {
  const assets = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      assetId: `a-${String(i).padStart(5, "0")}`,
      members: new Map([["run", { dataType: "Boolean" as const }]]),
    }));

  expect(planS7Layout(assets(65535)).at(-1)?.dbNumber).toBe(65535);
  expect(() => planS7Layout(assets(65536))).toThrow("S7 has DB1 to DB65535");
});
