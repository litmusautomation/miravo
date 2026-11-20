import { describe, expect, test } from "bun:test";
import { SpawnSchema } from "../src/lib/validation.ts";

describe("SpawnSchema", () => {
  test("accepts protocol scope", () => {
    const result = SpawnSchema.safeParse({
      model: "pump",
      count: 1,
      protocolScope: ["mqtt", "opcua"],
    });

    expect(result.success).toBe(true);
  });

  test("rejects invalid protocol scope", () => {
    const result = SpawnSchema.safeParse({
      model: "pump",
      count: 1,
      protocolScope: ["http"],
    });

    expect(result.success).toBe(false);
  });
});
