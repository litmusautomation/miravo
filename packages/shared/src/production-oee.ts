export interface ProductionSignals {
  readonly time_running_s: number;
  readonly scheduled_time_s: number;
  readonly good_count: number;
  readonly scrap_count: number;
  readonly ideal_cycle_time: number;
}
/** Unclipped ratios: performance > 1 can reveal bad source data or mixed runs. */
export function calculateOEE(s: ProductionSignals): {
  availability: number;
  performance: number;
  quality: number;
  oee: number;
} {
  const total = s.good_count + s.scrap_count;
  const availability = s.scheduled_time_s > 0 ? s.time_running_s / s.scheduled_time_s : 0;
  const performance = s.time_running_s > 0 ? (total * s.ideal_cycle_time) / s.time_running_s : 0;
  const quality = total > 0 ? s.good_count / total : 0;
  return { availability, performance, quality, oee: availability * performance * quality };
}
