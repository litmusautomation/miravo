import { describe, expect, test } from "bun:test";
import { GeneratorConfigError } from "@miravo/shared";
import { createHysteresisRelayGenerator } from "../hysteresis-relay.ts";
import { makeCtx } from "../test-ctx.ts";

describe("Hysteresis Relay Generator", () => {
  test("rising mode: turns ON above on_threshold", () => {
    const gen = createHysteresisRelayGenerator(
      {
        type: "hysteresis-relay",
        on_threshold: 80,
        off_threshold: 60,
        output_on: 1,
        output_off: 0,
        initial_state: "off",
        mode: "rising",
        input: { member: "level" },
      },
      "model",
      "member",
    );

    expect(gen.generate(makeCtx({ memberValues: new Map([["level", 50]]) }))).toBe(0);

    expect(gen.generate(makeCtx({ memberValues: new Map([["level", 70]]) }))).toBe(0);

    expect(gen.generate(makeCtx({ memberValues: new Map([["level", 85]]) }))).toBe(1);

    expect(gen.generate(makeCtx({ memberValues: new Map([["level", 70]]) }))).toBe(1);

    expect(gen.generate(makeCtx({ memberValues: new Map([["level", 55]]) }))).toBe(0);
  });

  test("falling mode: turns ON below on_threshold", () => {
    const gen = createHysteresisRelayGenerator(
      {
        type: "hysteresis-relay",
        on_threshold: 18,
        off_threshold: 22,
        output_on: "heating",
        output_off: "idle",
        initial_state: "off",
        mode: "falling",
        input: { member: "temp" },
      },
      "model",
      "member",
    );

    expect(gen.generate(makeCtx({ memberValues: new Map([["temp", 25]]) }))).toBe("idle");

    expect(gen.generate(makeCtx({ memberValues: new Map([["temp", 20]]) }))).toBe("idle");

    expect(gen.generate(makeCtx({ memberValues: new Map([["temp", 15]]) }))).toBe("heating");

    expect(gen.generate(makeCtx({ memberValues: new Map([["temp", 20]]) }))).toBe("heating");

    expect(gen.generate(makeCtx({ memberValues: new Map([["temp", 25]]) }))).toBe("idle");
  });

  test("initial_state ON works correctly", () => {
    const gen = createHysteresisRelayGenerator(
      {
        type: "hysteresis-relay",
        on_threshold: 80,
        off_threshold: 60,
        output_on: 1,
        output_off: 0,
        initial_state: "on",
        mode: "rising",
        input: { member: "level" },
      },
      "model",
      "member",
    );

    expect(gen.generate(makeCtx({ memberValues: new Map([["level", 70]]) }))).toBe(1);

    expect(gen.generate(makeCtx({ memberValues: new Map([["level", 55]]) }))).toBe(0);
  });

  test("string output values", () => {
    const gen = createHysteresisRelayGenerator(
      {
        type: "hysteresis-relay",
        on_threshold: 80,
        off_threshold: 60,
        output_on: "running",
        output_off: "stopped",
        initial_state: "off",
        mode: "rising",
        input: { member: "level" },
      },
      "model",
      "member",
    );

    expect(gen.generate(makeCtx({ memberValues: new Map([["level", 90]]) }))).toBe("running");
  });

  test("threshold validation: rising mode requires off < on", () => {
    expect(() =>
      createHysteresisRelayGenerator(
        {
          type: "hysteresis-relay",
          on_threshold: 60,
          off_threshold: 80,
          output_on: 1,
          output_off: 0,
          initial_state: "off",
          mode: "rising",
          input: { member: "x" },
        },
        "model",
        "member",
      ),
    ).toThrow(GeneratorConfigError);
  });

  test("thresholds can be resolved from parameters", () => {
    const gen = createHysteresisRelayGenerator(
      {
        type: "hysteresis-relay",
        on_threshold: "$param.low",
        off_threshold: "$param.high",
        output_on: 1,
        output_off: 0,
        initial_state: "off",
        mode: "falling",
        input: { member: "x" },
      },
      "model",
      "member",
    );

    expect(
      gen.generate(
        makeCtx({
          parameters: { low: 15, high: 85 },
          memberValues: new Map([["x", 10]]),
        }),
      ),
    ).toBe(1);
  });

  test("dynamic threshold ordering is validated at runtime", () => {
    const gen = createHysteresisRelayGenerator(
      {
        type: "hysteresis-relay",
        on_threshold: "$param.on",
        off_threshold: "$param.off",
        output_on: 1,
        output_off: 0,
        initial_state: "off",
        mode: "rising",
        input: { member: "x" },
      },
      "model",
      "member",
    );

    expect(() =>
      gen.generate(
        makeCtx({
          parameters: { on: 10, off: 20 },
          memberValues: new Map([["x", 15]]),
        }),
      ),
    ).toThrow(GeneratorConfigError);
  });

  test("threshold validation: falling mode requires on < off", () => {
    expect(() =>
      createHysteresisRelayGenerator(
        {
          type: "hysteresis-relay",
          on_threshold: 80,
          off_threshold: 60,
          output_on: 1,
          output_off: 0,
          initial_state: "off",
          mode: "falling",
          input: { member: "x" },
        },
        "model",
        "member",
      ),
    ).toThrow(GeneratorConfigError);
  });

  test("exact threshold values trigger transition", () => {
    const gen = createHysteresisRelayGenerator(
      {
        type: "hysteresis-relay",
        on_threshold: 80,
        off_threshold: 60,
        output_on: 1,
        output_off: 0,
        initial_state: "off",
        mode: "rising",
        input: { member: "x" },
      },
      "model",
      "member",
    );

    expect(gen.generate(makeCtx({ memberValues: new Map([["x", 80]]) }))).toBe(1);

    expect(gen.generate(makeCtx({ memberValues: new Map([["x", 60]]) }))).toBe(0);
  });
});
