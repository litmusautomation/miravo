import { describe, expect, test } from "bun:test";
import { DataType } from "node-opcua-variant";
import {
  accessToAccessLevel,
  dataTypeToOPCUA,
  inferValueVariant,
  memberValueToVariant,
  unitToEUInformation,
} from "../type-mapper.ts";

describe("inferValueVariant", () => {
  test("maps numeric runtime values to Double variants", () => {
    const variant = inferValueVariant(1750);

    expect(variant.dataType).toBe(DataType.Double);
    expect(variant.value).toBe(1750);
  });

  test("maps string runtime values to String variants", () => {
    const variant = inferValueVariant("running");

    expect(variant.dataType).toBe(DataType.String);
    expect(variant.value).toBe("running");
  });

  test("maps boolean runtime values to Boolean variants", () => {
    const variant = inferValueVariant(true);

    expect(variant.dataType).toBe(DataType.Boolean);
    expect(variant.value).toBe(true);
  });

  test("falls back to String variants for unsupported runtime values", () => {
    const value = { state: "running", code: 2 };
    const variant = inferValueVariant(value);

    expect(variant.dataType).toBe(DataType.String);
    expect(variant.value).toBe(JSON.stringify(value));
  });

  test("handles values that JSON.stringify cannot serialize", () => {
    const variant = inferValueVariant(10n);

    expect(variant.dataType).toBe(DataType.String);
    expect(variant.value).toBe("10");
  });
});

describe("unitToEUInformation", () => {
  test("returns undefined when unit is not set", () => {
    expect(unitToEUInformation(undefined)).toBeUndefined();
    expect(unitToEUInformation("   ")).toBeUndefined();
  });

  test("maps known units to Miravo engineering metadata", () => {
    const euInfo = unitToEUInformation("RPM");

    expect(euInfo).toBeDefined();
    expect(euInfo?.namespaceUri).toBe("http://www.opcfoundation.org/UA/units/un/cefact");
    expect(euInfo?.displayName.text).toBe("rpm");
    expect(euInfo?.description.text).toBe("Revolutions per minute");
  });

  test("preserves unknown units as display and description text", () => {
    const euInfo = unitToEUInformation("widgets-per-minute");

    expect(euInfo).toBeDefined();
    expect(euInfo?.unitId).toBe(0);
    expect(euInfo?.displayName.text).toBe("widgets-per-minute");
    expect(euInfo?.description.text).toBe("widgets-per-minute");
  });
});

describe("dataTypeToOPCUA", () => {
  test.each([
    ["Boolean", DataType.Boolean],
    ["Double", DataType.Double],
    ["Float", DataType.Float],
    ["Int32", DataType.Int32],
    ["UInt16", DataType.UInt16],
    ["UInt32", DataType.UInt32],
    ["String", DataType.String],
  ] as const)("maps %s to its OPC UA data type", (type, expected) => {
    expect(dataTypeToOPCUA(type)).toBe(expected);
  });
});

describe("memberValueToVariant", () => {
  test.each([
    [1750, "Double", DataType.Double],
    [25.5, "Float", DataType.Float],
    [42, "Int32", DataType.Int32],
    [500, "UInt16", DataType.UInt16],
    [100000, "UInt32", DataType.UInt32],
    ["running", "String", DataType.String],
    [true, "Boolean", DataType.Boolean],
  ] as const)("maps %p with %s type", (value, type, dataType) => {
    const variant = memberValueToVariant(value, type);

    expect(variant.dataType).toBe(dataType);
    expect(variant.value).toBe(value);
  });
});

describe("accessToAccessLevel", () => {
  test.each([
    ["read", 1],
    ["write", 2],
    ["readwrite", 3],
  ] as const)("%s maps to access level %d", (access, level) => {
    expect(accessToAccessLevel(access)).toBe(level);
  });
});
