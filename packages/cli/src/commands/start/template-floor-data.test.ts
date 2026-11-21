import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEngine } from "@miravo/core";
import { createRuntimeTemplateLoader } from "./template-loader.ts";

let root: string;

const SOURCE_MODEL = `schema_version: "2"
model:
  name: heat-source
display:
  headline: [outlet_temp]
members:
  outlet_temp:
    kind: variable
    data_type: Double
    access: read
    unit: degC
    eu_range: [20, 90]
    default: 70
`;

const SINK_MODEL = `schema_version: "2"
model:
  name: heat-sink
inputs:
  supply_c:
    default: 0
    flow: in
    medium: water
  return_c:
    default: 0
    flow: out
    medium: water
members:
  level:
    kind: variable
    data_type: Double
    access: read
    default: 1
`;

const PLAIN_MODEL = `schema_version: "2"
model:
  name: plain
members:
  level:
    kind: variable
    data_type: Double
    access: read
    default: 1
`;

function template(extra = ""): string {
  return `kind: MiravoTemplate
version: "1"
name: Floor Data
areas:
  - name: plant
    lines:
      - name: heating
        assets:
          - { model: heat-source, id: boiler-001 }
          - model: heat-sink
            id: buffer-001
            display: { name: Buffer tank }
            inputs:
              supply_c: { asset: boiler-001, member: outlet_temp, medium: heat }
              return_c: { asset: boiler-001, member: outlet_temp }
          - { model: plain, id: plain-001 }
${extra}`;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "miravo-floor-data-"));
  await Bun.write(join(root, "heat-source.asset.yaml"), SOURCE_MODEL);
  await Bun.write(join(root, "heat-sink.asset.yaml"), SINK_MODEL);
  await Bun.write(join(root, "plain.asset.yaml"), PLAIN_MODEL);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function load(body: string) {
  const path = join(root, "floor-data.miravo.yaml");
  await Bun.write(path, body);
  const engine = createEngine({
    factoryName: "floor-data",
    seed: 1,
    persistence: { enabled: false },
  });
  engine.setTemplateLoader(createRuntimeTemplateLoader(new Map()));
  const result = await engine.execute({ type: "loadTemplate", templatePath: path });
  return { engine, result };
}

describe("a loaded template carries its floor data", () => {
  test("kinds, headline, range, port media and pipes resolve from the files", async () => {
    const { engine, result } = await load(
      template(`pipes:
  - { from: boiler-001, to: plain-001, medium: steam }
`),
    );
    expect(result.success).toBe(true);

    const details = new Map(engine.getAssetDetails().map((d) => [d.id, d]));
    expect(details.get("floor-data-boiler-001")?.display).toEqual({
      headline: ["outlet_temp"],
    });
    expect(details.get("floor-data-buffer-001")?.name).toBe("Buffer tank");
    expect(details.get("floor-data-boiler-001")?.name).toBe("floor-data-boiler-001");
    expect(details.get("floor-data-plain-001")?.display).toEqual({ headline: [] });
    expect(details.get("floor-data-boiler-001")?.members[0]?.range).toEqual([20, 90]);
    expect(details.get("floor-data-buffer-001")?.inputs).toEqual([
      {
        port: "supply_c",
        asset: "floor-data-boiler-001",
        member: "outlet_temp",
        flow: "in",
        medium: "heat",
      },
      {
        port: "return_c",
        asset: "floor-data-boiler-001",
        member: "outlet_temp",
        flow: "out",
        medium: "water",
      },
    ]);

    const loaded = engine.getLoadedTemplates().find((t) => t.templateId === "floor-data");
    expect(loaded?.pipes).toEqual([
      { from: "floor-data-boiler-001", to: "floor-data-plain-001", medium: "steam" },
    ]);
  });

  test("connections list bound ports in flow direction, then declared pipes, each once", async () => {
    const { engine } = await load(
      template(`pipes:
  - { from: boiler-001, to: plain-001, medium: steam }
  - { from: boiler-001, to: buffer-001, medium: heat }
`),
    );
    const loaded = () => engine.getLoadedTemplates().find((t) => t.templateId === "floor-data");
    expect(loaded()?.connections).toEqual([
      { from: "floor-data-boiler-001", to: "floor-data-buffer-001", medium: "heat", kind: "bound" },
      {
        from: "floor-data-buffer-001",
        to: "floor-data-boiler-001",
        medium: "water",
        kind: "bound",
      },
      {
        from: "floor-data-boiler-001",
        to: "floor-data-plain-001",
        medium: "steam",
        kind: "declared",
      },
    ]);

    await engine.execute({ type: "removeAsset", assetId: "plain-001" });
    expect(loaded()?.connections.map((c) => c.to)).toEqual([
      "floor-data-buffer-001",
      "floor-data-boiler-001",
    ]);
  });

  test("a template with no pipes lists none", async () => {
    const { engine } = await load(template());
    expect(engine.getLoadedTemplates()[0]?.pipes).toEqual([]);
  });

  test("a physical port with no medium anywhere fails the load", async () => {
    await Bun.write(
      join(root, "heat-sink.asset.yaml"),
      SINK_MODEL.replace("    flow: in\n    medium: water\n", "    flow: in\n"),
    );
    const body = template().replace(
      "supply_c: { asset: boiler-001, member: outlet_temp, medium: heat }",
      "supply_c: { asset: boiler-001, member: outlet_temp }",
    );
    const { result } = await load(body);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toContain(
      'physical input \\"supply_c\\" (flow: in) has no medium',
    );
  });

  test("a display name on an assignment without an id fails the load", async () => {
    const body = template().replace(
      "- { model: plain, id: plain-001 }",
      "- { model: plain, id: plain-001 }\n          - { model: plain, display: { name: Spare } }",
    );
    const { result } = await load(body);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).toContain("display.name 'Spare' names one asset");
  });
});
