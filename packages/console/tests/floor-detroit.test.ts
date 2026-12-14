import { expect, test } from "bun:test";
import { MiravoTemplateSchema } from "@miravo/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resolveDetroit } from "../src/floor/layouts/acme-detroit/assets";
import { detroitStatus, serviceSpeed } from "../src/floor/layouts/acme-detroit/composition";
import { armPose, createOutput, cycle } from "../src/floor/layouts/acme-detroit/motion";
import { pack, transfer } from "../src/floor/layouts/acme-detroit/scene";
import { detroitKpis } from "../src/floor/layouts/acme-detroit/status";
import { floorHref, hasFloor, loadFloor } from "../src/floor/layouts/registry";
import { FloorKitProvider } from "../src/floor/machines/markup";
import { createBelt, EYE_AT, PUSH_X, TEST_STOP } from "../src/floor/runtime/belts";
import { buildToteSlots, createPackingState, slotTip } from "../src/floor/runtime/packing";
import { useFloorFeed } from "../src/floor/use-floor-feed";
import { summarizeTemplateLive } from "../src/lib/template-live";
import { useEngineStore } from "../src/stores/engine-store";
import { BELTS, FakeFeed } from "./floor-fakes";

const file = Bun.file(
  `${import.meta.dir}/../../../examples/miravo-litmus-edge-dfd/miravo/acme-detroit/acme-detroit.miravo.yaml`,
);
const plant = MiravoTemplateSchema.parse(Bun.YAML.parse(await file.text()));
const assets = plant.areas.flatMap((a) =>
  a.lines.flatMap((l) => l.assets.map(({ id, model }) => ({ id: id ?? "", model }))),
);
const template = { assetIds: assets.map((a) => a.id) };
const flow = plant.flows?.[0];
if (!flow) throw new Error("The Detroit example needs a production flow.");
const stations = flow.stages.flatMap((s) =>
  s.stations.map((id) => ({ id, state: "running", good: 0, scrap: 0 })),
);
const line = {
  line: flow.name,
  stations,
  buffers: stations.slice(0, -1).map(({ id }, i) => ({
    after: id,
    level: 0,
    capacity: flow.stages[i + 1]?.buffer?.capacity ?? 0,
  })),
};
const input = { template, assets, line };
const result = resolveDetroit(input);
if (result.status !== "ready") throw new Error("Detroit floor does not match the example.");
const { ids } = result;

const scoped = (id: string) => `acme-detroit-${id}`;
const production = {
  template: { assetIds: template.assetIds.map(scoped) },
  assets: assets.map((a) => ({ ...a, id: scoped(a.id) })),
  line: {
    ...line,
    stations: stations.map((s) => ({ ...s, id: scoped(s.id) })),
    buffers: line.buffers.map((b) => ({ ...b, after: scoped(b.after) })),
  },
};

const legacy = {
  ...input,
  assets: assets.map((a) => (a.id === ids.generator ? { ...a, model: "diesel-generator" } : a)),
};

test.each([input, production, legacy])(
  "Detroit opens from Factory with selectable machines and alarms (%#)",
  async (input) => {
    const { template, assets, line } = input;
    expect(hasFloor("acme-detroit", template.assetIds, { assets, lines: [line] })).toBe(true);
    expect(floorHref("acme-detroit")).toBe("/floor/acme-detroit");
    const entry = await loadFloor("acme-detroit");
    const resolution = entry.resolve(input);
    if (resolution.status !== "ready") throw new Error("Expected a matching floor.");
    const things = entry.things(resolution.ids);
    expect(things.filter((t) => t.kind === "station").map((t) => t.key)).toEqual(
      line.stations.map((s) => s.id),
    );
    expect(things.filter((t) => t.kind === "utility")).toHaveLength(5);
    const svg = renderToStaticMarkup(
      createElement(
        FloorKitProvider,
        { value: entry.layout.kit },
        createElement(entry.layout.Scene, { ids: resolution.ids }),
      ),
    );
    for (const id of template.assetIds) {
      expect(things.find((t) => t.key === id)?.assetId).toBe(id);
      expect(svg.includes(`data-asset="${id}"`)).toBe(true);
      expect(svg.includes(`data-alarm="${id}"`)).toBe(true);
    }
  },
);

test("Detroit routes the scoped robot cycle and shop air to the packing arm only", () => {
  const result = resolveDetroit(production);
  if (result.status !== "ready") throw new Error("Expected a matching production floor.");
  const feed = new FakeFeed();
  feed.stations.set("acme-detroit-robot-pack", { state: "running", good: 1, scrap: 0 });
  feed.members.set("acme-detroit-robot-pack/cycle_progress", 0.5);
  feed.members.set("acme-detroit-robot-pack/air_demand_cfm", 12);
  feed.members.set("acme-detroit-compressor-001/header_pressure", 8);
  expect(cycle(feed, result.ids.pack)(1, true)).toBe(0.5);
  expect(serviceSpeed(feed, result.ids, "air-pack")).toBeGreaterThan(0);
  expect(serviceSpeed(feed, result.ids, "air-transfer")).toBe(0);
});

test("Detroit rejects mixed namespaces, swapped scoped CNCs and unscoped buffer links", () => {
  const mixed = production.assets.map((a) =>
    a.id === scoped(ids.pump) ? { ...a, id: ids.pump } : a,
  );
  expect(
    hasFloor(
      "acme-detroit",
      mixed.map((a) => a.id),
      { assets: mixed, lines: [production.line] },
    ),
  ).toBe(false);
  const { stations } = production.line;
  const swapped = [...stations.slice(0, 2).reverse(), ...stations.slice(2)];
  const buffers = production.line.buffers.map((b, i) => ({ ...b, after: swapped[i]?.id ?? "" }));
  for (const change of [{ stations: swapped, buffers }, { buffers: line.buffers }]) {
    expect(resolveDetroit({ ...production, line: { ...production.line, ...change } }).status).toBe(
      "mismatch",
    );
  }
});

test("the first buffered good part projects clear of the inspection reject bin", async () => {
  const { layout } = await loadFloor("acme-detroit");
  const svg = renderToStaticMarkup(
    createElement(FloorKitProvider, { value: layout.kit }, createElement(layout.Scene, { ids })),
  );
  const xCoordinates = (selector: string) => {
    const xs: number[] = [];
    new HTMLRewriter()
      .on(selector, {
        element(el) {
          const path = el.getAttribute("d") ?? "";
          for (const [, x] of path.matchAll(/[ML](-?[\d.]+)/g)) xs.push(Number(x));
        },
      })
      .transform(svg);
    expect(xs.length).toBeGreaterThan(0);
    return xs;
  };
  const bin = xCoordinates("#bin-open path");
  const first = xCoordinates('[data-slot="b4:0"] .iso-fill');
  expect(Math.min(...first)).toBeGreaterThan(Math.max(...bin));
});

test("Detroit navigation keeps asset links until the owned live line matches", () => {
  const eligible = (...lines: (typeof line)[]) =>
    hasFloor("acme-detroit", template.assetIds, { assets, lines });
  const unrelated = { ...line, stations: stations.map((s) => ({ ...s, id: `other-${s.id}` })) };
  expect(eligible()).toBe(false);
  expect(eligible(unrelated)).toBe(false);
  expect(eligible(unrelated, line)).toBe(true);
  expect(
    eligible({ ...line, stations: [...stations.slice(0, 2).reverse(), ...stations.slice(2)] }),
  ).toBe(false);
  expect(eligible({ ...line, buffers: line.buffers.slice(1) })).toBe(false);
  for (const tray of line.buffers) {
    const buffers = line.buffers.map((b) => (b === tray ? { ...b, capacity: b.capacity + 1 } : b));
    expect(eligible({ ...line, buffers })).toBe(false);
  }
  expect(eligible({ ...line, line: "other" })).toBe(false);
});

function FloorResolution() {
  const { line: current } = useFloorFeed(template);
  return resolveDetroit({ ...input, line: current }).status;
}

test("a cold floor resolves the live Detroit line before the first state poll", () => {
  const client = new QueryClient();
  const lines = useEngineStore.getInitialState().lines;
  lines.push(line);
  try {
    expect(
      renderToStaticMarkup(
        createElement(QueryClientProvider, { client }, createElement(FloorResolution)),
      ),
    ).toBe("ready");
  } finally {
    lines.pop();
    client.clear();
  }
});

test("a user namesake cannot redirect unrelated assets, swap CNCs or misbind the pump", () => {
  const other = { assetIds: ["other-pump"] };
  expect(hasFloor("acme-detroit", other.assetIds, { assets, lines: [line] })).toBe(false);
  expect(resolveDetroit({ ...input, template: other }).status).toBe("mismatch");
  expect(resolveDetroit({ ...input, line: undefined }).status).toBe("pending");
  const swapped = [...stations.slice(0, 2).reverse(), ...stations.slice(2)];
  expect(resolveDetroit({ ...input, line: { ...line, stations: swapped } }).status).toBe(
    "mismatch",
  );
  const wrong = assets.map((a) => (a.id === ids.pump ? { ...a, model: "industrial-robot" } : a));
  expect(hasFloor("acme-detroit", template.assetIds, { assets: wrong, lines: [line] })).toBe(false);
  expect(resolveDetroit({ ...input, assets: wrong }).status).toBe("mismatch");
});

test("Detroit Live keeps standby, quality warnings and missing readings distinct from stops", () => {
  const live = summarizeTemplateLive({
    templateId: "acme-detroit",
    assetIds: template.assetIds,
    assets: assets.map((asset) => ({
      ...asset,
      browsePath: [asset.id],
      activeFaults: asset.id === ids.rough ? ["wear"] : asset.id === ids.drive ? ["trip"] : [],
    })),
    schemas: new Map(),
    assetDetails: [
      {
        id: ids.rough,
        controls: {
          members: [],
          methods: [],
          faults: [{ name: "wear", productionEffect: { scrap: 0.05 }, effects: {} }],
        },
      },
    ],
    lines: [
      {
        ...line,
        stations: stations.map((station) => ({
          ...station,
          state:
            station.id === ids.finish
              ? "down_unplanned"
              : station.id === ids.pack
                ? "blocked"
                : "running",
          good: 3,
        })),
      },
    ],
    memberValues: new Map([
      [
        ids.generator,
        new Map([
          ["running", { value: false }],
          ["run_command", { value: false }],
          ["available", { value: true }],
        ]),
      ],
    ]),
  });
  expect(live.floor).toBe(true);
  const rows = new Map(
    live.areas.flatMap((area) => area.rows.map((r) => [r.id, [r.state, r.tone]] as const)),
  );
  expect(rows.get(ids.rough)).toEqual(["running · wear", "live"]);
  expect(rows.get(ids.finish)).toEqual(["down unplanned", "idle"]);
  expect(rows.get(ids.pack)).toEqual(["blocked", "idle"]);
  expect(rows.get(ids.pump)).toEqual(["unknown", "off"]);
  expect(rows.get(ids.generator)).toEqual(["standby", "off"]);
  expect(rows.get(ids.drive)).toEqual(["fault", "fault"]);
  expect(live.kpis).toEqual([
    { label: "Running", value: "4" },
    { label: "Waiting", value: "1" },
    { label: "Stopped", value: "1" },
    { label: "Standby", value: "1" },
    { label: "Faulted", value: "1" },
    { label: "Unknown", value: "3" },
    { label: "Shipped", value: "3" },
  ]);
});

test("Detroit shows automatic starts, isolation and missing readings in the inspector and KPIs", () => {
  const feed = new FakeFeed();
  const status = () => detroitStatus(feed, ids, ids.generator);
  feed.members.set(`${ids.generator}/running`, 0);
  feed.members.set(`${ids.generator}/available`, 1);
  feed.members.set(`${ids.generator}/run_command`, 0);
  feed.members.set(`${ids.generator}/start_request`, 1);
  expect(status()).toEqual(["starting", "a"]);
  expect(detroitKpis([status()])).toContainEqual({ label: "Waiting", value: "1" });
  feed.members.set(`${ids.generator}/run_command`, 1);
  feed.members.set(`${ids.generator}/start_request`, 0);
  expect(status()).toEqual(["standby", ""]);
  feed.members.set(`${ids.generator}/available`, 0);
  expect(status()).toEqual(["stopped", ""]);
  feed.members.set(`${ids.generator}/available`, 1);
  feed.members.delete(`${ids.generator}/start_request`);
  feed.texts.set(`${ids.generator}/start_request`, "");
  expect(status()).toEqual(["unknown", ""]);
  feed.texts.clear();
  feed.members.delete(`${ids.generator}/available`);
  expect(status()).toEqual(["unknown", ""]);
});

test("the inspector distinguishes standby, live power, quality warnings and trips", () => {
  const feed = new FakeFeed();
  feed.members.set(`${ids.generator}/available`, 1);
  expect(detroitStatus(feed, ids, ids.generator)).toEqual(["unknown", ""]);
  feed.members.set(`${ids.generator}/running`, 0);
  feed.members.set(`${ids.generator}/run_command`, 0);
  expect(detroitStatus(feed, ids, ids.generator)).toEqual(["standby", ""]);
  feed.members.set(`${ids.generator}/run_command`, 1);
  expect(detroitStatus(feed, ids, ids.generator)).toEqual(["starting", "a"]);
  feed.members.set(`${ids.generator}/running`, 1);
  expect(detroitStatus(feed, ids, ids.generator)).toEqual(["running", "g"]);
  feed.stations.set(ids.finish, { state: "running", good: 1, scrap: 0 });
  feed.faultList.set(ids.finish, ["tool_wear"]);
  feed.qualityList.set(ids.finish, ["tool_wear"]);
  expect(detroitStatus(feed, ids, ids.finish)).toEqual(["running", "g", ["tool_wear"]]);
  feed.faultList.set(ids.finish, ["drive_failure"]);
  feed.qualityList.clear();
  expect(detroitStatus(feed, ids, ids.finish)).toEqual(["fault", "r"]);
});

test("Detroit Plant separates waiting, down, and standby machines from running equipment", () => {
  const feed = new FakeFeed();
  for (const [i, station] of stations.entries()) {
    feed.stations.set(station.id, {
      ...station,
      state: ["running", "down_unplanned"][i] ?? "starved",
    });
  }
  for (const id of [ids.compressor, ids.chiller, ids.pump])
    feed.texts.set(`${id}/availability_state`, "stopped");
  feed.faultList.set(ids.drive, ["input_phase_loss"]);
  feed.members.set(`${ids.generator}/running`, 0);
  feed.members.set(`${ids.generator}/run_command`, 0);
  feed.members.set(`${ids.generator}/available`, 1);
  const counts = () => detroitKpis(template.assetIds.map((id) => detroitStatus(feed, ids, id)));
  expect(counts()).toEqual([
    { label: "Running", value: "1" },
    { label: "Waiting", value: "4" },
    { label: "Stopped", value: "4" },
    { label: "Standby", value: "1" },
    { label: "Faulted", value: "1" },
  ]);
  feed.texts.delete(`${ids.pump}/availability_state`);
  feed.members.set(`${ids.pump}/run_command`, 1);
  expect(detroitStatus(feed, ids, ids.pump)).toEqual(["unknown", ""]);
  expect(counts()).toContainEqual({ label: "Unknown", value: "1" });
});

function outputCell() {
  const geom = BELTS.find((b) => b.id === "test");
  if (!geom) throw new Error("Missing inspection belt.");
  const belt = createBelt(geom, { test: ids.inspect });
  const feed = new FakeFeed();
  const tote = createPackingState(36);
  const output = createOutput(feed, ids, tote);
  return {
    belt,
    feed,
    tote,
    draw: (dt: number, progress = -1) => output(belt, dt, false, progress),
  };
}

test("a recheck holds the serial at the gauge until a confirmed reject reaches the bin", () => {
  const { belt, feed, tote, draw } = outputCell();
  feed.set(ids.inspect, { scrap: 2 });
  feed.texts.set(`${ids.inspect}/serial_id`, "A");
  feed.members.set(`${ids.inspect}/cycle_progress`, 0.95);
  expect(draw(0.1)).toBe(2);
  expect(belt.items[0]?.x).toBe(EYE_AT);
  feed.members.set(`${ids.inspect}/cycle_progress`, 0.03);
  draw(0.1);
  expect(belt.items[0]?.x).toBe(EYE_AT);
  feed.texts.set(`${ids.inspect}/serial_id`, "B");
  feed.set(ids.inspect, { scrap: 3 });
  expect(draw(0.6)).toBe(2);
  expect(belt.items[0]?.x).toBe(PUSH_X);
  expect(belt.items[0]?.push).toBeGreaterThan(0);
  expect(belt.items[1]?.x).toBeLessThan(EYE_AT);
  expect(tote.pusher.ext).toBeGreaterThan(0);
  draw(0);
  expect(belt.items[0]?.x).toBe(PUSH_X);
  expect(draw(0.6)).toBe(3);
  expect(tote.pusher.ext).toBe(0);
  expect(belt.items).toHaveLength(1);
  feed.set(ids.inspect, { state: "starved", good: 1 });
  draw(0.9);
  expect(belt.items[0]?.x).toBeGreaterThan(PUSH_X);
  expect(belt.items[0]?.x).toBeLessThan(TEST_STOP);
  expect(belt.items[0]?.push).toBe(0);
});

test.each(["direct", "buffered", "empty without serials"])(
  "10× pickup does not duplicate the held part: %s",
  (route) => {
    const buffered = route === "buffered";
    const { belt, feed, draw } = outputCell();
    feed.speed = 10;
    feed.bufferList = [{ after: ids.inspect, level: buffered ? 1 : 0, capacity: 5 }];
    feed.set(ids.inspect, { state: "running" });
    if (route !== "empty without serials") feed.texts.set(`${ids.inspect}/serial_id`, "B");
    const packing = cycle(feed, ids.pack);
    const dt = 1 / 20;
    draw(dt);
    feed.set(ids.inspect, { state: "starved", good: 1 });
    feed.texts.set(`${ids.inspect}/serial_id`, "");
    if (route !== "empty without serials") {
      feed.texts.set(`${ids.inspect}/last_serial_id`, "B");
      feed.texts.set(`${ids.pack}/serial_id`, buffered ? "A" : "B");
    }
    feed.set(ids.pack, { state: "running" });
    let holding = false;
    for (let frame = 0; frame <= 12; frame++) {
      feed.members.set(`${ids.pack}/cycle_progress`, (frame * dt * feed.simSpeed()) / 12);
      const progress = packing(dt, false);
      holding = armPose(pack, progress, pack.pick).holding;
      draw(dt, progress);
      expect(belt.items).toHaveLength(Number(buffered) + Number(!holding));
      if (buffered) expect(belt.items[0]?.out).toBe(true);
    }
    expect(holding).toBe(true);
  },
);

test("the tote ignores unconfirmed releases and packing scrap, including skipped phases", () => {
  const { feed, tote, draw } = outputCell();
  feed.set(ids.pack, { good: 4 });
  feed.members.set(`${ids.pack}/cycle_progress`, 0.9);
  draw(0.1);
  expect(tote.count).toBe(4);
  feed.set(ids.pack, { state: "starved", scrap: 1 });
  draw(0.1);
  expect(tote.count).toBe(4);
  feed.set(ids.pack, { good: 5 });
  draw(0.1);
  expect(tote.count).toBe(5);
});

test("both arms follow their own station, freeze with the engine and stop when starved", () => {
  const feed = new FakeFeed();
  for (const [id, spec] of [
    [ids.transfer, transfer],
    [ids.pack, pack],
  ] as const) {
    const phase = cycle(feed, id);
    const place =
      spec === pack
        ? slotTip(
            buildToteSlots(() => 0),
            0,
          )
        : transfer.place;
    const pose = (dt: number) => armPose(spec, phase(dt, true), place);
    feed.stations.set(id, { state: "running", good: 0, scrap: 0 });
    feed.members.set(`${id}/cycle_progress`, 0.25);
    const pickup = pose(1);
    expect(pickup.holding).toBe(true);
    for (const [i, value] of spec.pick.entries()) expect(pickup.tip[i]).toBeCloseTo(value, 8);
    feed.members.set(`${id}/cycle_progress`, 0.75);
    expect(pose(0).holding).toBe(true);
    const release = pose(1);
    expect(release.holding).toBe(false);
    for (const [i, value] of place.entries()) expect(release.tip[i]).toBeCloseTo(value, 8);
    feed.stations.set(id, { state: "starved", good: 1, scrap: 0 });
    expect(pose(1)).toEqual({ tip: spec.home, holding: false });
  }
});

test("shop air demand and the coolant pump gate separate services", () => {
  const feed = new FakeFeed();
  feed.members.set(`${ids.pump}/flow_rate`, 10);
  feed.members.set(`${ids.press}/air_demand_cfm`, 12);
  feed.members.set(`${ids.compressor}/header_pressure`, 8);
  expect(serviceSpeed(feed, ids, "air-press")).toBeGreaterThan(0);
  expect(serviceSpeed(feed, ids, "air-east")).toBeGreaterThan(0);
  expect(serviceSpeed(feed, ids, "air-pack")).toBe(0);
  expect(serviceSpeed(feed, ids, "air-transfer")).toBe(0);
  expect(serviceSpeed(feed, ids, "supply")).toBe(0);
  feed.members.set(`${ids.pump}/running`, 1);
  feed.members.set(`${ids.compressor}/header_pressure`, 0);
  expect(serviceSpeed(feed, ids, "air-press")).toBe(0);
  expect(serviceSpeed(feed, ids, "finish-supply")).toBeGreaterThan(0);
});
