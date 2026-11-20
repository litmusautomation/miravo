import { describe, expect, test } from "bun:test";
import { ParameterReferenceError } from "@miravo/shared";
import { resolveParamRef } from "./param-ref.ts";

describe("resolveParamRef", () => {
  test("passes literal numbers through unchanged", () => {
    expect(resolveParamRef(42, {}, "pump")).toBe(42);
    expect(resolveParamRef(0, {}, "pump")).toBe(0);
    expect(resolveParamRef(-7.5, {}, "pump")).toBe(-7.5);
  });

  test("resolves $param.X from parameters map", () => {
    expect(resolveParamRef("$param.rated_rpm", { rated_rpm: 1500 }, "pump")).toBe(1500);
  });

  test("resolves binary parameter coefficients without eval", () => {
    const parameters = { voltage: 480, frequency: 60, capacity: 4000 };
    expect(resolveParamRef("$param.voltage / $param.frequency", parameters, "genset")).toBe(8);
    expect(resolveParamRef("-0.02778 / $param.capacity", parameters, "genset")).toBeCloseTo(
      -0.000006945,
      12,
    );
    expect(resolveParamRef("$param.frequency + 2", parameters, "genset")).toBe(62);
    expect(resolveParamRef("$param.frequency - 5", parameters, "genset")).toBe(55);
    expect(resolveParamRef("$param.frequency * 2", parameters, "genset")).toBe(120);
    expect(() => resolveParamRef("$param.frequency / 0", parameters, "genset")).toThrow(
      "nonzero denominator",
    );
    expect(() => resolveParamRef("$param.voltage / $param.missing", parameters, "genset")).toThrow(
      ParameterReferenceError,
    );
    expect(() => resolveParamRef("$param.voltage / process.exit()", parameters, "genset")).toThrow(
      ParameterReferenceError,
    );
  });

  test("resolves multi-operator expressions with precedence, parentheses and functions", () => {
    const parameters = { design_load_kw: 500, balance_c: 18, design_c: -12, floor: 3 };
    expect(
      resolveParamRef(
        "$param.design_load_kw * ($param.balance_c - 0) / ($param.balance_c - $param.design_c)",
        parameters,
        "substation",
      ),
    ).toBe(300);
    expect(resolveParamRef("$param.floor * 2 + 1", parameters, "m")).toBe(7);
    expect(resolveParamRef("1 + $param.floor * 2", parameters, "m")).toBe(7);
    expect(resolveParamRef("-$param.floor", parameters, "m")).toBe(-3);
    expect(resolveParamRef("max($param.floor, 10) - min($param.floor, 1)", parameters, "m")).toBe(
      9,
    );
    expect(resolveParamRef("clamp($param.design_load_kw, 0, 100)", parameters, "m")).toBe(100);
    expect(resolveParamRef("$param.floor*-3", parameters, "m")).toBe(-9);
  });

  test("rejects member, previous-member and port references in coefficient expressions", () => {
    const parameters = { gain: 2 };
    for (const bad of [
      "$param.gain * speed",
      "$param.gain + $prev.speed",
      "$param.gain / $port.feed",
    ]) {
      expect(() => resolveParamRef(bad, parameters, "pump")).toThrow(ParameterReferenceError);
    }
  });

  test("throws a non-finite coefficient error when a multi-operator expression divides by zero", () => {
    expect(() => resolveParamRef("1 + 5 / ($param.zero * 2)", { zero: 0 }, "pump")).toThrow(
      "nonzero denominator",
    );
  });

  test("resolves a parameter whose value is 0 (not treated as missing)", () => {
    expect(resolveParamRef("$param.offset", { offset: 0 }, "pump")).toBe(0);
  });

  test("throws ParameterReferenceError for unknown parameter name", () => {
    expect(() => resolveParamRef("$param.missing", { rated_rpm: 1500 }, "pump")).toThrow(
      ParameterReferenceError,
    );
  });

  test("throws ParameterReferenceError for bare string (no $param. prefix)", () => {
    expect(() => resolveParamRef("rated_rpm", {}, "pump")).toThrow(ParameterReferenceError);
  });

  test("throws ParameterReferenceError for $param without a name", () => {
    expect(() => resolveParamRef("$param", {}, "pump")).toThrow(ParameterReferenceError);
    expect(() => resolveParamRef("$param.", {}, "pump")).toThrow(ParameterReferenceError);
  });
});
