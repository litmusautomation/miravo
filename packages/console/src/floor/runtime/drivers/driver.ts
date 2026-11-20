import type { Vec3 } from "@/floor/kit/types";
import { nums } from "../dom";
import type { FloorScene } from "../scene";

export interface MachineDriver {
  draw(dt: number, t: number, enabled: boolean): void;
  bar(assetId: string): number | undefined;
}

export function assetOf(el: Element): string {
  return el.closest<SVGElement>("[data-asset]")?.dataset.asset ?? "";
}

export function vec3(s: string | undefined): Vec3 {
  const [x = 0, y = 0, z = 0] = nums(s);
  return [x, y, z];
}

export type DriverScene = Pick<FloorScene, "svg" | "P" | "feed" | "reducedMotion">;
