export type Vec2 = readonly [number, number];
export type Vec3 = readonly [number, number, number];

export interface Plan {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly d: number;
  readonly r: number;
}

export interface Projection {
  readonly origin: Vec2;
  readonly scale: number;
  readonly azimuth?: number;
  readonly elevation?: number;
}

export interface FittedProjection extends Projection {
  readonly azimuth: number;
  readonly elevation: number;
}

export interface Camera {
  readonly sinA: number;
  readonly cosA: number;
  readonly sinE: number;
  readonly cosE: number;
  readonly k: number;
}

export interface SolidPaths {
  readonly fill: string;
  readonly outline: string;
  readonly crease: string;
  readonly top: string;
  readonly shades: readonly string[];
  readonly bevel?: string | undefined;
  readonly seamless?: boolean;
}

export type Tone = "hi" | "mid" | "lo" | "faint";
export type LineTone = Tone | "lit" | "red" | "green" | "blue";

export interface SolidStyle {
  readonly tone?: Tone;
  readonly crease?: Tone | "none";
  readonly halo?: boolean;
  readonly lit?: boolean;
  readonly flat?: boolean;
  readonly className?: string;
  readonly inner?: string;
}

export interface LineStyle {
  readonly tone?: LineTone;
  readonly dotted?: boolean;
  readonly dashed?: boolean;
  readonly flow?: boolean;
  readonly className?: string;
  readonly free?: boolean | "start" | "end";
}

export interface DotStyle {
  readonly size?: number;
  readonly tone?: Tone;
  readonly pulse?: boolean;
}

export interface Faded {
  readonly d: string;
  readonly alpha: number;
}

export interface Ticks {
  readonly minor: string;
  readonly major: string;
}

export interface Frame {
  readonly o: Vec3;
  readonly a: Vec3;
  readonly u: Vec3;
  readonly v: Vec3;
}

export interface RobotSpec {
  readonly id: string;
  readonly pack?: boolean;
  readonly vacuum?: boolean;
  readonly base: readonly [number, number];
  readonly shoulder: number;
  readonly L1: number;
  readonly L2: number;
  readonly tool: number;
  readonly pick: Vec3;
  readonly place?: Vec3;
  readonly home: Vec3;
  readonly part: Vec3;
  readonly nestSel?: string;
  readonly tuck: number;
  readonly late?: number;
}
