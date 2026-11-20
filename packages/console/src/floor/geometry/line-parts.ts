import type { Kit } from "../kit/kit";
import { tubePieces, tubeSvg } from "../kit/tube";
import type { Tone, Vec3 } from "../kit/types";

/** A filleted tube along `pts`, tagged with the medium it carries (`data-medium`). */
export function tube(
  K: Kit,
  pts: readonly Vec3[],
  r: number,
  tone: Tone = "mid",
  bend = 3,
  medium = "",
  caps: boolean | readonly [boolean, boolean] = true,
): string {
  const path = K.G.fillet(pts, bend, 12, { P: K.P, tube: r });
  const pieces = tubePieces(path, r, K.P, { maxLength: 400, caps });
  return `<g class="sf-pipe" data-medium="${medium}">${pieces.map((p) => tubeSvg(p, { tone })).join("")}</g>`;
}

export function faceRect(
  K: Kit,
  y: number,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  cls: string,
  attrs = "",
): string {
  return `<g transform="${K.front(y)}"><path class="${cls}" ${attrs} d="M${x0} ${-z1}H${x1}V${-z0}H${x0}Z"/></g>`;
}

export function estop(K: Kit, x: number, y: number, z: number): string {
  const { cyl } = K;
  return `<g class="sf-yellow">${cyl(x, y, 2.4, z, 0.8, { tone: "mid" }, 20)}</g><g class="sf-red">${cyl(x, y, 1.3, z + 0.8, 1, { tone: "mid" }, 14)}${cyl(x, y, 1.9, z + 1.8, 1.2, { tone: "mid" }, 18)}</g>`;
}
