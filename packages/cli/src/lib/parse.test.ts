import { describe, expect, test } from "bun:test";
import { InvalidArgumentError } from "commander";
import {
  formatSimDuration,
  parseDurationMs,
  parseFiniteNumber,
  parseLogTail,
  parseNonNegativeInt,
  parsePort,
  parsePositiveFloat,
  parsePositiveInt,
  parseProtocolScopeList,
  parseSimDuration,
  parseSpeed,
  parseTickMs,
} from "./parse.ts";

describe("parseLogTail", () => {
  test("accepts 1 to 1000", () => {
    expect(parseLogTail("1")).toBe(1);
    expect(parseLogTail("1000")).toBe(1000);
  });

  test("rejects out-of-range values with the limit in the message", () => {
    expect(() => parseLogTail("1001")).toThrow("Expected a number from 1 to 1000");
    expect(() => parseLogTail("0")).toThrow("Expected a number from 1 to 1000");
    expect(() => parseLogTail("abc")).toThrow(InvalidArgumentError);
  });
});

describe("parsePositiveInt", () => {
  test("parses valid positive integers", () => {
    expect(parsePositiveInt("1")).toBe(1);
    expect(parsePositiveInt("42")).toBe(42);
    expect(parsePositiveInt("1883")).toBe(1883);
  });

  test("rejects zero", () => {
    expect(() => parsePositiveInt("0")).toThrow(InvalidArgumentError);
  });

  test("rejects negative numbers", () => {
    expect(() => parsePositiveInt("-5")).toThrow(InvalidArgumentError);
  });

  test("rejects non-numeric strings", () => {
    expect(() => parsePositiveInt("abc")).toThrow(InvalidArgumentError);
    expect(() => parsePositiveInt("")).toThrow(InvalidArgumentError);
  });

  test("rejects decimals and partial strings", () => {
    expect(() => parsePositiveInt("1.5")).toThrow(InvalidArgumentError);
    expect(() => parsePositiveInt("42.9")).toThrow(InvalidArgumentError);
    expect(() => parsePositiveInt("42ms")).toThrow(InvalidArgumentError);
    expect(() => parsePositiveInt("1e9")).toThrow(InvalidArgumentError);
    expect(() => parsePositiveInt("1.5abc")).toThrow(InvalidArgumentError);
  });

  test("rejects Infinity", () => {
    expect(() => parsePositiveInt("Infinity")).toThrow(InvalidArgumentError);
  });
});

describe("parseNonNegativeInt", () => {
  test("accepts zero", () => {
    expect(parseNonNegativeInt("0")).toBe(0);
  });

  test("accepts positive integers", () => {
    expect(parseNonNegativeInt("42")).toBe(42);
  });

  test("rejects negative numbers", () => {
    expect(() => parseNonNegativeInt("-1")).toThrow(InvalidArgumentError);
  });

  test("rejects non-numeric strings", () => {
    expect(() => parseNonNegativeInt("abc")).toThrow(InvalidArgumentError);
  });

  test("rejects partial strings and scientific notation", () => {
    expect(() => parseNonNegativeInt("42ms")).toThrow(InvalidArgumentError);
    expect(() => parseNonNegativeInt("1e9")).toThrow(InvalidArgumentError);
    expect(() => parseNonNegativeInt("1.5abc")).toThrow(InvalidArgumentError);
  });
});

describe("parsePositiveFloat", () => {
  test("parses valid positive floats", () => {
    expect(parsePositiveFloat("1.5")).toBe(1.5);
    expect(parsePositiveFloat("0.1")).toBe(0.1);
    expect(parsePositiveFloat("10")).toBe(10);
    expect(parsePositiveFloat("1e3")).toBe(1000);
  });

  test("rejects zero", () => {
    expect(() => parsePositiveFloat("0")).toThrow(InvalidArgumentError);
  });

  test("rejects negative numbers", () => {
    expect(() => parsePositiveFloat("-0.5")).toThrow(InvalidArgumentError);
  });

  test("rejects non-numeric strings", () => {
    expect(() => parsePositiveFloat("abc")).toThrow(InvalidArgumentError);
  });

  test("rejects Infinity", () => {
    expect(() => parsePositiveFloat("Infinity")).toThrow(InvalidArgumentError);
  });
});

describe("parsePort", () => {
  test("accepts valid ports", () => {
    expect(parsePort("1")).toBe(1);
    expect(parsePort("80")).toBe(80);
    expect(parsePort("1883")).toBe(1883);
    expect(parsePort("65535")).toBe(65535);
  });

  test("rejects invalid ports", () => {
    expect(() => parsePort("0")).toThrow(InvalidArgumentError);
    expect(() => parsePort("-1")).toThrow(InvalidArgumentError);
    expect(() => parsePort("65536")).toThrow(InvalidArgumentError);
    expect(() => parsePort("abc")).toThrow(InvalidArgumentError);
    expect(() => parsePort("1.5")).toThrow(InvalidArgumentError);
  });
});

describe("parseDurationMs", () => {
  test("accepts positive durations up to one hour", () => {
    expect(parseDurationMs("1")).toBe(1);
    expect(parseDurationMs("5000")).toBe(5000);
    expect(parseDurationMs("3600000")).toBe(3_600_000);
  });

  test("rejects out-of-range durations", () => {
    expect(() => parseDurationMs("0")).toThrow(InvalidArgumentError);
    expect(() => parseDurationMs("3600001")).toThrow(InvalidArgumentError);
    expect(() => parseDurationMs("-1")).toThrow(InvalidArgumentError);
    expect(() => parseDurationMs("1.5")).toThrow(InvalidArgumentError);
  });
});

describe("parseProtocolScopeList", () => {
  test("accepts comma-separated protocols", () => {
    expect(parseProtocolScopeList("mqtt,opcua")).toEqual(["mqtt", "opcua"]);
    expect(parseProtocolScopeList(" mqtt, modbus ")).toEqual(["mqtt", "modbus"]);
  });

  test("deduplicates repeated protocols", () => {
    expect(parseProtocolScopeList("mqtt,mqtt,opcua")).toEqual(["mqtt", "opcua"]);
  });

  test("rejects empty or invalid protocols", () => {
    expect(() => parseProtocolScopeList("")).toThrow(InvalidArgumentError);
    expect(() => parseProtocolScopeList("mqtt,http")).toThrow(InvalidArgumentError);
  });
});

describe("parseTickMs", () => {
  test("accepts the scheduler minimum and above", () => {
    expect(parseTickMs("10")).toBe(10);
    expect(parseTickMs("1000")).toBe(1000);
  });

  test("rejects values below the minimum with the fix", () => {
    expect(() => parseTickMs("5")).toThrow(
      'Expected at least 10 ms, got "5". Use --tick 10 or higher.',
    );
    expect(() => parseTickMs("9")).toThrow(InvalidArgumentError);
    expect(() => parseTickMs("abc")).toThrow(InvalidArgumentError);
  });
});

describe("parseFiniteNumber", () => {
  test("accepts integers, decimals and negatives", () => {
    expect(parseFiniteNumber("3000")).toBe(3000);
    expect(parseFiniteNumber("-2.5")).toBe(-2.5);
    expect(parseFiniteNumber("0")).toBe(0);
  });

  test("rejects empty, non-numeric and non-finite input", () => {
    for (const bad of ["", " ", "true", "abc", "NaN", "Infinity"]) {
      expect(() => parseFiniteNumber(bad)).toThrow(InvalidArgumentError);
    }
  });
});

describe("parseSpeed", () => {
  test("accepts values in (0, 1000]", () => {
    expect(parseSpeed("0.5")).toBe(0.5);
    expect(parseSpeed("1000")).toBe(1000);
  });

  test("rejects out-of-range speeds with an actionable message", () => {
    expect(() => parseSpeed("6000")).toThrow("Expected a number above 0 and up to 1000");
    expect(() => parseSpeed("0")).toThrow(InvalidArgumentError);
    expect(() => parseSpeed("abc")).toThrow(InvalidArgumentError);
  });
});

describe("parseSimDuration", () => {
  test("converts unit suffixes and plain seconds to seconds", () => {
    expect(parseSimDuration("90s")).toBe(90);
    expect(parseSimDuration("15m")).toBe(900);
    expect(parseSimDuration("8h")).toBe(28_800);
    expect(parseSimDuration("7d")).toBe(604_800);
    expect(parseSimDuration("120")).toBe(120);
    expect(parseSimDuration("1.5h")).toBe(5_400);
  });

  test("rejects invalid durations and names valid forms", () => {
    for (const bad of ["", "0", "0h", "-5m", "8x", "h", "1h30m"]) {
      expect(() => parseSimDuration(bad)).toThrow(InvalidArgumentError);
    }
    expect(() => parseSimDuration("8x")).toThrow("like 90s, 15m, 8h, 7d");
  });

  test("formatSimDuration picks the largest even unit", () => {
    expect(formatSimDuration(28_800)).toBe("8h");
    expect(formatSimDuration(900)).toBe("15m");
    expect(formatSimDuration(90)).toBe("90s");
    expect(formatSimDuration(604_800)).toBe("7d");
  });
});
