import { describe, expect, test } from "bun:test";
import { AssetModelSchema } from "./model-schema.ts";
import { MiravoTemplateSchema } from "./template.ts";

const flowMember = { kind: "variable", data_type: "Double", access: "read" };
const stateMember = { kind: "property", data_type: "String", access: "read", default: "idle" };

function model(extra: Record<string, unknown>) {
  return {
    schema_version: "2",
    model: { name: "x" },
    members: { flow_rate: flowMember, discharge_pressure: flowMember, state: stateMember },
    ...extra,
  };
}

function modelMessages(input: unknown): string[] {
  const result = AssetModelSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

function asset(id: string, extra: Record<string, unknown> = {}) {
  return { model: "x", id, ...extra };
}

function template(assets: unknown[], pipes?: unknown[]) {
  return {
    kind: "MiravoTemplate",
    version: "1",
    name: "t",
    areas: [{ name: "a", lines: [{ name: "l", assets }] }],
    ...(pipes ? { pipes } : {}),
  };
}

function templateMessages(input: unknown): string[] {
  const result = MiravoTemplateSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

describe("model display and ports", () => {
  test("accepts a headline and a physical port", () => {
    const parsed = AssetModelSchema.safeParse(
      model({
        display: { headline: ["flow_rate", "discharge_pressure"] },
        inputs: { supply_a: { default: 0, flow: "in", medium: "water" } },
      }),
    );
    expect(parsed.success).toBe(true);
  });

  test("an unknown medium lists the allowed media", () => {
    const [message] = modelMessages(
      model({ inputs: { supply_a: { default: 0, flow: "in", medium: "oil" } } }),
    );
    expect(message).toContain("Unknown medium 'oil'");
    expect(message).toContain(
      "Use one of: water, coolant, air, steam, heat, power, fuel, hydraulic",
    );
  });

  test("a headline naming a non-numeric or unknown member lists the numeric members", () => {
    for (const headline of [["state"], ["flow"]]) {
      const [message] = modelMessages(model({ display: { headline } }));
      expect(message).toContain(`display.headline '${headline[0]}' is not a numeric member`);
      expect(message).toContain("flow_rate, discharge_pressure");
    }
  });

  test("a headline must hold 1 to 3 distinct names", () => {
    const four = ["flow_rate", "discharge_pressure", "flow_rate", "flow_rate"];
    for (const headline of [[], four, ["flow_rate", "flow_rate"]]) {
      const [message] = modelMessages(model({ display: { headline } }));
      expect(message).toContain("1 to 3 distinct member names");
      expect(message).toContain("flow_rate, discharge_pressure");
    }
  });

  test("a medium without a flow says to add the flow or drop the medium", () => {
    const [message] = modelMessages(
      model({ inputs: { supply_a: { default: 0, medium: "water" } } }),
    );
    expect(message).toContain("add flow: in or flow: out, or remove medium");
  });
});

describe("template pipes, display names and binding media", () => {
  test("accepts a display name, a binding medium and a pipe", () => {
    const parsed = MiravoTemplateSchema.safeParse(
      template(
        [
          asset("a-001", { display: { name: "Tank" } }),
          asset("b-001", {
            inputs: { supply_a: { asset: "a-001", member: "flow_rate", medium: "heat" } },
          }),
        ],
        [{ from: "a-001", to: "b-001", medium: "coolant" }],
      ),
    );
    expect(parsed.success).toBe(true);
  });

  test("a binding accepts pipe: false and rejects any other value", () => {
    const withPipe = (pipe: unknown) =>
      MiravoTemplateSchema.safeParse(
        template([
          asset("a-001"),
          asset("b-001", { inputs: { supply_a: { asset: "a-001", member: "flow_rate", pipe } } }),
        ]),
      ).success;
    expect(withPipe(false)).toBe(true);
    expect(withPipe(true)).toBe(false);
  });

  test("a pipe end that is not an explicit asset id lists the ids", () => {
    const messages = templateMessages(
      template(
        [asset("a-001"), asset("b-001")],
        [{ from: "a-001", to: "cnc-01", medium: "coolant" }],
      ),
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("pipes[0].to 'cnc-01' is not an asset id in this template");
    expect(messages[0]).toContain("Ids: a-001, b-001");
  });

  test("an entry with count above 1 cannot be named by a pipe", () => {
    const messages = templateMessages(
      template(
        [asset("a-001"), { model: "x", count: 3 }],
        [{ from: "a-001", to: "x-001", medium: "air" }],
      ),
    );
    expect(messages.join(" ")).toContain("'x-001' is not an asset id in this template");
  });

  test("a pipe from an asset to itself says to pick another end", () => {
    const [message] = templateMessages(
      template([asset("a-001")], [{ from: "a-001", to: "a-001", medium: "water" }]),
    );
    expect(message).toContain("joins 'a-001' to itself");
    expect(message).toContain("set 'to' to a different asset id");
  });

  test("the same from, to and medium twice says to remove the duplicate", () => {
    const pipe = { from: "a-001", to: "b-001", medium: "water" };
    const [message] = templateMessages(template([asset("a-001"), asset("b-001")], [pipe, pipe]));
    expect(message).toContain("pipes[1] repeats a-001 -> b-001 (water)");
    expect(message).toContain("remove the duplicate");
  });

  test("a pipe with an unknown medium lists the allowed values", () => {
    const [medium] = templateMessages(
      template([asset("a-001"), asset("b-001")], [{ from: "a-001", to: "b-001", medium: "oil" }]),
    );
    expect(medium).toContain("Use one of: water, coolant");
  });
});
