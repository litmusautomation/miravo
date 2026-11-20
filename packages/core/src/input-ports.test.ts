import { describe, expect, test } from "bun:test";
import type { AssetModel, InputBinding } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import { Scheduler } from "./scheduler.ts";
import { createCoreStack } from "./test-fixtures.ts";

const SOURCE_MODEL: AssetModel = {
  schema_version: "2",
  model: { name: "source" },
  members: {
    level: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: {
        type: "ramp",
        start_value: 0,
        rate: 1,
        duration: 100000,
        start_time: 0,
        min: null,
        max: null,
      },
    },
  },
};

const READER_MODEL: AssetModel = {
  schema_version: "2",
  model: { name: "reader" },
  inputs: { feed: { default: -1 } },
  members: {
    echo: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: {
        type: "weighted-sum",
        bias: 0,
        terms: [{ weight: 1, input: { port: "feed" } }],
        min: null,
        max: null,
      },
    },
  },
};

const LOOP_MODEL: AssetModel = {
  schema_version: "2",
  model: { name: "loop" },
  inputs: { upstream: { default: 1 } },
  members: {
    out: {
      kind: "variable",
      data_type: "Double",
      access: "read",
      generator: {
        type: "weighted-sum",
        bias: 1,
        terms: [
          { weight: 0.5, input: { port: "upstream" } },
          { weight: 1, input: { generator: { type: "noise", center: 0, stddev: 0.01 } } },
        ],
        min: null,
        max: null,
      },
    },
  },
};

const FROM_SOURCE: Readonly<Record<string, InputBinding>> = {
  feed: { asset: "src", member: "level" },
};

interface Stack {
  readonly stack: ReturnType<typeof createCoreStack> & { readonly scheduler: Scheduler };
  readonly read: (id: string, member: string) => number;
  readonly errors: unknown[];
}

function createStack(timeMultiplier = 1, seed = 42): Stack {
  const core = createCoreStack(seed);
  const scheduler = new Scheduler(
    { tickIntervalMs: 1000, timeMultiplier },
    core.runtime,
    core.graph,
    core.lifecycle,
    core.faults,
    core.bus,
  );
  const stack = { ...core, scheduler };
  const errors: unknown[] = [];
  stack.bus.on("engine:error", (evt) => errors.push(evt.error));
  for (const model of [SOURCE_MODEL, READER_MODEL, LOOP_MODEL]) stack.runtime.registerModel(model);
  const read = (id: string, member: string): number => {
    const value = stack.graph.getNode(id)?.members.get(member)?.value;
    if (typeof value !== "number") throw new Error(`${id}.${member} is not numeric: ${value}`);
    return value;
  };
  return { stack, read, errors };
}

function trace(s: Stack, id: string, member: string, ticks: number): number[] {
  const values: number[] = [];
  for (let i = 0; i < ticks; i++) {
    s.stack.scheduler.tick();
    values.push(s.read(id, member));
  }
  return values;
}

describe("cross-asset input ports", () => {
  test("bound port reads the source from exactly one substep earlier, its bootstrapped value on the first", () => {
    const s = createStack();
    s.stack.runtime.spawn("source", 1, { assetName: "src" });
    s.stack.runtime.spawn("reader", 1, { assetName: "rd", inputBindings: FROM_SOURCE });

    expect(trace(s, "rd", "echo", 5)).toEqual([0, 1, 2, 3, 4]);
    expect(s.read("src", "level")).toBe(5);
    expect(s.errors).toEqual([]);
  });

  test("with several substeps per tick the lag is one substep, not one tick", () => {
    const s = createStack(4);
    s.stack.runtime.spawn("source", 1, { assetName: "src" });
    s.stack.runtime.spawn("reader", 1, { assetName: "rd", inputBindings: FROM_SOURCE });

    const echo = trace(s, "rd", "echo", 3);
    expect(echo).toEqual([3, 7, 11]);
    expect(s.read("src", "level")).toBe(12);
  });

  test("result does not depend on which asset the scheduler evaluates first", () => {
    const sourceFirst = createStack();
    sourceFirst.stack.runtime.spawn("source", 1, { assetName: "src" });
    sourceFirst.stack.runtime.spawn("reader", 1, { assetName: "rd", inputBindings: FROM_SOURCE });
    const readerFirst = createStack();
    readerFirst.stack.runtime.spawn("reader", 1, { assetName: "rd", inputBindings: FROM_SOURCE });
    readerFirst.stack.runtime.spawn("source", 1, { assetName: "src" });

    const a = trace(sourceFirst, "rd", "echo", 6);
    const b = trace(readerFirst, "rd", "echo", 6);
    expect(b).toEqual(a);
    expect(a).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test("unbound port reads its default every tick", () => {
    const s = createStack();
    s.stack.runtime.spawn("source", 1, { assetName: "src" });
    s.stack.runtime.spawn("reader", 1, { assetName: "rd" });

    expect(trace(s, "rd", "echo", 4)).toEqual([-1, -1, -1, -1]);
  });

  test("removing the source falls back to the default without errors", () => {
    const s = createStack();
    s.stack.runtime.spawn("source", 1, { assetName: "src" });
    s.stack.runtime.spawn("reader", 1, { assetName: "rd", inputBindings: FROM_SOURCE });

    expect(trace(s, "rd", "echo", 4)).toEqual([0, 1, 2, 3]);
    s.stack.runtime.remove("src");
    expect(trace(s, "rd", "echo", 3)).toEqual([-1, -1, -1]);
    expect(s.errors).toEqual([]);
  });

  test("a binding to a missing member or asset reads the default", () => {
    const s = createStack();
    s.stack.runtime.spawn("source", 1, { assetName: "src" });
    s.stack.runtime.spawn("reader", 1, {
      assetName: "no-member",
      inputBindings: { feed: { asset: "src", member: "nope" } },
    });
    s.stack.runtime.spawn("reader", 1, {
      assetName: "no-asset",
      inputBindings: { feed: { asset: "ghost", member: "level" } },
    });

    s.stack.scheduler.tick();
    s.stack.scheduler.tick();
    expect(s.read("no-member", "echo")).toBe(-1);
    expect(s.read("no-asset", "echo")).toBe(-1);
  });

  test("a two-asset cycle and a self-binding run with one-substep feedback, identical for a seed", () => {
    const run = (seed: number): { a: number[]; b: number[]; self: number[] } => {
      const s = createStack(1, seed);
      s.stack.runtime.spawn("loop", 1, {
        assetName: "a",
        inputBindings: { upstream: { asset: "b", member: "out" } },
      });
      s.stack.runtime.spawn("loop", 1, {
        assetName: "b",
        inputBindings: { upstream: { asset: "a", member: "out" } },
      });
      s.stack.runtime.spawn("loop", 1, {
        assetName: "self",
        inputBindings: { upstream: { asset: "self", member: "out" } },
      });
      const a: number[] = [];
      const b: number[] = [];
      const self: number[] = [];
      for (let i = 0; i < 8; i++) {
        s.stack.scheduler.tick();
        a.push(s.read("a", "out"));
        b.push(s.read("b", "out"));
        self.push(s.read("self", "out"));
      }
      expect(s.errors).toEqual([]);
      return { a, b, self };
    };

    const first = run(7);
    expect(run(7)).toEqual(first);
    expect(run(8).a).not.toEqual(first.a);
    for (let k = 1; k < 8; k++) {
      expect(Math.abs((first.a[k] ?? 0) - (1 + 0.5 * (first.b[k - 1] ?? 0)))).toBeLessThan(0.06);
      expect(Math.abs((first.b[k] ?? 0) - (1 + 0.5 * (first.a[k - 1] ?? 0)))).toBeLessThan(0.06);
      expect(Math.abs((first.self[k] ?? 0) - (1 + 0.5 * (first.self[k - 1] ?? 0)))).toBeLessThan(
        0.06,
      );
    }
    for (const series of [first.a, first.b, first.self]) expect(series[7]).toBeCloseTo(2, 1);
  });

  test("spawning with a binding to an undeclared port fails with the declared ports listed", () => {
    const s = createStack();
    const spawn = (): unknown =>
      s.stack.runtime.spawn("reader", 1, {
        inputBindings: { bogus: { asset: "src", member: "level" } },
      });

    expect(spawn).toThrow(/unknown port "bogus"/);
    try {
      spawn();
    } catch (err) {
      expect(err).toBeInstanceOf(MiravoError);
      expect((err as MiravoError).fix).toContain("feed");
    }
    expect(s.stack.graph.size).toBe(0);
  });

  test("restored assets keep their bindings", () => {
    const s = createStack();
    s.stack.runtime.spawn("source", 1, { assetName: "src" });
    s.stack.runtime.restoreAsset({
      id: "rd",
      model: "reader",
      browsePath: ["rd"],
      parameters: {},
      lifecycleStage: "new",
      operatingHours: 0,
      activeFaults: [],
      observationState: {},
      faultState: {},
      inputBindings: FROM_SOURCE,
    });

    expect(trace(s, "rd", "echo", 3)).toEqual([0, 1, 2]);
  });
});
