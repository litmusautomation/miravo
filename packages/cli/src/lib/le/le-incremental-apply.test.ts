import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContentCatalog } from "@miravo/core";
import { buildDesiredStateFromModel } from "../admin-handlers/integrations/apply-model.ts";
import { type ApplyOptions, buildApplyPlan, executePlan } from "./le-apply.ts";
import type { LEDeviceHub } from "./le-devicehub.ts";
import type { LEDigitalTwins } from "./le-digital-twins.ts";
import { buildDesiredStateFromTemplate } from "./le-static-planner.ts";

interface ImportedModel {
  name: string;
  dynamicAttributes: { name: string; topicExpression: string }[];
  staticAttributes: { key: string; value: string }[];
}

test.each([
  { reverse: false, multi: false, spare: "implicit" },
  { reverse: true, multi: false, spare: "implicit" },
  { reverse: false, multi: false, spare: "mqtt" },
  { reverse: false, multi: true, spare: "mqtt" },
  { reverse: true, multi: true, spare: "mqtt" },
  { reverse: false, multi: true, spare: "modbus" },
  { reverse: true, multi: true, spare: "modbus" },
] as const)("shared twins: $spare multi=$multi reverse=$reverse", async (scenario) => {
  const { reverse, multi, spare } = scenario;
  const root = await mkdtemp(join(tmpdir(), "le-incremental-"));
  const bundle = join(root, "trace");
  const templatePath = join(bundle, "trace.miravo.yaml");
  const options: ApplyOptions = {
    miravoId: "instance-a",
    templateId: "trace",
    targetHost: "edge.invalid",
    sourceHostname: "localhost",
    scope: ["assets"],
    filters: {},
    ifUnmanaged: "skip",
    dryRun: false,
  };
  const catalog = new ContentCatalog({ cwd: bundle, miravoHome: join(root, "home") });
  const imported: ImportedModel[] = [];
  const instances = new Map<string, { Name: string; ID: string }>();
  const markers = new Map<string, { Key: string; Value: string }[]>();
  const parameters = new Map<string, { Name: string; Value: string }[]>();
  const dt = {
    async listModels() {
      return imported.map((m) => ({ ID: "model", Name: m.name }));
    },
    async listDynamicAttributes() {
      return imported[0]?.dynamicAttributes.toReversed();
    },
    async listInstances() {
      return [...instances.values()];
    },
    async importModel([model]: [ImportedModel]) {
      imported.push(model);
      return true;
    },
    async createInstance(input: { Name: string }) {
      const instance = { ...input, ID: input.Name };
      instances.set(instance.ID, instance);
      return instance;
    },
    async listStaticAttributes({ modelId, instanceId }: { modelId?: string; instanceId?: string }) {
      if (instanceId && markers.has(instanceId)) return markers.get(instanceId);
      if (modelId !== "model" && !instances.has(instanceId ?? "")) return [];
      return (
        imported[0]?.staticAttributes.map(({ key, value }) => ({
          ID: key,
          Key: key,
          Value: value,
        })) ?? []
      );
    },
    async updateInstanceStaticAttributes(id: string, attrs: { Key: string; Value: string }[]) {
      markers.set(id, attrs);
    },
    async listParameters(id: string) {
      return parameters.get(id) ?? [];
    },
    async setInstanceParameters(id: string, params: { Name: string; Value: string }[]) {
      parameters.set(id, params);
    },
    async setInstanceState() {},
  } as unknown as LEDigitalTwins;
  const hub = {} as LEDeviceHub;
  const prepare = async (protocol: "opcua" | "s7" | "mqtt" | "modbus", asset: string) => {
    const { desired } = await buildDesiredStateFromTemplate({
      templatePath,
      catalog,
      sourceHostname: "localhost",
      protocol,
      filters: { asset },
    });
    return { desired, ...(await buildApplyPlan(hub, dt, desired, options)) };
  };
  try {
    await mkdir(bundle);
    await Bun.write(
      join(bundle, "machine.asset.yaml"),
      `schema_version: "2"
model: { name: machine }
members:
  speed: { kind: variable, data_type: Double, access: read }
  status: { kind: variable, data_type: String, access: read }
`,
    );
    const header = `kind: MiravoTemplate
version: "1"
name: Trace
areas:
  - name: Workshop
    lines:
      - name: Production
        assets:`;
    if (spare === "implicit") {
      await Bun.write(
        templatePath,
        `${header}
          - { model: machine, id: mark }
          - { model: machine, id: pack }
`,
      );
      const first = reverse ? "modbus" : "opcua";
      const initial = await prepare(first, "trace-mark");
      expect(
        (await executePlan(hub, dt, initial.plan, initial.desired, options, initial.snapshot))
          .failed,
      ).toBe(0);
      expect(imported[0]?.dynamicAttributes.map((a) => a.name)).toEqual(
        reverse ? ["speed"] : ["speed", "status"],
      );
      const rerun = await prepare(first, "trace-mark");
      expect(rerun.plan.entries.map((e) => e.action)).toEqual(["noop", "noop", "noop"]);
      expect(
        (await executePlan(hub, dt, rerun.plan, rerun.desired, options, rerun.snapshot)).applied,
      ).toBe(0);
      const next = await prepare(reverse ? "opcua" : "modbus", "trace-pack");
      expect(next.plan.entries.find((e) => e.resourceType === "model")?.action).toBe("blocked");
      await expect(
        executePlan(hub, dt, next.plan, next.desired, options, next.snapshot),
      ).rejects.toThrow("protocol_scope");
      expect([...instances.keys()]).toEqual(["trace_mark"]);
      expect(imported).toHaveLength(1);
      return;
    }
    const template = `${header}
          - { model: machine, id: mark, protocol_scope: [opcua] }
          - { model: machine, id: pack, protocol_scope: [s7] }
          - { model: machine, id: spare, protocol_scope: [${multi ? "mqtt, modbus" : "mqtt"}] }
flows:
  - name: parts
    products: [{ code: A, id: 1, name: Alpha, lot_prefix: AL }]
    schedule: [{ product: A, lots: 1 }]
    serials: { pieces_per_lot: 2 }
    stages:
      - { id: marking, mode: batch, stations: [mark], cycle_s: 5, unit: piece }
      - { id: packing, mode: batch, stations: [pack], cycle_s: 5, unit: piece, from: [marking], buffer: { capacity: 2 } }
`;
    await Bun.write(templatePath, template);
    const routes = [
      ["opcua", "mark"],
      ["s7", "pack"],
      [spare, "spare"],
    ] as const;
    for (const [protocol, id] of reverse ? routes.toReversed() : routes) {
      const { desired, plan, snapshot } = await prepare(protocol, `trace-${id}`);
      expect(plan.entries.find((e) => e.resourceType === "model")?.action).toBe(
        imported.length ? "noop" : "create",
      );
      expect((await executePlan(hub, dt, plan, desired, options, snapshot)).failed).toBe(0);
      const tags = new Set(desired.devices[0]?.tags.map((t) => t.tagName));
      for (const attr of imported[0]?.dynamicAttributes ?? [])
        expect(tags.has(attr.name), `${id}.${attr.name}`).toBe(true);
    }
    expect([...instances.keys()].sort()).toEqual(["trace_mark", "trace_pack", "trace_spare"]);
    expect(imported).toHaveLength(1);
    if (multi) {
      expect(imported[0]?.dynamicAttributes.map((a) => a.name)).toEqual(["speed"]);
      const rerun = await prepare(spare, "trace-spare");
      expect(rerun.plan.entries.find((e) => e.resourceType === "model")?.detail).toContain(
        "status",
      );
      return;
    }
    expect(imported[0]?.dynamicAttributes.map((a) => a.name)).toEqual(["speed", "status"]);
    const standalone = await buildDesiredStateFromModel({
      catalog,
      modelName: "machine",
      deviceName: "extra",
      sourceHostname: "localhost",
      protocol: "modbus",
    });
    const admin = await buildApplyPlan(hub, dt, standalone.desired, options);
    expect(admin.plan.entries.find((e) => e.resourceType === "model")?.action).toBe("blocked");
    await Bun.write(
      templatePath,
      template
        .replace("          - { model: machine, id: spare, protocol_scope: [mqtt] }\n", "")
        .replace("id: pack, protocol_scope: [s7]", "id: pack, protocol_scope: [opcua]"),
    );
    const changed = await prepare("opcua", "trace-pack");
    expect(changed.plan.entries).toContainEqual(
      expect.objectContaining({
        resourceType: "model",
        action: "blocked",
        blockReason: expect.stringContaining("bindings"),
      }),
    );
    await expect(
      executePlan(hub, dt, changed.plan, changed.desired, options, changed.snapshot),
    ).rejects.toThrow("bindings");
    await Bun.write(templatePath, template);
    const model = imported[0];
    if (!model) throw new Error("Missing applied model");
    const binding = model.dynamicAttributes[0];
    if (!binding) throw new Error("Missing binding");
    binding.topicExpression = "devicehub.alias.{device}.wrong";
    const drift = await prepare("opcua", "trace-mark");
    expect(drift.plan.entries.find((entry) => entry.resourceType === "model")?.action).toBe(
      "blocked",
    );
    expect(imported).toHaveLength(1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
