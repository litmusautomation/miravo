import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ContentCatalog, createEngine } from "@miravo/core";
import { buildRegisterMap } from "@miravo/modbus";
import { planS7Layout } from "@miravo/s7";
import {
  buildRuntimeTemplateBundleMap,
  createRuntimeTemplateLoader,
} from "../../commands/start/template-loader.ts";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";

const TEMPLATE = "proveit-kestrel-pharma";
const TEMPLATE_FILE = resolve(
  import.meta.dir,
  "../../../../content/templates",
  TEMPLATE,
  `${TEMPLATE}.miravo.yaml`,
);
const root = await mkdtemp(join(tmpdir(), "le-flow-parity-"));
afterAll(() => rm(root, { recursive: true, force: true }));

function tagProperty(
  tags: readonly { tagName: string; properties: readonly { Key: string; Value: string }[] }[],
  member: string,
  key: string,
): string | undefined {
  return tags.find((t) => t.tagName === member)?.properties.find((p) => p.Key === key)?.Value;
}

/** Offline export must address every plant-flow station exactly where the running server serves it. */
describe("LE static plan of a plant-flow template", () => {
  test("Modbus registers and S7 offsets equal the live server's, with the lot members exported", async () => {
    const catalog = new ContentCatalog({ cwd: root, miravoHome: join(root, "home") });
    const plan = (protocol: "modbus" | "s7") =>
      buildDesiredStateFromTemplate({
        templatePath: TEMPLATE_FILE,
        catalog,
        sourceHostname: "source.example.local",
        protocol,
      });
    const modbusPlan = (await plan("modbus")).desired.devices;
    const s7Plan = (await plan("s7")).desired.devices;
    const engine = createEngine({
      factoryName: "le-flow-parity",
      seed: 7,
      persistence: { enabled: false },
    });
    engine.setTemplateLoader(
      createRuntimeTemplateLoader(await buildRuntimeTemplateBundleMap(catalog)),
    );
    expect((await engine.execute({ type: "loadTemplate", templatePath: TEMPLATE })).success).toBe(
      true,
    );
    const graph = engine.graph.snapshot();

    const modbus = buildRegisterMap(graph).entries;
    expect(modbus.length).toBeGreaterThan(200);
    const flowDevice = modbusPlan.find((d) => d.assetId.endsWith("curing-room-b-01"));
    expect(flowDevice?.tags.map((t) => t.tagName)).toEqual(
      expect.arrayContaining(["lot_seq", "good_count", "oldest_lot_age_h", "next_release_h"]),
    );
    for (const entry of modbus) {
      const device = modbusPlan.find((d) => d.assetId === entry.assetId);
      expect(tagProperty(device?.tags ?? [], entry.memberName, "address")).toBe(
        String(entry.registerAddress),
      );
    }

    const s7Nodes = [...graph.assets].filter(([id]) => s7Plan.some((d) => d.assetId === id));
    expect(s7Nodes.length).toBeGreaterThanOrEqual(5);
    const s7Layout = planS7Layout(
      s7Nodes.map(([assetId, node]) => ({ assetId, members: node.memberDefs })),
    );
    for (const member of s7Layout) {
      const device = s7Plan.find((d) => d.assetId === member.assetId);
      const tag = device?.tags.find((t) => t.tagName === member.memberName);
      if (!tag || member.dataType === "Boolean") continue;
      expect(tagProperty(device?.tags ?? [], member.memberName, "address")).toBe(
        String(member.byteOffset),
      );
    }
    await engine.stop();
  });
});
