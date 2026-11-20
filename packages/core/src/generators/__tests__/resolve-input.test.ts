import { describe, expect, test } from "bun:test";
import { GeneratorConfigError, MiravoError } from "@miravo/shared";
import { resolveInput } from "../resolve-input.ts";
import { makeCtx } from "../test-ctx.ts";

describe("resolveInput", () => {
  test("resolves member reference from memberValues", () => {
    const ctx = makeCtx({ memberValues: new Map([["rpm", 1500]]) });
    expect(resolveInput({ member: "rpm" }, ctx)).toBe(1500);
  });

  test("resolves previous_member from previousProcessValues", () => {
    const ctx = makeCtx({ previousProcessValues: new Map([["header_pressure", 7.4]]) });
    expect(resolveInput({ previous_member: "header_pressure" }, ctx)).toBe(7.4);
  });

  test.each([
    {
      name: "missing member",
      ctx: makeCtx({ memberValues: new Map() }),
      input: { member: "missing" as const },
    },
    {
      name: "non-numeric member value",
      ctx: makeCtx({ memberValues: new Map([["state", "running"]]) }),
      input: { member: "state" as const },
    },
    {
      name: "missing previous member",
      ctx: makeCtx({ previousProcessValues: new Map() }),
      input: { previous_member: "missing_prev" as const },
    },
  ])("throws when member input is invalid: $name", ({ ctx, input }) => {
    expect(() => resolveInput(input, ctx)).toThrow(GeneratorConfigError);
  });

  test.each([
    { name: "regular parameter", parameters: { setpoint: 100 }, param: "setpoint", expected: 100 },
  ])("resolves parameter reference: $name", ({ parameters, param, expected }) => {
    const ctx = makeCtx({ parameters });
    expect(resolveInput({ param }, ctx)).toBe(expected);
  });

  test.each([
    {
      name: "NaN parameter",
      ctx: makeCtx({ parameters: { setpoint: Number.NaN } }),
      input: { param: "setpoint" as const },
    },
    {
      name: "missing parameter",
      ctx: makeCtx({ parameters: {} }),
      input: { param: "missing" as const },
    },
  ])("throws when parameter input is invalid: $name", ({ ctx, input }) => {
    expect(() => resolveInput(input, ctx)).toThrow(GeneratorConfigError);
  });

  test("resolves sub-generator", () => {
    const subGen = {
      type: "test",
      generate: () => 42,
    };
    const ctx = makeCtx();
    expect(resolveInput({ generator: {} }, ctx, subGen)).toBe(42);
  });

  test.each([
    {
      name: "sub-generator resolves to non-numeric value",
      ctx: makeCtx(),
      subGen: {
        type: "test",
        generate: () => "running",
      },
    },
    {
      name: "generator input has no sub-generator asset",
      ctx: makeCtx(),
      subGen: undefined,
    },
  ])("throws when generator input is invalid: $name", ({ ctx, subGen }) => {
    expect(() => resolveInput({ generator: {} }, ctx, subGen)).toThrow(GeneratorConfigError);
  });

  test("includes owning member/model context in error messages when provided", () => {
    const ctx = makeCtx({ memberValues: new Map() });
    const resolveMissingMember = (): number =>
      resolveInput({ member: "missing" }, ctx, undefined, {
        memberName: "discharge_pressure",
        modelName: "centrifugal-pump",
      });

    expect(resolveMissingMember).toThrow(GeneratorConfigError);
    let captured: MiravoError | undefined;
    try {
      resolveMissingMember();
    } catch (err) {
      if (err instanceof MiravoError) captured = err;
    }
    expect(captured?.message).toContain('Member "discharge_pressure" in model "centrifugal-pump"');
    expect(captured?.fix).toContain('member "missing"');
  });
});
