import { afterEach, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { createTmpFileUtils } from "@miravo/core/test-tmp-utils";
import { MAX_MEMBERS_PER_MODEL } from "@miravo/shared";
import { buildModelSchemaFromYaml } from "./catalog-model-schema.ts";

const { writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  resolve(import.meta.dir, ".tmp-test-catalog-model-schema"),
);

afterEach(cleanupTmpDir);

function createMembersYaml(count: number): string {
  return Array.from({ length: count }, (_, idx) => {
    const name = `temperature_${idx + 1}`;
    return `
  ${name}:
    kind: variable
    data_type: Float
    access: read
    default: 20`;
  }).join("");
}

describe("buildModelSchemaFromYaml", () => {
  test("uses default member limit for catalog model details", async () => {
    const path = await writeTmpFile(
      "temperature-bank.asset.yaml",
      `schema_version: "2"
model:
  name: temperature-bank
members:${createMembersYaml(MAX_MEMBERS_PER_MODEL)}
`,
    );

    const schema = await buildModelSchemaFromYaml(path);

    expect(Object.keys(schema.members)).toHaveLength(MAX_MEMBERS_PER_MODEL);
    expect(schema.members[`temperature_${MAX_MEMBERS_PER_MODEL}`]?.dataType).toBe("Float");
  });
});
