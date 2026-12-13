import { describe, expect, test } from "bun:test";
import { closestMatch, schemaDiagnostics } from "./schema-diagnostics.ts";
import { AssetModelSchema } from "./schemas/model-schema.ts";
import { MiravoTemplateSchema } from "./schemas/template.ts";

describe("schemaDiagnostics", () => {
  test("enum typo lists valid values and suggests the closest one", () => {
    const data = {
      schema_version: "2",
      model: { name: "m" },
      members: { rpm: { kind: "variable", data_type: "Doubel", access: "read" } },
    };
    const result = AssetModelSchema.safeParse(data);
    if (result.success) throw new Error("expected failure");

    const [diagnostic] = schemaDiagnostics(result.error.issues, AssetModelSchema, data);

    expect(diagnostic?.message).toBe('members.rpm.data_type: "Doubel" is not a valid value');
    expect(diagnostic?.hint).toStartWith('Did you mean "Double"? Valid values: ');
    expect(diagnostic?.code).toBe("INVALID_ENUM");
    expect(diagnostic?.category).toBe("correctness");
  });

  test("numeric bound exceeded reports BOUND_EXCEEDED correctness", () => {
    const data = {
      kind: "MiravoTemplate",
      version: "1",
      name: "Test",
      areas: [{ name: "a", lines: [{ name: "l", assets: [{ model: "m" }] }] }],
      settings: { time_multiplier: 5000 },
    };
    const { MiravoTemplateSchema } =
      require("./schemas/template.ts") as typeof import("./schemas/template.ts");
    const result = MiravoTemplateSchema.safeParse(data);
    if (result.success) throw new Error("expected failure");
    const diagnostics = schemaDiagnostics(result.error.issues, MiravoTemplateSchema, data);
    const bound = diagnostics.find((d) => d.path === "settings.time_multiplier");
    expect(bound?.code).toBe("BOUND_EXCEEDED");
    expect(bound?.category).toBe("correctness");
    expect(bound?.message).toContain("settings.time_multiplier");
  });
});

function diagnose(schema: typeof AssetModelSchema, data: unknown, locate?: () => number) {
  const result = schema.safeParse(data);
  if (result.success) throw new Error("expected failure");
  return schemaDiagnostics(result.error.issues, schema, data, locate);
}

function modelWith(members: Record<string, unknown>) {
  return { schema_version: "2", model: { name: "m" }, members };
}

describe("schemaDiagnostics under Zod 4 issue shapes", () => {
  test("a discriminator typo lists every valid generator type", () => {
    const [diagnostic] = diagnose(
      AssetModelSchema,
      modelWith({
        rpm: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "sinee" },
        },
      }),
    );

    expect(diagnostic?.code).toBe("INVALID_DISCRIMINATOR");
    expect(diagnostic?.path).toBe("members.rpm.generator.type");
    expect(diagnostic?.hint).toStartWith(
      'Did you mean "sine"? Valid values: sine, random-walk, noise, ',
    );
    expect(diagnostic?.hint).toEndWith("expression, gate.");
  });

  test("a failed union branch keeps its full path and source line", () => {
    const data = {
      kind: "MiravoTemplate",
      version: "1",
      name: "T",
      namespace: { prefix: false },
      areas: [{ name: "a", lines: [{ name: "l", assets: [{ model: "m" }] }] }],
    };
    const result = MiravoTemplateSchema.safeParse(data);
    if (result.success) throw new Error("expected failure");
    const locate = (path: readonly (string | number)[]) =>
      path.join(".") === "namespace.prefix" ? 5 : 1;

    const diagnostics = schemaDiagnostics(result.error.issues, MiravoTemplateSchema, data, locate);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.path).toBe("namespace.prefix");
    expect(diagnostics[0]?.line).toBe(5);
  });

  test("a one-element binding list reports the list's minimum, not a type clash", () => {
    const data = {
      kind: "MiravoTemplate",
      version: "1",
      name: "T",
      areas: [
        {
          name: "a",
          lines: [
            {
              name: "l",
              assets: [
                { model: "m", id: "m-1" },
                { model: "meter", inputs: { load: [{ asset: "m-1", member: "power" }] } },
              ],
            },
          ],
        },
      ],
    };
    const result = MiravoTemplateSchema.safeParse(data);
    if (result.success) throw new Error("expected failure");

    const diagnostics = schemaDiagnostics(result.error.issues, MiravoTemplateSchema, data);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.path).toBe("areas[0].lines[0].assets[1].inputs.load");
    expect(diagnostics[0]?.message).toContain("has 1 item, minimum is 2");
    expect(diagnostics[0]?.hint).toBe("Add at least 2 items.");
  });

  test.each([
    ["expression", { expression: "x", min: false }],
    ["second-order", { natural_freq_hz: 1, damping_ratio: 1, input: { param: "p" }, min: false }],
  ])("a boolean %s limit asks for a number or a parameter string", (type, fields) => {
    const [diagnostic] = diagnose(
      AssetModelSchema,
      modelWith({
        out: {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type, ...fields },
        },
      }),
    );

    expect(diagnostic?.code).toBe("INVALID_UNION");
    expect(diagnostic?.path).toBe("members.out.generator.min");
    expect(diagnostic?.message).toEndWith("expected number or string, got boolean false");
  });

  test("a cyclic non-string enum value is reported as a type error without throwing", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic["self"] = cyclic;

    const [diagnostic] = diagnose(
      AssetModelSchema,
      modelWith({ rpm: { kind: "variable", data_type: cyclic, access: "read" } }),
    );

    expect(diagnostic?.code).toBe("INVALID_TYPE");
    expect(diagnostic?.path).toBe("members.rpm.data_type");
    expect(diagnostic?.message).toStartWith("members.rpm.data_type: expected 'Boolean' | ");
    expect(diagnostic?.message).toEndWith("got an object");
  });

  test("an invalid record key reports its identifier rule at the member path", () => {
    const [diagnostic] = diagnose(
      AssetModelSchema,
      modelWith({
        "bad name": {
          kind: "variable",
          data_type: "Double",
          access: "read",
          generator: { type: "noise", center: 0, stddev: 1 },
        },
      }),
      () => 9,
    );

    expect(diagnostic?.path).toBe('members["bad name"]');
    expect(diagnostic?.code).toBe("INVALID_STRING");
    expect(diagnostic?.message).toBe('members["bad name"]: string "bad name" is not valid (regex)');
    expect(diagnostic?.hint).toBe(
      "Must be 1-64 chars and contain only letters, numbers, underscores, or hyphens.",
    );
    expect(diagnostic?.line).toBe(9);
  });
});

describe("closestMatch", () => {
  test("accepts a swapped pair and rejects distant names", () => {
    expect(closestMatch("modle", ["model", "id"])).toBe("model");
    expect(closestMatch("centrifugal-pmp", ["centrifugal-pump", "belt-conveyor"])).toBe(
      "centrifugal-pump",
    );
    expect(closestMatch("zzz", ["model", "id"])).toBeUndefined();
  });
});
