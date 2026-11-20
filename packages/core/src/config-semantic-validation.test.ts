import { afterEach, expect, test } from "bun:test";
import { validateFullTemplate } from "./config-loader.ts";
import { createTmpFileUtils } from "./test-tmp-utils.ts";

const { tmpDir, writeTmpFile, cleanupTmpDir } = createTmpFileUtils(
  `${import.meta.dir}/.tmp-test-semantic-validation`,
);
afterEach(cleanupTmpDir);

test("template validation rejects a fault condition that startup cannot compile", async () => {
  const templatePath = await writeTmpFile(
    "bottling.miravo.yaml",
    `kind: MiravoTemplate
version: "1"
name: Bottling
areas:
  - name: production
    lines:
      - name: bottling
        assets:
          - model: filler
`,
  );
  const model = (condition: string) => `schema_version: "2"
model:
  name: filler
members:
  run_command: { kind: variable, data_type: Boolean, access: readwrite, default: true }
  water_temp_c: { kind: variable, data_type: Double, access: read, default: 4 }
faults:
  - name: warm_water
    trigger: { condition: "${condition}", rate_per_hour: 3600 }
    effects: {}
`;
  const modelPath = await writeTmpFile(
    "filler.asset.yaml",
    model("run_command == true AND water_temp_c > 8"),
  );
  const invalid = await validateFullTemplate(templatePath, [tmpDir]);
  expect(invalid.valid).toBe(false);
  expect(invalid.issues).toHaveLength(1);
  expect(invalid.issues[0]).toMatchObject({
    severity: "error",
    file: modelPath,
    fix: "Fix the issues listed above.",
  });
  expect(invalid.issues[0]?.message).toMatch(/^Model "filler":/);
  expect(invalid.issues[0]?.message).toContain('Fault "warm_water"');
  expect(invalid.issues[0]?.message).toContain(
    "Rewrite the condition using only numeric comparisons",
  );

  await writeTmpFile("filler.asset.yaml", model("water_temp_c > 8"));
  const valid = await validateFullTemplate(templatePath, [tmpDir]);
  expect(valid.valid).toBe(true);
  expect(valid.issues).toEqual([]);
});
