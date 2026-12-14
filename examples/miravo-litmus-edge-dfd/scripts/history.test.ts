import { expect, test } from "bun:test";
import { Script } from "node:vm";
import { historyConnectors } from "../le-setup/history.ts";
import { bindDetroitIdentity } from "../le-setup/identity.ts";
import source from "../le-setup/le-template.json";
import { renderApplianceTemplate } from "./appliance-template.ts";

test("both modes require the original event mapping and unambiguous history publishers", () => {
  const owner = crypto.randomUUID();
  for (const change of ["subscription", "mapping", "publisher", "workspace", "alias"]) {
    const modified = structuredClone(source);
    const event = modified.cc.instances[0];
    const { Processors, Positions } = modified.analytics2;
    const publisher = Processors.find((p) => p.Config.settings.topic === "acme.detroit.kpi.energy");
    const position = Positions.find((p) => p.ID === publisher?.ID);
    const device = modified.devicehub.Devs.find((d) => d.Dev.name === "acme_detroit_cnc_op10");
    if (!publisher || !position || !device || !event) throw new Error("Incomplete Detroit export");
    if (change === "subscription") event.topics[0].id = crypto.randomUUID();
    if (change === "mapping") event.config = event.config.replace("{{.station}}", "{{.line}}");
    if (change === "publisher") publisher.IsActive = false;
    if (change === "workspace") position.WorkspaceID = crypto.randomUUID();
    if (change === "alias")
      device.Registers = device.Registers.filter((r) => r.tag_name !== "vibration_y");
    expect(() => historyConnectors(bindDetroitIdentity(modified, owner), owner)).toThrow(
      /routes|publisher/,
    );
    expect(() =>
      renderApplianceTemplate(JSON.stringify(modified), { DETROIT_HOST: "192.0.2.10" }),
    ).toThrow(/routes|publisher|sanitized/);
  }
});

interface Processor {
  ID: string;
  InputEvents: string[];
  Config: { settings: { script?: string; topic?: string; field_name?: string } };
}
const processors: Processor[] = source.analytics2.Processors;
const byId = new Map(processors.map((p) => [p.ID, p]));
const start = 1_800_000_000_123;

function sample(id: string, seconds: number) {
  const timestamp = start + seconds * 1000;
  const topic = byId.get(id)?.Config.settings.topic;
  if (!topic)
    return {
      timestamp,
      asset: "cnc-op10",
      signal: "vibration_rms",
      value: 4.5,
      movingAverage: 2.1,
      movingStandardDeviation: 0.5,
      upperLimit: 4,
      lowerLimit: 0.2,
    };
  const asset = topic.split("acme_detroit_")[1]?.replaceAll("_", "-");
  return {
    timestamp,
    metadata: { asset },
    measurements: {
      run_id: "sample-run",
      state_label: "running",
      vibration_x: 1 + seconds / 6000,
      vibration_y: 1,
      vibration_z: 1,
      tool_wear_pct: 22,
      bearing_temp: 65,
      oil_temperature: 45,
      oil_level: 90,
      vibration_bearing: 1,
      head_pulley_temp: 50,
      vibration: 1,
      discharge_temperature: 80,
      oil_pressure: 3,
      vibration_radial: 1,
      bearing_temperature: 65,
      elapsed_s: seconds,
      unmet_load_pu: 0,
      supply_temp: 22,
      supply_target: 22,
      power_draw: 10,
      motor_current: 5,
      output_power: 8,
      scheduled_time_s: seconds,
      time_running_s: seconds,
      good_count: Math.floor(seconds / 30),
      scrap_count: asset === "cnc-op10" ? Math.floor(seconds / 300) : 0,
      ideal_cycle_time: 12,
    },
  };
}

test("KPI mappings read the exported processors' flat payloads after warm-up, including source time", () => {
  const preview = JSON.parse(
    renderApplianceTemplate(JSON.stringify(source), { DETROIT_HOST: "192.0.2.10" }),
  );
  for (const publish of processors) {
    const topic = publish.Config.settings.topic;
    if (!topic?.startsWith("acme.detroit.kpi.")) continue;
    const gate = byId.get(publish.InputEvents[0] ?? "");
    const calc = byId.get(gate?.InputEvents[0] ?? "");
    const check = gate?.Config.settings.field_name;
    if (!calc?.Config.settings.script || !check)
      throw new Error(`Missing Analytics input for ${topic}`);
    const processor = new Script(calc.Config.settings.script);
    const state = new Map<string, string>();
    const route = preview.cc.instances.find(
      (c: { topics: { localName: string }[] }) => c.topics[0]?.localName === topic,
    );
    const mapping: Record<string, string> = JSON.parse(route.config).mapping;
    const replay = (seconds: number, delay = 0) => {
      const result: Record<string, unknown> = {};
      processor.runInNewContext(
        {
          Date: { now: () => start + seconds * 1000 + delay },
          values: Object.fromEntries(calc.InputEvents.map((id) => [id, sample(id, seconds)])),
          inputProcessors: () => calc.InputEvents,
          variableGet: (key: string) => state.get(key),
          variableSet: (key: string, value: string) => state.set(key, value),
          result,
        },
        { timeout: 1000 },
      );
      return result;
    };
    const initial = replay(0);
    if (topic.endsWith(".oee")) expect(mapping["window_min"]).toBe("{{.window_min}}");
    const energy = topic.endsWith("energy");
    if (energy) {
      expect(mapping["meter_epoch_ms"]).toBe("{{.meter_epoch_ms}}");
      expect(initial).toEqual({});
      expect(replay(1)["meter_epoch_ms"]).toBe(start + 1000);
    }
    if (topic.endsWith("predictive")) {
      expect(initial["cnc_op10_vibration_rms"]).toBeNumber();
      expect(initial["cnc_op10_tool_hours_to_change"]).toBeUndefined();
    }
    const end = energy || topic.endsWith(".oee") ? 1201 : 1200;
    for (let seconds = energy ? 2 : 1; seconds < end; seconds++) replay(seconds);
    expect(replay(end, 3100), `${topic} must reject expired inputs`).toEqual({});
    const result = replay(end);
    expect(result[check], `${topic}.${check}`).toBeDefined();
    expect(result["timestamp"]).toBe(start + end * 1000);
    for (const [column, template] of Object.entries(mapping)) {
      const key = column === "observed_ms" ? "timestamp" : column;
      expect(template).toBe(`{{.${key}}}`);
      if (key === "source") expect(result[key]).toBe("cnc-op10/vibration_rms");
      else if (key === "worst_asset") expect(result[key]).toBeString();
      else if (key.endsWith("_bearing_hours_to_limit") || key.endsWith("_tool_hours_to_change"))
        expect(result[key], `${topic}.${key} is not calibrated`).toBeUndefined();
      else expect(Number.isFinite(result[key]), `${topic}.${key}`).toBe(true);
    }
  }
});
