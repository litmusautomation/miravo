import { describe, expect, test } from "bun:test";
import { FactoryNameSchema } from "./factory.ts";

describe("FactoryNameSchema", () => {
  test("accepts valid names", () => {
    expect(FactoryNameSchema.safeParse("a").success).toBe(true);
    expect(FactoryNameSchema.safeParse("north-plant").success).toBe(true);
    expect(FactoryNameSchema.safeParse("sim01").success).toBe(true);
  });

  test("rejects empty name", () => {
    expect(FactoryNameSchema.safeParse("").success).toBe(false);
  });

  test("rejects overlong name", () => {
    const longName = "a".repeat(129);
    expect(FactoryNameSchema.safeParse(longName).success).toBe(false);
  });

  test("rejects special characters", () => {
    expect(FactoryNameSchema.safeParse("north_plant").success).toBe(false);
    expect(FactoryNameSchema.safeParse("north.plant").success).toBe(false);
    expect(FactoryNameSchema.safeParse("North").success).toBe(false);
  });

  test("rejects leading/trailing hyphens", () => {
    expect(FactoryNameSchema.safeParse("-north").success).toBe(false);
    expect(FactoryNameSchema.safeParse("north-").success).toBe(false);
  });
});
