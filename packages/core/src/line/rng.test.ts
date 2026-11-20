import { expect, test } from "bun:test";
import { createSeededRNG } from "../rng.ts";
import { forkAssetRng } from "./rng.ts";

test("station RNG streams derive from identity, not spawn or parent draw order", () => {
  const first = createSeededRNG(17);
  const second = createSeededRNG(17);
  const a = forkAssetRng(first, "a", true);
  forkAssetRng(second, "b", true);
  second.next();
  const same = forkAssetRng(second, "a", true);
  for (let i = 0; i < 100; i++) expect(a.next()).toBe(same.next());
  const b = forkAssetRng(first, "b", true);
  expect(a.next()).not.toBe(b.next());
});
