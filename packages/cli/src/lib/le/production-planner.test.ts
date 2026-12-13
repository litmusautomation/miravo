import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { ContentCatalog } from "@miravo/core";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";

const templatePath = resolve(
  import.meta.dir,
  "../../../../content/templates/smart-factory/smart-factory.miravo.yaml",
);
const stations = ["cnc-001", "robot-001", "wash-001", "press-001", "test-001", "robot-002"];
const utilities = ["chiller-001", "compressor-001", "pump-001", "amr-001", "air-001"];
const numericTags = [
  "good_count",
  "scrap_count",
  "state",
  "ideal_cycle_time",
  "actual_cycle_time",
  "scheduled_time_s",
  "cycle_progress",
  "product_id",
  "lot_seq",
  "lot_count",
  "last_lot_count",
  "serial_seq",
  "last_serial_seq",
  "last_serial_product_id",
  "last_serial_lot_seq",
];
const stringTags = [
  "run_id",
  "product_code",
  "lot_id",
  "last_lot_id",
  "serial_id",
  "last_serial_id",
  "last_serial_product_code",
  "last_serial_lot_id",
  "last_serial_history",
];

for (const protocol of ["modbus", "opcua"] as const) {
  test(`Smart Factory ${protocol} exports production and serial tags only on stations`, async () => {
    const catalog = new ContentCatalog({
      cwd: process.cwd(),
      miravoHome: resolve(import.meta.dir, ".tmp-line-planner-home"),
    });
    const plan = await buildDesiredStateFromTemplate({
      templatePath,
      templateId: "smart-factory",
      catalog,
      sourceHostname: "localhost",
      protocol,
    });
    expect(plan.desired.devices).toHaveLength(stations.length + utilities.length);
    for (const id of [...stations, ...utilities]) {
      const assetId = `smart-factory-${id}`;
      const device = plan.desired.devices.find((d) => d.assetId === assetId);
      if (!device) throw new Error(`Missing ${assetId}`);
      const tags = new Set(device.tags.map((tag) => tag.tagName));
      const station = stations.includes(id);
      for (const tag of numericTags) expect(tags.has(tag), `${id}.${tag}`).toBe(station);
      for (const tag of stringTags)
        expect(tags.has(tag), `${id}.${tag}`).toBe(station && protocol === "opcua");
      if (protocol === "modbus") expect(tags.has("availability_state")).toBe(false);
      if (station) {
        expect(tags.has("part_count")).toBe(false);
        expect(tags.has("cycle_count")).toBe(false);
        expect(tags.has("cycle_time")).toBe(device.modelName === "industrial-robot");
      }
      if (id === "test-001") {
        expect(device.modelName).toBe("inspection-marker");
        expect(tags.has("marked_serial_seq")).toBe(true);
      }
    }
  });
}
