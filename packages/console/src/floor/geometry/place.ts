import { iso } from "../kit/iso";
import type { Projection, Vec3 } from "../kit/types";

export function placeMachine(P: Projection, from: Vec3, to: Vec3, scale = 1): string {
  const [fx, fy] = iso(from, P);
  const [tx, ty] = iso(to, P);
  const f = (v: number): string => (Math.round(v * 1000) / 1000).toString();
  return `translate(${f(tx - scale * fx)} ${f(ty - scale * fy)}) scale(${f(scale)})`;
}
