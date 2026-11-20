export const PI2 = Math.PI * 2;
export const smooth = (x: number): number => x * x * (3 - 2 * x);
export const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

export function ease(cur: number, target: number, dt: number, s: number, still: boolean): number {
  return still ? target : cur + (target - cur) * (1 - Math.exp(-dt / s));
}
