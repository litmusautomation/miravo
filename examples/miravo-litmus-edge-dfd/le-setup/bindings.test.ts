import { expect, test } from "bun:test";
import { renderApplianceTemplate } from "../scripts/appliance-template.ts";
import { historyConnectors } from "./history.js";
import { bindDetroitIdentity } from "./identity.js";
import source from "./le-template.json";

const plant = crypto.randomUUID();

test("identity binding encodes twin units without changing DeviceHub engineering units", () => {
  const template = bindDetroitIdentity(source, plant);
  for (const group of ["models", "instances"] as const) {
    const units = template.dtwin[group].flatMap((t) => t.dynamicAttributes.map((a) => a.unit));
    expect(units).toContain("pct");
    expect(units).toContain("mmPers");
    expect(units.some((u) => /[%/]/.test(u))).toBe(false);
    expect(
      source.dtwin[group].some((t) => t.dynamicAttributes.some((a) => a.unit === "mm/s")),
    ).toBe(true);
  }
  expect(template.devicehub.Devs.map(({ Registers }) => Registers)).toEqual(
    source.devicehub.Devs.map(({ Registers }) => Registers),
  );
});

test.each(["topic", "input", "id"])(
  "both modes reject a same-workspace health/anomaly %s swap",
  (field) => {
    const changed = structuredClone(source);
    const publisher = (name: string) =>
      changed.analytics2.Processors.find(
        (p) => p.Config.settings.topic === `acme.detroit.kpi.${name}`,
      );
    const health = publisher("health");
    const anomaly = publisher("anomaly");
    if (!health || !anomaly) throw new Error("Missing condition-health publisher");
    if (field === "topic") {
      const a = health.Config.settings;
      const b = anomaly.Config.settings;
      [a.topic, b.topic] = [b.topic, a.topic];
    } else if (field === "id") [health.ID, anomaly.ID] = [anomaly.ID, health.ID];
    else [health.InputEvents, anomaly.InputEvents] = [anomaly.InputEvents, health.InputEvents];
    expect(() => historyConnectors(bindDetroitIdentity(changed, plant), plant)).toThrow(
      "publisher",
    );
    expect(() =>
      renderApplianceTemplate(JSON.stringify(changed), { DETROIT_HOST: "192.0.2.10" }),
    ).toThrow("publisher");
  },
);
