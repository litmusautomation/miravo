import { describe, expect, test } from "bun:test";
import { createSeededRNG } from "../rng.ts";
import { createStateMachineGenerator } from "./state-machine.ts";
import { makeCtx } from "./test-ctx.ts";

describe("createStateMachineGenerator", () => {
  test("transition rates account for dt rather than number of evaluations", () => {
    const config = {
      type: "state-machine" as const,
      states: ["off", "on"],
      initial: "off",
      transitions: [
        { from: "off", to: "on", rate_per_hour: 120 },
        { from: "on", to: "off", rate_per_hour: 120 },
      ],
    };
    for (const dt of [0.5, 2]) {
      const generator = createStateMachineGenerator(config, "pump", "mode");
      const rng = createSeededRNG(42);
      let previous = "off";
      let transitions = 0;
      for (let time = dt; time <= 36000; time += dt) {
        const state = generator.generate(makeCtx({ simulationTime: time, dt, rng }));
        if (state !== previous) transitions++;
        previous = String(state);
      }
      // About 1200 transitions in ten hours; six sigma is less than 208.
      expect(transitions).toBeGreaterThan(950);
      expect(transitions).toBeLessThan(1410);
    }
  });

  test("high rate transitions on the very first generate() call", () => {
    const gen = createStateMachineGenerator(
      {
        type: "state-machine",
        states: ["off", "on"],
        initial: "off",
        transitions: [{ from: "off", to: "on", rate_per_hour: 1e9 }],
      },
      "pump",
      "status",
    );
    expect(gen.generate(makeCtx())).toBe("on");
  });

  test("rate_per_hour=0 never transitions across many calls", () => {
    const gen = createStateMachineGenerator(
      {
        type: "state-machine",
        states: ["off", "on"],
        initial: "off",
        transitions: [{ from: "off", to: "on", rate_per_hour: 0 }],
      },
      "pump",
      "status",
    );
    const rng = createSeededRNG(1);
    for (let i = 0; i < 100; i++) {
      expect(gen.generate(makeCtx({ rng }))).toBe("off");
    }
  });

  test("fault-gated transition only fires when activeFaults is non-empty", () => {
    const gen = createStateMachineGenerator(
      {
        type: "state-machine",
        states: ["normal", "faulted"],
        initial: "normal",
        transitions: [{ from: "normal", to: "faulted", on: "fault", rate_per_hour: 1e9 }],
      },
      "pump",
      "status",
    );
    expect(gen.generate(makeCtx({ activeFaults: new Set() }))).toBe("normal");
    expect(gen.generate(makeCtx({ activeFaults: new Set(["cavitation"]) }))).toBe("faulted");
  });

  test("closure state: current state persists and evolves across calls", () => {
    const gen = createStateMachineGenerator(
      {
        type: "state-machine",
        states: ["a", "b", "c"],
        initial: "a",
        transitions: [
          { from: "a", to: "b", rate_per_hour: 1e9 },
          { from: "b", to: "c", rate_per_hour: 1e9 },
        ],
      },
      "pump",
      "mode",
    );
    expect(gen.generate(makeCtx())).toBe("b");
    expect(gen.generate(makeCtx())).toBe("c");
    expect(gen.generate(makeCtx())).toBe("c");
  });

  test("first matching transition in definition order wins when multiple could fire", () => {
    const gen = createStateMachineGenerator(
      {
        type: "state-machine",
        states: ["a", "b", "c"],
        initial: "a",
        transitions: [
          { from: "a", to: "b", rate_per_hour: 1e9 },
          { from: "a", to: "c", rate_per_hour: 1e9 },
        ],
      },
      "pump",
      "mode",
    );
    expect(gen.generate(makeCtx())).toBe("b");
  });
});
