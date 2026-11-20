import { describe, expect, test } from "bun:test";
import { getSourceLabel, normalizeSource } from "../src/lib/catalog-source.ts";

describe("catalog source labels", () => {
  test("treats cwd and namespace sources as personal in console filters", () => {
    expect(normalizeSource("cwd")).toBe("personal");
    expect(normalizeSource("namespace")).toBe("personal");
    expect(getSourceLabel("namespace")).toBe("Personal");
  });
});
