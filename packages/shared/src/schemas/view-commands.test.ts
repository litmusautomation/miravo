import { describe, expect, test } from "bun:test";
import { ViewCommandSchema } from "./view-commands.ts";

describe("ViewCommandSchema", () => {
  test("accepts only the five control commands", () => {
    for (const command of [
      { type: "setParameter", assetId: "pump-001", parameter: "x", value: 1 },
      { type: "setMember", assetId: "pump-001", member: "x", value: 1 },
      { type: "invokeMethod", assetId: "pump-001", method: "Maintain", arguments: {} },
      { type: "triggerFault", assetId: "pump-001", fault: "jam" },
      { type: "clearFault", assetId: "pump-001", fault: "jam" },
    ]) {
      expect(ViewCommandSchema.safeParse(command).success).toBe(true);
    }
    for (const command of [
      { type: "spawn", model: "pump", count: 1 },
      { type: "removeAsset", assetId: "pump-001" },
      { type: "resetFactory" },
      { type: "pause" },
      { type: "setSpeed", multiplier: 2 },
      { type: "enableAdapter", adapter: "mqtt" },
      { type: "loadTemplate", templatePath: "x" },
      { type: "unknown" },
    ]) {
      expect(ViewCommandSchema.safeParse(command).success).toBe(false);
    }
  });
});
