/**
 * Transport Delay Generator — Pure dead-time delay via ring buffer.
 *
 * Output is the input value from `delay` seconds in the past: output(t) = input(t - delay).
 * Implements a ring buffer of timestamped values with linear interpolation or
 * zero-order hold for sub-tick accuracy.
 *
 * Use cases:
 * - Pipe transport delay: downstream temperature variable reads upstream value from N seconds ago
 * - Conveyor belt: discharge variable reads feed variable delayed by belt travel time
 * - Communication latency: modeling network or protocol delays in control loops
 * - Dead time in process control: common in chemical processes
 *
 * Implementation:
 * Each tick pushes the current input into a circular buffer. To produce output,
 * it looks up the value at (currentTime - delay) by finding the two bracketing
 * entries and interpolating. Entries older than (currentTime - delay) are trimmed
 * to bound memory usage.
 *
 * Interpolation modes:
 * - "linear" (default): Linear interpolation between the two bracketing samples
 * - "zoh" (zero-order hold): Returns the most recent value at or before t - delay
 *
 * Memory: bounded by delay / tick_interval entries. A 600s delay at 1s ticks
 * uses ~600 entries * 16 bytes = ~10KB.
 */
import type { Generator, GeneratorContext, TransportDelayGenerator } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";
import { createGenerator } from "./index.ts";
import { resolveParamRef } from "./param-ref.ts";
import { resolveInput } from "./resolve-input.ts";

interface BufferEntry {
  time: number;
  value: number;
}

const MAX_TRANSPORT_DELAY_BUFFER_ENTRIES = 10_000;
const BUFFER_COMPACTION_THRESHOLD = 2_048;

function createTransportDelayGenerator(
  config: TransportDelayGenerator,
  modelName = "",
  memberName = "",
): Generator {
  let initialValue = config.initial_value;
  let entries: BufferEntry[] = initialValue === undefined ? [] : [{ time: 0, value: initialValue }];
  let head = 0;

  const size = (): number => entries.length - head;
  const getAt = (index: number): BufferEntry | undefined => entries[head + index];

  const compactIfNeeded = (): void => {
    if (head < BUFFER_COMPACTION_THRESHOLD || head * 2 < entries.length) return;
    entries = entries.slice(head);
    head = 0;
  };

  const dropOldest = (count = 1): void => {
    head += count;
    compactIfNeeded();
  };

  const pushEntry = (entry: BufferEntry): void => {
    entries.push(entry);
    if (size() > MAX_TRANSPORT_DELAY_BUFFER_ENTRIES) {
      dropOldest();
    }
  };

  const subGen =
    "generator" in config.input
      ? createGenerator(config.input.generator, modelName, memberName)
      : undefined;

  return {
    type: "transport-delay",
    generate(context: GeneratorContext): number {
      const inputVal = resolveInput(config.input, context, subGen, { modelName, memberName });
      const delay = resolveParamRef(config.delay, context.parameters, modelName);
      if (delay < 0) {
        throw new GeneratorConfigError(
          memberName,
          modelName,
          `Transport delay must be non-negative. Resolved delay is ${delay}.`,
          "Set delay to a non-negative number or parameter reference.",
        );
      }

      if (initialValue === undefined) {
        initialValue = inputVal;
        entries.push({ time: 0, value: inputVal });
      }

      pushEntry({ time: context.simulationTime, value: inputVal });

      if (delay === 0) return inputVal;

      const targetTime = context.simulationTime - delay;

      if (targetTime <= 0) return initialValue;

      while (size() > 2) {
        const secondEntry = getAt(1);
        if (!secondEntry || secondEntry.time > targetTime) break;
        dropOldest();
      }

      let lo = 0;
      for (let i = 1; i < size(); i++) {
        const entry = getAt(i);
        if (!entry) break;
        if (entry.time <= targetTime) {
          lo = i;
        } else {
          break;
        }
      }

      const entry0 = getAt(lo);
      if (!entry0) return initialValue;

      if (config.interpolation === "zoh") {
        return entry0.value;
      }

      const hi = lo + 1;
      if (hi >= size()) return entry0.value;

      const entry1 = getAt(hi);
      if (!entry1) return entry0.value;
      const span = entry1.time - entry0.time;
      if (span <= 0) return entry0.value;

      const fraction = (targetTime - entry0.time) / span;
      return entry0.value + fraction * (entry1.value - entry0.value);
    },
  };
}

export { createTransportDelayGenerator };
