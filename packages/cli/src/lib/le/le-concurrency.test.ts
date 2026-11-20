import { describe, expect, test } from "bun:test";
import { MiravoError } from "@miravo/shared";
import { formatThrownError, pMap } from "./le-concurrency.ts";

describe("pMap", () => {
  test("returns empty array for empty input", async () => {
    const results = await pMap([], async (x) => x, { concurrency: 5 });
    expect(results).toEqual([]);
  });

  test("returns results in original order", async () => {
    const items = [3, 1, 2];
    const results = await pMap(
      items,
      async (x) => {
        await Bun.sleep(x * 10);
        return x * 10;
      },
      { concurrency: 3 },
    );
    expect(results).toEqual([30, 10, 20]);
  });

  test("respects concurrency limit", async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({ length: 10 }, (_, i) => i);

    await pMap(
      items,
      async () => {
        active++;
        peak = Math.max(peak, active);
        await Bun.sleep(20);
        active--;
      },
      { concurrency: 3 },
    );

    expect(peak).toBe(3);
  });

  test("concurrency=1 runs sequentially", async () => {
    const order: number[] = [];
    const items = [1, 2, 3];

    await pMap(
      items,
      async (x) => {
        order.push(x);
        await Bun.sleep(5);
      },
      { concurrency: 1 },
    );

    expect(order).toEqual([1, 2, 3]);
  });

  test("stopOnError: true stops launching after first error", async () => {
    let launched = 0;
    const items = Array.from({ length: 10 }, (_, i) => i);

    await expect(
      pMap(
        items,
        async (x) => {
          launched++;
          await Bun.sleep(5);
          if (x === 1) throw new Error("fail at 1");
        },
        { concurrency: 2, stopOnError: true },
      ),
    ).rejects.toThrow("fail at 1");

    expect(launched).toBeLessThanOrEqual(6);
  });

  test("stopOnError: true rejects with the first error chronologically", async () => {
    const items = [0, 1, 2];

    await expect(
      pMap(
        items,
        async (x) => {
          await Bun.sleep(x * 10);
          throw new Error(`fail-${x}`);
        },
        { concurrency: 3, stopOnError: true },
      ),
    ).rejects.toThrow("fail-0");
  });

  test("default (best-effort) continues all items and rejects with AggregateError", async () => {
    const completed: number[] = [];
    const items = [0, 1, 2, 3, 4];

    await expect(
      pMap(
        items,
        async (x) => {
          await Bun.sleep(5);
          if (x === 1 || x === 3) throw new Error(`fail-${x}`);
          completed.push(x);
        },
        { concurrency: 2 },
      ),
    ).rejects.toThrow("2 item(s) failed");

    expect(completed.sort()).toEqual([0, 2, 4]);
  });

  test("default (best-effort) AggregateError contains all individual errors", async () => {
    const items = [0, 1, 2];

    try {
      await pMap(
        items,
        async (x) => {
          await Bun.sleep(5);
          if (x === 0 || x === 2) throw new Error(`fail-${x}`);
        },
        { concurrency: 3 },
      );
      expect.unreachable("should have thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(AggregateError);
      const agg = err as AggregateError;
      expect(agg.errors).toHaveLength(2);
      const messages = agg.errors.map((e: Error) => e.message).sort();
      expect(messages).toEqual(["fail-0", "fail-2"]);
    }
  });

  test("passes index to callback", async () => {
    const indices: number[] = [];
    await pMap(["a", "b", "c"], async (_, i) => indices.push(i), { concurrency: 2 });
    expect(indices.sort()).toEqual([0, 1, 2]);
  });

  test("rejects after abort instead of returning partial results", async () => {
    const ac = new AbortController();
    const seen: number[] = [];

    await expect(
      pMap(
        [0, 1, 2, 3],
        async (item) => {
          seen.push(item);
          if (item === 0) ac.abort();
          return item;
        },
        { concurrency: 1, signal: ac.signal },
      ),
    ).rejects.toThrow(MiravoError);

    expect(seen).toEqual([0]);
  });
});

describe("formatThrownError", () => {
  test("expands AggregateError to underlying messages", () => {
    const agg = new AggregateError(
      [new Error("LE GraphQL: PKI"), new Error("timeout")],
      "2 item(s) failed",
    );
    const out = formatThrownError(agg);
    expect(out).toContain("LE GraphQL: PKI");
    expect(out).toContain("timeout");
    expect(out).not.toBe("2 item(s) failed");
  });

  test("passes through normal Error", () => {
    expect(formatThrownError(new Error("plain"))).toBe("plain");
  });
});
