import { expect, test } from "bun:test";
import { Script } from "node:vm";
import source from "../le-setup/le-template.json";
import { renderApplianceTemplate } from "./appliance-template.ts";

interface Processor {
  ID: string;
  InputEvents: string[];
  Config: { settings: { script?: string; topic?: string; field_name?: string } };
}
const processors: Processor[] = source.analytics2.Processors;
const byId = new Map(processors.map((p) => [p.ID, p]));
const start = 1_800_000_000_123;

function sample(id: string, minute: number) {
  const timestamp = start + minute * 60000;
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
      state_label: "running",
      vibration_x: 3,
      vibration_y: 2,
      vibration_z: 1,
      tool_wear_pct: 22,
      oil_temperature: 90,
      vibration_bearing: 3,
      vibration: 3,
      vibration_radial: 3,
      supply_temp: 24,
      supply_target: 22,
      power_draw: 10,
      motor_current: 5,
      output_power: 8,
      scheduled_time_s: minute * 60,
      time_running_s: minute * 50,
      good_count: minute * 2,
      scrap_count: minute,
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
    for (let minute = 0; minute <= 20; minute++) {
      const result: Record<string, unknown> = {};
      processor.runInNewContext(
        {
          values: Object.fromEntries(calc.InputEvents.map((id) => [id, sample(id, minute)])),
          inputProcessors: () => calc.InputEvents,
          variableGet: (key: string) => state.get(key),
          variableSet: (key: string, value: string) => state.set(key, value),
          result,
        },
        { timeout: 1000 },
      );
      if (topic.endsWith("predictive") && minute === 0) {
        expect(result["cnc_op10_vibration_rms"]).toBeNumber();
        expect(result["cnc_op10_tool_hours_to_change"]).toBeUndefined();
      }
      if (minute !== 20) continue;
      expect(result[check]).toBeDefined();
      expect(result["timestamp"]).toBe(start + 1200000);
      for (const [column, template] of Object.entries(mapping)) {
        const key = column === "observed_ms" ? "timestamp" : column;
        expect(template).toBe(`{{.${key}}}`);
        if (key === "source") expect(result[key]).toBe("cnc-op10/vibration_rms");
        else if (key === "worst_asset") expect(result[key]).toBeString();
        else expect(Number.isFinite(result[key]), `${topic}.${key}`).toBe(true);
      }
    }
  }
});
