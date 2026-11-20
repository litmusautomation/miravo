import { describe, expect, test } from "bun:test";
import {
  buildLeTemplateJsonPath,
  DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME,
} from "../src/lib/le-dt-export";

describe("Litmus Edge template export path", () => {
  test("does not force a protocol when none is explicitly provided", () => {
    const path = buildLeTemplateJsonPath("smart-factory", {
      host: DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME,
    });

    expect(path).toBe(
      `/catalog/templates/smart-factory/le-template.json?host=${DEFAULT_LITMUS_EXPORT_SOURCE_HOSTNAME}`,
    );
  });

  test("includes protocol only for explicit overrides", () => {
    const path = buildLeTemplateJsonPath("smart-factory", {
      host: "192.0.2.10",
      protocol: "modbus",
    });

    expect(path).toBe(
      "/catalog/templates/smart-factory/le-template.json?host=192.0.2.10&protocol=modbus",
    );
  });
});
