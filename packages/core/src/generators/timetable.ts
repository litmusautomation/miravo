/**
 * TimeTable Profile Generator — Piecewise interpolation over waypoints.
 *
 * Defines arbitrary operating profiles via a list of (time, value) waypoints
 * with linear or step interpolation between them. This is the go-to generator
 * for non-periodic, time-varying setpoints and schedules.
 *
 * Use cases:
 * - Batch recipes: heat-up → soak → cool-down temperature profiles
 * - Daily production schedules: shift changes, peak hours, overnight shutdown
 * - Commissioning sequences: staged ramp-up over hours or days
 * - Test patterns: arbitrary step/ramp combinations for integration testing
 *
 * Interpolation modes:
 * - "linear" (default): Smooth linear interpolation between waypoints
 * - "step": Zero-order hold — holds value_i until time_{i+1}, then jumps
 *
 * If `repeat: true`, the profile loops with period = last_time - first_time.
 * Points must be in strictly ascending time order (validated at runtime).
 *
 * Before the first waypoint, holds the first value. After the last waypoint
 * (when not repeating), holds the last value.
 */
import type { Generator, GeneratorContext, TimetableGenerator } from "@miravo/shared";
import { GeneratorConfigError } from "@miravo/shared";

function createTimetableGenerator(
  config: TimetableGenerator,
  modelName: string,
  memberName: string,
): Generator {
  const { points } = config;
  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];

  if (!firstPoint || !lastPoint) {
    throw new GeneratorConfigError(
      memberName,
      modelName,
      "Timetable generator requires at least two points.",
      "Add at least two points under `generator.points`.",
    );
  }

  for (let i = 1; i < points.length; i++) {
    const current = points[i];
    const previous = points[i - 1];
    if (!current || !previous) continue;
    if (current.time <= previous.time) {
      throw new GeneratorConfigError(
        memberName,
        modelName,
        `Timetable points must be in strictly ascending time order. Point ${i} (t=${current.time}) is not after point ${i - 1} (t=${previous.time}).`,
        "Reorder the points array so that each time value is greater than the previous one.",
      );
    }
  }

  const firstTime = firstPoint.time;
  const lastTime = lastPoint.time;
  const period = lastTime - firstTime;

  return {
    type: "timetable",
    generate(context: GeneratorContext): number {
      let t = context.simulationTime;

      if (t <= firstTime) return firstPoint.value;

      if (t >= lastTime) {
        if (config.repeat && period > 0) {
          t = firstTime + ((t - firstTime) % period);
        } else {
          return lastPoint.value;
        }
      }

      let lo = 0;
      let hi = points.length - 1;
      while (lo < hi - 1) {
        const mid = (lo + hi) >>> 1;
        const midPoint = points[mid];
        if (!midPoint) break;
        if (midPoint.time <= t) {
          lo = mid;
        } else {
          hi = mid;
        }
      }

      const p0 = points[lo];
      const p1 = points[hi];
      if (!p0 || !p1) return lastPoint.value;

      if (config.interpolation === "step") {
        return p0.value;
      }

      const fraction = (t - p0.time) / (p1.time - p0.time);
      return p0.value + fraction * (p1.value - p0.value);
    },
  };
}

export { createTimetableGenerator };
