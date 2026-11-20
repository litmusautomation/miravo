import type { SeededRNG } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";

/**
 * MurmurHash-inspired string hash. Produces a well-distributed 32-bit unsigned
 * integer from a string input. Used to derive deterministic child RNG seeds
 * from asset ID strings (e.g., "pump-001").
 *
 * 0x5bd1e995 is a mixing constant from MurmurHash2. The xor-shift-multiply
 * pattern ensures each character influences all output bits.
 */
function hashString(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 0x5bd1e995);
    h ^= h >>> 15;
  }
  return h >>> 0;
}

/**
 * splitmix32: a simple 32-bit state PRNG used only for seed expansion.
 * Turns a single seed into a stream of well-distributed 32-bit words.
 * We call it 4 times to initialize xoshiro128**'s 4-word state.
 *
 * The algorithm advances state by the golden ratio fractional part (0x9e3779b9),
 * then applies 3 rounds of xor-shift-multiply mixing to produce output.
 * Constants 0x85ebca6b and 0xc2b2ae35 are from splitmix32 by Sebastiano Vigna.
 */
function splitmix32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };
}

/**
 * Creates a seeded random number generator using the xoshiro128** algorithm.
 * State is initialized via splitmix32 expansion from the given seed.
 * Includes a zero-state guard: if splitmix32 produces all-zero state, s0 is
 * set to a non-zero constant to prevent degenerate output.
 *
 * All methods are deterministic: same seed produces identical sequences.
 *
 * @param seed - Integer seed value. Converted to unsigned 32-bit internally.
 * @returns SeededRNG with next() in [0,1), nextInt() for integer ranges,
 *   nextGaussian() via Box-Muller transform, and fork() for child RNGs.
 */
const checkpoints = new WeakMap<SeededRNG, () => () => void>();

export function checkpointRNG(rng: SeededRNG): () => void {
  const capture = checkpoints.get(rng);
  if (!capture) throw new Error("Runtime transactions require a Miravo seeded RNG.");
  return capture();
}

function createSeededRNG(seed: number): SeededRNG {
  const sm = splitmix32(seed);
  let s0 = sm();
  let s1 = sm();
  let s2 = sm();
  let s3 = sm();

  // Guard against all-zero state (xoshiro128** degenerates to all zeros)
  if ((s0 | s1 | s2 | s3) === 0) {
    s0 = 0x9e3779b9;
  }

  /**
   * xoshiro128** output function + state transition.
   *
   * Output: rotl(s1 * 5, 7) * 9  ("starstar" scrambler)
   *   - s1*5 selects an odd multiplier for mixing
   *   - rotl(..., 7) is a bitwise left rotation by 7 (prevents lower-bit bias)
   *   - *9 is a final odd-multiply scrambler
   *
   * State transition: 4-word xorshift with rotation.
   *   - The xor pattern ensures all state words influence each other
   *   - The shifts (9, 11) and rotation provide period 2^128 - 1
   *
   * Returns a float in [0, 1) by dividing the uint32 result by 2^32.
   */
  function next(): number {
    const result = Math.imul(s1, 5);
    const r = (((result << 7) | (result >>> 25)) * 9) >>> 0;

    const t = (s1 << 9) >>> 0;

    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;

    s2 = (s2 ^ t) >>> 0;
    s3 = ((s3 << 11) | (s3 >>> 21)) >>> 0;

    return r / 0x100000000;
  }

  function nextInt(min: number, max: number): number {
    if (!Number.isInteger(min) || !Number.isInteger(max) || max < min) {
      throw new MiravoError(
        `Invalid range for nextInt: min=${min}, max=${max}.`,
        "Ensure min and max are integers and min ≤ max. Example: nextInt(1, 100).",
        `nextInt(${min}, ${max})`,
      );
    }
    return min + Math.floor(next() * (max - min + 1));
  }

  /**
   * Box-Muller transform: converts two uniform randoms into a normally
   * distributed value. Produces z0 = sqrt(-2*ln(u1)) * cos(2*pi*u2).
   * The z1 pair (using sin) is discarded for simplicity.
   *
   * Guard: u1 must be > 0 because ln(0) = -Infinity. The do-while loop
   * resamples if u1 is exactly 0 (probability ~2^-32, practically never).
   */
  function nextGaussian(mean: number, stddev: number): number {
    let u1: number;
    let u2: number;
    do {
      u1 = next();
      u2 = next();
    } while (u1 === 0);
    const z0 = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    return mean + z0 * stddev;
  }

  function fork(childSeed: string): SeededRNG {
    const parentValue = next();
    const h = hashString(childSeed);
    const newSeed = ((parentValue * 0x100000000) ^ h) >>> 0;
    return createSeededRNG(newSeed);
  }

  function forkStable(childSeed: string): SeededRNG {
    return createSeededRNG((seed >>> 0) ^ hashString(childSeed));
  }

  const rng = { next, nextInt, nextGaussian, fork, forkStable };
  checkpoints.set(rng, () => {
    const saved = [s0, s1, s2, s3] as const;
    return () => {
      [s0, s1, s2, s3] = saved;
    };
  });
  return rng;
}

export { createSeededRNG };
