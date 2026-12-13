import { expect, test } from "bun:test";
import { MiravoTemplateSchema } from "@miravo/shared";
import { resolveBackupIds } from "../src/floor/layouts/backup-power/assets";
import { backupStatus, startAir } from "../src/floor/layouts/backup-power/readings";
import { FakeFeed } from "./floor-fakes";

const file = Bun.file(
  `${import.meta.dir}/../../content/templates/backup-power/backup-power.miravo.yaml`,
);
const plant = MiravoTemplateSchema.parse(Bun.YAML.parse(await file.text()));
const assets = plant.areas.flatMap((area) =>
  area.lines.flatMap((line) =>
    line.assets.map(({ id, model }) => ({
      id: `site-${id}`,
      model,
      browsePath: ["enterprise", "site", area.name, line.name, `site-${id}`],
    })),
  ),
);
const result = resolveBackupIds({
  assets,
  template: { assetIds: assets.map((a) => a.id) },
  line: undefined,
});
if (result.status !== "ready") throw new Error("Backup floor does not match the built-in template");
const { ids } = result;

test("receiver recharge does not crank engines and stored air reaches only the requested starter", () => {
  const feed = new FakeFeed();
  feed.params.set("site-air-receiver-001/rated_flow_cfm", 1000);
  feed.params.set("site-compressor-001/rated_cfm", 60);
  feed.members.set("site-air-receiver-001/supply_flow", 60);
  const air = startAir(feed, ids);
  expect(air("air:charge")).toBe(1);
  expect(air("air:main")).toBe(0);
  feed.members.set("site-air-receiver-001/supply_flow", 0);
  feed.members.set("site-generator-003/air_demand_cfm", 450);
  expect(air("air:charge")).toBe(0);
  expect(air("air:main")).toBe(0.45);
  expect(air("air:bc")).toBe(0.45);
  expect(air("air:c")).toBe(0.45);
  expect(air("air:b")).toBe(0);
  feed.members.set("site-generator-003/air_demand_cfm", 0);
  feed.members.set("site-generator-001/air_demand_cfm", 450);
  expect(air("air:bc")).toBe(0);
  expect(air("air:a")).toBe(0.45);
});

test("switchgear shows the open transition and automatic duty sets stay running during cooldown", () => {
  const feed = new FakeFeed();
  const status = backupStatus(feed, ids);
  feed.members.set("site-switchgear-001/grid_closed", 1);
  expect(status(ids.switchgear)).toEqual(["grid", "g"]);
  feed.members.set("site-switchgear-001/grid_closed", 0);
  expect(status(ids.switchgear)).toEqual(["open", "r"]);
  feed.members.set("site-generator-001/run_command", 0);
  feed.members.set("site-generator-001/running", 1);
  feed.members.set("site-switchgear-001/island_closed", 1);
  expect(status(ids.switchgear)).toEqual(["island", "a"]);
  feed.members.set("site-switchgear-001/island_closed", 0);
  feed.members.set("site-switchgear-001/grid_closed", 1);
  expect(status(ids.genA)).toEqual(["running", "g"]);
  feed.members.set("site-generator-001/running", 0);
  expect(status(ids.genA)).toEqual(["stopped", ""]);
});
