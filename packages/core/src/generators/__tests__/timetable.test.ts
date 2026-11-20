import { describe, expect, test } from "bun:test";
import { GeneratorConfigError } from "@miravo/shared";
import { makeCtx } from "../test-ctx.ts";
import { createTimetableGenerator } from "../timetable.ts";

describe("Timetable Generator", () => {
  const basicConfig = {
    type: "timetable" as const,
    points: [
      { time: 0, value: 20 },
      { time: 600, value: 80 },
      { time: 1800, value: 80 },
      { time: 2400, value: 30 },
    ],
    repeat: false,
    interpolation: "linear" as const,
  };

  test("returns first value before first waypoint", () => {
    const gen = createTimetableGenerator(basicConfig, "model", "member");
    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBe(20);
  });

  test("interpolates linearly between waypoints", () => {
    const gen = createTimetableGenerator(basicConfig, "model", "member");

    expect(gen.generate(makeCtx({ simulationTime: 300 }))).toBeCloseTo(50, 5);

    expect(gen.generate(makeCtx({ simulationTime: 150 }))).toBeCloseTo(35, 5);
  });

  test("holds value during flat segments", () => {
    const gen = createTimetableGenerator(basicConfig, "model", "member");

    expect(gen.generate(makeCtx({ simulationTime: 1200 }))).toBe(80);
  });

  test("holds last value after final waypoint (non-repeating)", () => {
    const gen = createTimetableGenerator(basicConfig, "model", "member");

    expect(gen.generate(makeCtx({ simulationTime: 2400 }))).toBe(30);
    expect(gen.generate(makeCtx({ simulationTime: 5000 }))).toBe(30);
  });

  test("step interpolation holds value until next waypoint", () => {
    const gen = createTimetableGenerator(
      { ...basicConfig, interpolation: "step" },
      "model",
      "member",
    );

    expect(gen.generate(makeCtx({ simulationTime: 0 }))).toBe(20);
    expect(gen.generate(makeCtx({ simulationTime: 300 }))).toBe(20);
    expect(gen.generate(makeCtx({ simulationTime: 599 }))).toBe(20);
    expect(gen.generate(makeCtx({ simulationTime: 600.001 }))).toBe(80);
  });

  test("repeating profile loops after last waypoint", () => {
    const gen = createTimetableGenerator(
      {
        type: "timetable",
        points: [
          { time: 0, value: 0 },
          { time: 100, value: 100 },
        ],
        repeat: true,
        interpolation: "linear",
      },
      "model",
      "member",
    );

    expect(gen.generate(makeCtx({ simulationTime: 50 }))).toBeCloseTo(50, 5);

    expect(gen.generate(makeCtx({ simulationTime: 150 }))).toBeCloseTo(50, 5);

    expect(gen.generate(makeCtx({ simulationTime: 250 }))).toBeCloseTo(50, 5);
  });

  test("deterministic: same time produces same output", () => {
    const gen = createTimetableGenerator(basicConfig, "model", "member");

    const v1 = gen.generate(makeCtx({ simulationTime: 300 }));
    const v2 = gen.generate(makeCtx({ simulationTime: 300 }));
    expect(v1).toBe(v2);
  });

  test("throws on non-ascending time order", () => {
    expect(() =>
      createTimetableGenerator(
        {
          type: "timetable",
          points: [
            { time: 0, value: 0 },
            { time: 50, value: 50 },
            { time: 30, value: 100 },
          ],
          repeat: false,
          interpolation: "linear",
        },
        "model",
        "member",
      ),
    ).toThrow(GeneratorConfigError);
  });

  test("two-point profile acts as simple ramp", () => {
    const gen = createTimetableGenerator(
      {
        type: "timetable",
        points: [
          { time: 0, value: 0 },
          { time: 10, value: 100 },
        ],
        repeat: false,
        interpolation: "linear",
      },
      "model",
      "member",
    );

    expect(gen.generate(makeCtx({ simulationTime: 5 }))).toBeCloseTo(50, 5);
    expect(gen.generate(makeCtx({ simulationTime: 10 }))).toBe(100);
    expect(gen.generate(makeCtx({ simulationTime: 20 }))).toBe(100);
  });
});
