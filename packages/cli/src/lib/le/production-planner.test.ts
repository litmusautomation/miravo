import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { ContentCatalog } from "@miravo/core";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";

const templatePath = resolve(
  import.meta.dir,
  "../../../../content/templates/smart-factory/smart-factory.miravo.yaml",
);
test("flagship LE planning preserves explicit ids and appends station tags only", async () => {
  const catalog = new ContentCatalog({
    cwd: process.cwd(),
    miravoHome: resolve(import.meta.dir, ".tmp-line-planner-home"),
  });
  const plan = await buildDesiredStateFromTemplate({
    templatePath,
    templateId: "smart-factory",
    catalog,
    sourceHostname: "localhost",
    protocol: "modbus",
  });
  expect(plan.desired.devices.length).toBe(10);
  for (const id of [
    "smart-factory-cnc-001",
    "smart-factory-wash-001",
    "smart-factory-press-001",
    "smart-factory-test-001",
  ]) {
    const device = plan.desired.devices.find((d) => d.assetId === id);
    expect(device?.tags.some((t) => t.tagName === "good_count")).toBe(true);
    expect(device?.tags.some((t) => t.tagName === "state")).toBe(true);
    expect(device?.tags.some((t) => t.tagName === "run_id")).toBe(false);
    expect(
      device?.tags.some((t) =>
        ["part_count", "cycle_count", "cycle_time", "availability_state"].includes(t.tagName),
      ),
    ).toBe(false);
  }
  const utility = plan.desired.devices.find((d) => d.modelName === "industrial-chiller");
  expect(utility?.tags.some((t) => t.tagName === "good_count")).toBe(false);
  expect(utility?.tags.some((t) => t.tagName === "availability_state")).toBe(false); // String skipped by Modbus.
});
