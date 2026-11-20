import type { Flow } from "@/floor/geometry/pipes";
import type { Projection } from "@/floor/kit/types";
import type { FloorFeed } from "./feed";

export interface FloorScene<Ids = unknown> {
  readonly svg: SVGSVGElement;
  readonly size: { readonly width: number; readonly height: number };
  readonly P: Projection;
  readonly feed: FloorFeed;
  readonly flows: readonly Flow[];
  readonly ids: Ids;
  reducedMotion(): boolean;
}
