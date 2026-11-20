import { describe, expect, test } from "bun:test";
import type { MemberDataType } from "@miravo/shared";
import { dataTypeToModbus, readFromBuffer, writeToBuffer } from "../type-mapper.ts";

describe("dataTypeToModbus", () => {
  test.each([
    ["Double", "float32", 2],
    ["Float", "float32", 2],
    ["Int32", "int32", 2],
    ["UInt16", "uint16", 1],
    ["UInt32", "uint32", 2],
    ["Boolean", "boolean", 1],
  ] as const)("%s maps to %s over %d register(s)", (type, encoding, registerCount) => {
    expect(dataTypeToModbus(type)).toEqual({ encoding, registerCount });
  });

  test("String returns null (unsupported)", () => {
    expect(dataTypeToModbus("String")).toBeNull();
  });

  test("unknown type throws with actionable error", () => {
    expect(() => dataTypeToModbus("Unknown" as MemberDataType)).toThrow(
      "Unhandled Miravo data type",
    );
  });
});

describe("writeToBuffer / readFromBuffer round-trip", () => {
  test("float32 round-trip with typical value", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, 42.5, "float32");
    expect(buf.toString("hex")).toBe("422a0000");
    expect(readFromBuffer(buf, 0, "float32")).toBe(42.5);
  });

  test("float32 round-trip with negative value", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, -273.15, "float32");
    expect(readFromBuffer(buf, 0, "float32")).toBeCloseTo(-273.15, 2);
  });

  test("float32 round-trip with zero", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, 0, "float32");
    expect(readFromBuffer(buf, 0, "float32")).toBe(0);
  });

  test("float32 round-trip with NaN", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, NaN, "float32");
    expect(readFromBuffer(buf, 0, "float32")).toBeNaN();
  });

  test("float32 round-trip with Infinity", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, Infinity, "float32");
    expect(readFromBuffer(buf, 0, "float32")).toBe(Infinity);
  });

  test("float32 round-trip with -Infinity", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, -Infinity, "float32");
    expect(readFromBuffer(buf, 0, "float32")).toBe(-Infinity);
  });

  test("int32 round-trip with positive value", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, 100_000, "int32");
    expect(buf.toString("hex")).toBe("000186a0");
    expect(readFromBuffer(buf, 0, "int32")).toBe(100_000);
  });

  test("int32 round-trip with min value", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, -2_147_483_648, "int32");
    expect(readFromBuffer(buf, 0, "int32")).toBe(-2_147_483_648);
  });

  test("int32 round-trip with max value", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, 2_147_483_647, "int32");
    expect(readFromBuffer(buf, 0, "int32")).toBe(2_147_483_647);
  });

  test("uint32 round-trip with typical value", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, 3_000_000_000, "uint32");
    expect(buf.toString("hex")).toBe("b2d05e00");
    expect(readFromBuffer(buf, 0, "uint32")).toBe(3_000_000_000);
  });

  test("uint32 round-trip with zero", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, 0, "uint32");
    expect(readFromBuffer(buf, 0, "uint32")).toBe(0);
  });

  test("uint32 round-trip with max value", () => {
    const buf = Buffer.alloc(4);
    writeToBuffer(buf, 0, 4_294_967_295, "uint32");
    expect(readFromBuffer(buf, 0, "uint32")).toBe(4_294_967_295);
  });

  test("uint16 round-trip with typical value", () => {
    const buf = Buffer.alloc(2);
    writeToBuffer(buf, 0, 50000, "uint16");
    expect(buf.toString("hex")).toBe("c350");
    expect(readFromBuffer(buf, 0, "uint16")).toBe(50000);
  });

  test("uint16 round-trip with zero", () => {
    const buf = Buffer.alloc(2);
    writeToBuffer(buf, 0, 0, "uint16");
    expect(readFromBuffer(buf, 0, "uint16")).toBe(0);
  });

  test("uint16 round-trip with max value", () => {
    const buf = Buffer.alloc(2);
    writeToBuffer(buf, 0, 65535, "uint16");
    expect(readFromBuffer(buf, 0, "uint16")).toBe(65535);
  });

  test("boolean encodes true as 1", () => {
    const buf = Buffer.alloc(2);
    writeToBuffer(buf, 0, true, "boolean");
    expect(buf.readUInt16BE(0)).toBe(1);
    expect(readFromBuffer(buf, 0, "boolean")).toBe(true);
  });

  test("boolean encodes false as 0", () => {
    const buf = Buffer.alloc(2);
    writeToBuffer(buf, 0, false, "boolean");
    expect(buf.readUInt16BE(0)).toBe(0);
    expect(readFromBuffer(buf, 0, "boolean")).toBe(false);
  });

  test("boolean treats any non-zero register as true", () => {
    const buf = Buffer.alloc(2);
    buf.writeUInt16BE(42, 0);
    expect(readFromBuffer(buf, 0, "boolean")).toBe(true);
  });

  test("writeToBuffer coerces string to number for numeric encodings", () => {
    const buf = Buffer.alloc(2);
    writeToBuffer(buf, 0, "123" as unknown as number, "uint16");
    expect(readFromBuffer(buf, 0, "uint16")).toBe(123);
  });

  test("multiple values at different offsets in same buffer", () => {
    const buf = Buffer.alloc(10);
    writeToBuffer(buf, 0, 3.14, "float32");
    writeToBuffer(buf, 4, 42, "uint16");
    writeToBuffer(buf, 6, -100_000, "int32");
    expect(readFromBuffer(buf, 0, "float32")).toBeCloseTo(3.14, 2);
    expect(readFromBuffer(buf, 4, "uint16")).toBe(42);
    expect(readFromBuffer(buf, 6, "int32")).toBe(-100_000);
  });
});
