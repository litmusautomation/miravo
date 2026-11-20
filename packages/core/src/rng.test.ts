import { describe, expect, test } from "bun:test";
import { MiravoError } from "@miravo/shared";
import { createSeededRNG } from "./rng.ts";

describe("createSeededRNG", () => {
  test("determinism: seed=42 produces identical 100-value sequence on two runs", () => {
    const rng1 = createSeededRNG(42);
    const rng2 = createSeededRNG(42);

    const seq1: number[] = [];
    const seq2: number[] = [];
    for (let i = 0; i < 100; i++) {
      seq1.push(rng1.next());
      seq2.push(rng2.next());
    }

    expect(seq1).toEqual(seq2);
  });

  test("different seed produces different sequence", () => {
    const rng42 = createSeededRNG(42);
    const rng99 = createSeededRNG(99);

    const seq42: number[] = [];
    const seq99: number[] = [];
    for (let i = 0; i < 100; i++) {
      seq42.push(rng42.next());
      seq99.push(rng99.next());
    }

    expect(seq42).not.toEqual(seq99);
  });

  test("next() returns values in [0, 1)", () => {
    const rng = createSeededRNG(42);
    for (let i = 0; i < 1000; i++) {
      const val = rng.next();
      expect(val).toBeGreaterThanOrEqual(0);
      expect(val).toBeLessThan(1);
    }
  });

  test("fork produces deterministic child RNG", () => {
    const parent1 = createSeededRNG(42);
    const parent2 = createSeededRNG(42);

    const child1 = parent1.fork("pump-001");
    const child2 = parent2.fork("pump-001");

    const seq1: number[] = [];
    const seq2: number[] = [];
    for (let i = 0; i < 50; i++) {
      seq1.push(child1.next());
      seq2.push(child2.next());
    }

    expect(seq1).toEqual(seq2);
  });

  test("nextInt throws MiravoError when max < min", () => {
    const rng = createSeededRNG(42);
    expect(() => rng.nextInt(10, 5)).toThrow(MiravoError);
  });

  test("nextInt returns values within [min, max] inclusive", () => {
    const rng = createSeededRNG(42);
    const min = 3;
    const max = 7;

    const values = new Set<number>();
    for (let i = 0; i < 500; i++) {
      const v = rng.nextInt(min, max);
      expect(v).toBeGreaterThanOrEqual(min);
      expect(v).toBeLessThanOrEqual(max);
      expect(Number.isInteger(v)).toBe(true);
      values.add(v);
    }

    expect(values.size).toBe(5);
  });

  test("nextGaussian distribution has correct mean and stddev", () => {
    const rng = createSeededRNG(42);
    const mean = 100;
    const stddev = 15;
    const n = 5000;

    let sum = 0;
    let sumSq = 0;
    for (let i = 0; i < n; i++) {
      const v = rng.nextGaussian(mean, stddev);
      sum += v;
      sumSq += v * v;
    }

    const sampleMean = sum / n;
    const sampleVariance = sumSq / n - sampleMean * sampleMean;
    const sampleStddev = Math.sqrt(sampleVariance);

    expect(sampleMean).toBeGreaterThan(mean - 2);
    expect(sampleMean).toBeLessThan(mean + 2);
    expect(sampleStddev).toBeGreaterThan(stddev - 3);
    expect(sampleStddev).toBeLessThan(stddev + 3);
  });

  test("fork() produces independent streams (no two children share the same sequence)", () => {
    const parent = createSeededRNG(42);
    const children = Array.from({ length: 10 }, (_, i) => parent.fork(`child-${i}`));

    const sequences = children.map((child) => {
      const seq: number[] = [];
      for (let j = 0; j < 100; j++) seq.push(child.next());
      return seq;
    });

    for (const [i, seqI] of sequences.entries()) {
      for (const [j, seqJ] of sequences.entries()) {
        if (j <= i) continue;
        const identical = seqI.every((v, k) => v === seqJ[k]);
        expect(identical).toBe(false);
      }
    }
  });

  test("fork() child sequence is independent of parent's subsequent draws", () => {
    const parent = createSeededRNG(42);
    const child = parent.fork("child");

    for (let i = 0; i < 1000; i++) parent.next();

    const parent2 = createSeededRNG(42);
    const child2 = parent2.fork("child");

    for (let i = 0; i < 50; i++) {
      expect(child.next()).toBe(child2.next());
    }
  });
});
