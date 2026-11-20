import { expect, test } from "bun:test";
import { AssetModelSchema, type MemberChanged, MiravoTemplateSchema } from "@miravo/shared";
import { createEngine } from "../engine.ts";
import { fixture } from "./line-fixture.ts";

function template(id: string, line = "new-line") {
  return MiravoTemplateSchema.parse({
    kind: "MiravoTemplate",
    version: "1",
    name: "dynamic",
    areas: [
      {
        name: "area",
        lines: [
          {
            name: line,
            assets: [{ model: "machine", id }],
            flow: {
              source: "unlimited",
              stations: [{ asset: id, ideal_cycle_s: 10, cycle_cv: 0 }],
            },
          },
        ],
      },
    ],
  });
}
function value(e: ReturnType<typeof createEngine>, id: string, member: string) {
  return e.runtime.getAsset(id)?.members.get(member)?.value;
}
function ticks(e: ReturnType<typeof createEngine>, count: number) {
  for (let i = 0; i < count; i++) e.scheduler.tick();
}

test("a dynamically initialized station publishes its complete initial snapshot on the next tick", () => {
  const e = fixture();
  ticks(e, 2);
  const deltas: MemberChanged[][] = [];
  e.bus.on("tick:complete", (event) => deltas.push([...event.delta.memberChanged]));
  e.runtime.lines.configure(template("dynamic"));
  e.runtime.spawn("machine", 1, { assetName: "dynamic" });
  const runId = value(e, "dynamic", "run_id");
  ticks(e, 1);
  const initial = deltas[0]?.filter((m) => m.assetId === "dynamic");
  for (const [memberName, expected] of [
    ["run_id", runId],
    ["ideal_cycle_time", 10],
    ["good_count", 0],
    ["scrap_count", 0],
    ["actual_cycle_time", 0],
    ["scheduled_time_s", 1],
    ["time_running_s", 1],
    ...["idle", "starved", "blocked", "down_planned", "down_unplanned", "off_shift"].map(
      (state) => [`time_${state}_s`, 0],
    ),
  ])
    expect(initial).toContainEqual(expect.objectContaining({ memberName, value: expected }));
  ticks(e, 10);
  expect(value(e, "dynamic", "good_count")).toBe(1);
  expect(
    deltas
      .slice(1)
      .flat()
      .filter((m) => m.assetId === "dynamic" && m.memberName === "run_id"),
  ).toHaveLength(0);
});

test("individual station removal is rejected and the whole line keeps accounting", async () => {
  const e = fixture();
  ticks(e, 12);
  const result = await e.execute({ type: "removeAsset", assetId: "b" });
  expect(result.success).toBe(false);
  expect(result.message).toBe("Asset 'b' is a station on line 'area/line'.");
  expect(result.error).toBe("Unload its template to remove the line.");
  ticks(e, 10);
  expect(e.runtime.hasAsset("b")).toBe(true);
  expect(value(e, "a", "scheduled_time_s")).toBe(22);
  expect(value(e, "c", "good_count")).toBe(2);
});

test("Start while off shift restores the actual command and publishes a corrective delta", () => {
  const e = fixture(1, false, {
    start: "mon 00:00",
    timezone_offset_h: 0,
    pattern: [{ days: ["mon"], start: "01:00", end: "02:00", breaks: [] }],
    changeovers: [],
  });
  ticks(e, 2);
  expect(value(e, "a", "run_command")).toBe(false);
  const changes: MemberChanged[] = [];
  e.bus.on("tick:complete", (event) => changes.push(...event.delta.memberChanged));
  e.runtime.setMemberValue("a", "run_command", true);
  expect(value(e, "a", "run_command")).toBe(true);
  ticks(e, 1);
  expect(value(e, "a", "run_command")).toBe(false);
  expect(changes).toContainEqual(
    expect.objectContaining({ assetId: "a", memberName: "run_command", value: false }),
  );
  ticks(e, 9);
  expect(value(e, "a", "run_command")).toBe(false);
  expect(value(e, "a", "good_count")).toBe(0);
  expect(value(e, "a", "time_off_shift_s")).toBe(12);
});

test("ordinary state_label members never activate station command gating", () => {
  const e = createEngine({ factoryName: "ordinary", seed: 1, persistence: { enabled: false } });
  e.runtime.registerModel(
    AssetModelSchema.parse({
      schema_version: "2",
      model: { name: "ordinary" },
      members: {
        state_label: { kind: "variable", data_type: "String", access: "read", default: "ready" },
        run_command: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
      },
    }),
  );
  e.runtime.spawn("ordinary", 1, { assetName: "ordinary" });
  ticks(e, 10);
  expect(value(e, "ordinary", "state_label")).toBe("ready");
  expect(value(e, "ordinary", "run_command")).toBe(true);
  e.runtime.setMemberValue("ordinary", "run_command", false);
  ticks(e, 2);
  expect(value(e, "ordinary", "run_command")).toBe(false);
  e.runtime.setMemberValue("ordinary", "run_command", true);
  ticks(e, 2);
  expect(value(e, "ordinary", "run_command")).toBe(true);
});

test("recreated lines get fresh run ids without changing unaffected lines; reset refreshes all", async () => {
  const e = fixture();
  const config = template("dynamic");
  e.runtime.lines.configure(config);
  e.runtime.spawn("machine", 1, { assetName: "dynamic" });
  ticks(e, 12);
  const original = value(e, "a", "run_id");
  const old = value(e, "dynamic", "run_id");
  expect(old).not.toBe(original);
  expect(value(e, "dynamic", "good_count")).toBe(1);
  e.runtime.lines.remove("dynamic");
  e.runtime.remove("dynamic");
  e.runtime.lines.configure(config);
  e.runtime.spawn("machine", 1, { assetName: "dynamic" });
  const fresh = value(e, "dynamic", "run_id");
  expect(fresh).not.toBe(old);
  expect(value(e, "dynamic", "good_count")).toBe(0);
  ticks(e, 10);
  expect(value(e, "dynamic", "good_count")).toBe(1);
  expect(value(e, "a", "run_id")).toBe(original);
  const result = await e.execute({ type: "resetFactory" });
  expect(result.success).toBe(true);
  expect(e.runtime.lines.stationIds()).toEqual([]);
  e.runtime.lines.configure(config);
  e.runtime.lines.configure(
    MiravoTemplateSchema.parse({
      kind: "MiravoTemplate",
      version: "1",
      name: "original",
      areas: [
        {
          name: "area",
          lines: [
            {
              name: "line",
              assets: ["a", "b", "c"].map((id) => ({ model: "machine", id })),
              flow: {
                source: "unlimited",
                stations: ["a", "b", "c"].map((asset) => ({
                  asset,
                  ideal_cycle_s: 10,
                  buffer_after: { capacity: 2, initial: 1 },
                })),
              },
            },
          ],
        },
      ],
    }),
  );
  for (const id of ["a", "b", "c", "dynamic"]) e.runtime.spawn("machine", 1, { assetName: id });
  expect(value(e, "dynamic", "run_id")).not.toBe(fresh);
  expect(value(e, "a", "run_id")).not.toBe(original);
  expect(value(e, "a", "run_id")).toBe(value(e, "b", "run_id"));
  ticks(e, 10);
  expect(value(e, "dynamic", "good_count")).toBe(1);
});
