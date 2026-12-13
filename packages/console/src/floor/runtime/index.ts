import { $$, assetAt as hitTest, RUNTIME_NODE, setAttr } from "./dom";
import { createIntro } from "./intro";
import type { FloorScene } from "./scene";
import type { AssetStatus } from "./status";
import { createView, type FloorView } from "./view";

export type { AssetStatus, Lamp } from "./status";
export type { FloorView } from "./view";

interface Frame {
  readonly dt: number;
  readonly sdt: number;
  readonly t: number;
  readonly still: boolean;
  readonly introDone: boolean;
}

export interface Composition {
  data(lampTest: boolean): void;
  draw(frame: Frame): void;
  resync(): void;
  status(assetId: string): AssetStatus;
  readonly debug?: object;
}

export type Compose<Ids> = (scene: FloorScene<Ids>) => Composition;

export interface FloorRuntime {
  start(): void;
  stop(): void;
  resync(): void;
  dispose(): void;
  readonly view: FloorView;
  assetAt(clientX: number, clientY: number): string | null;
  status(assetId: string): AssetStatus;
}

type FloorDebugHandle = { readonly view: FloorView } & Readonly<Record<string, unknown>>;

const handles = new WeakMap<FloorRuntime, FloorDebugHandle>();

export function debugHandle(runtime: FloorRuntime): FloorDebugHandle | null {
  return import.meta.env.DEV ? (handles.get(runtime) ?? null) : null;
}

const DATA_EVERY_MS = 250;
const PAUSE_SETTLE_S = 2;

export function createFloorRuntime<Ids>(
  scene: FloorScene<Ids>,
  compose: Compose<Ids>,
): FloorRuntime {
  const { svg, feed } = scene;
  const intro = createIntro(scene, performance.now());
  const parts = compose(scene);
  const assetAt = (x: number, y: number): string | null => hitTest(svg, x, y);
  const view = createView(svg, scene.size, { reducedMotion: scene.reducedMotion, assetAt });

  let running = false;
  let raf = 0;
  let last = 0;
  let dataAt = 0;
  let clock = 0;
  let pausedFor = 0;

  function frame(now: number): void {
    raf = 0;
    const dt = last ? Math.min((now - last) / 1000, 1 / 20) : 1 / 60;
    last = now;
    intro.draw(now);
    if (now - dataAt > DATA_EVERY_MS) {
      parts.data(intro.lampTest());
      dataAt = now;
    }
    const paused = feed.engineState() === "paused";
    const sdt = paused ? 0 : dt;
    clock += sdt;
    pausedFor = paused ? pausedFor + dt : 0;
    setAttr(svg, "data-frozen", paused ? "" : null);
    if (!intro.done() || pausedFor < PAUSE_SETTLE_S)
      parts.draw({ dt, sdt, t: clock, still: scene.reducedMotion(), introDone: intro.done() });
    view.step(dt);
    if (running) raf = requestAnimationFrame(frame);
  }

  // A hidden tab stops painting. Coming back does not resync by itself: embedded panes flip visibility
  // several times a second, and wiping the parts in flight each time empties the floor. A real absence
  // shows up as a station count jump, which the line sim resyncs on.
  const onVisibility = (): void => {
    if (document.hidden) {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      return;
    }
    last = 0;
    if (running && !raf) raf = requestAnimationFrame(frame);
  };
  document.addEventListener("visibilitychange", onVisibility);

  function stop(): void {
    running = false;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  }

  const runtime: FloorRuntime = {
    start() {
      if (running) return;
      running = true;
      last = 0;
      if (!document.hidden) raf = requestAnimationFrame(frame);
    },
    stop,
    resync: parts.resync,
    dispose() {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
      view.dispose();
      for (const node of $$(svg, `[${RUNTIME_NODE}]`)) node.remove();
    },
    view,
    assetAt,
    status: parts.status,
  };
  if (import.meta.env.DEV) handles.set(runtime, { ...parts.debug, view });
  return runtime;
}
