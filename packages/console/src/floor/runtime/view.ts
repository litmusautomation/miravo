import { $$ } from "./dom";

export const KEYS_ATTR = "data-floor-keys";

interface ViewBase {
  readonly width: number;
  readonly height: number;
}

export interface ViewChange {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly panning: boolean;
}

interface ViewOptions {
  reducedMotion?(): boolean;
  onViewChange?(change: ViewChange): void;
  assetAt?(clientX: number, clientY: number): string | null;
  keyTarget?: HTMLElement | null;
}

export interface ViewState {
  x: number;
  y: number;
  s: number;
  tx: number;
  ty: number;
  ts: number;
}

export interface FloorView {
  zoomIn(): void;
  zoomOut(): void;
  fit(): void;
  flyTo(assetId: string): void;
  zoomAt(factor: number, ux: number, uy: number): void;
  scale(): number;
  subscribe(listener: (change: ViewChange) => void): () => void;
  step(dt: number): void;
  readonly state: ViewState;
  dispose(): void;
}

const ZMAX = 6;
const STEP = 1.6;

export function createView(svg: SVGSVGElement, base: ViewBase, opts: ViewOptions = {}): FloorView {
  const FW = base.width;
  const FH = base.height;
  const stage = opts.keyTarget === undefined ? svg.parentElement : opts.keyTarget;
  const still = () => opts.reducedMotion?.() ?? false;
  let BX = 0;
  let BY = 0;
  let W0 = FW;
  let H0 = FH;
  function fitBase(): void {
    const r = svg.getBoundingClientRect();
    const a = r.width / Math.max(1, r.height);
    if (!r.width || !r.height) return;
    if (a > FW / FH) {
      W0 = FH * a;
      H0 = FH;
    } else {
      W0 = FW;
      H0 = FW / a;
    }
    BX = (FW - W0) / 2;
    BY = (FH - H0) / 2;
  }
  fitBase();
  const view: ViewState = { x: BX, y: BY, s: 1, tx: BX, ty: BY, ts: 1 };
  const listeners = new Set<(change: ViewChange) => void>();
  let panning = false;
  let lastKey = "";

  const change = (): ViewChange => ({
    scale: view.ts,
    x: view.x,
    y: view.y,
    width: W0 / view.s,
    height: H0 / view.s,
    panning,
  });
  function notify(): void {
    const c = change();
    opts.onViewChange?.(c);
    for (const l of listeners) l(c);
  }

  function clampView(v: ViewState): void {
    v.ts = Math.max(1, Math.min(ZMAX, v.ts));
    const w = W0 / v.ts;
    const h = H0 / v.ts;
    v.tx = Math.max(BX, Math.min(BX + W0 - w, v.tx));
    v.ty = Math.max(BY, Math.min(BY + H0 - h, v.ty));
  }
  function zoomAt(f: number, ux: number, uy: number): void {
    const ns = Math.max(1, Math.min(ZMAX, view.ts * f));
    view.tx = ux - ((ux - view.tx) * view.ts) / ns;
    view.ty = uy - ((uy - view.ty) * view.ts) / ns;
    view.ts = ns;
    clampView(view);
  }
  const toUser = (cx: number, cy: number): [number, number] => {
    const b = svg.getBoundingClientRect();
    return [
      view.x + ((cx - b.left) / b.width) * (W0 / view.s),
      view.y + ((cy - b.top) / b.height) * (H0 / view.s),
    ];
  };
  const centre = (): [number, number] => [view.tx + W0 / view.ts / 2, view.ty + H0 / view.ts / 2];
  const fit = (): void => {
    view.tx = BX;
    view.ty = BY;
    view.ts = 1;
  };
  function flyTo(id: string): void {
    const gs = $$(svg, `[data-asset="${id}"]`);
    if (!gs.length) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const toRoot = svg.getScreenCTM()?.inverse();
    for (const g of gs) {
      const el = g as unknown as SVGGraphicsElement;
      const bb = el.getBBox();
      if (!bb.width && !bb.height) continue;
      // getBBox is in the group's own space; utilities sit in a shifted parent, so map to the root
      const m =
        toRoot && el.getScreenCTM() ? toRoot.multiply(el.getScreenCTM() as DOMMatrix) : null;
      for (const [cx, cy] of [
        [bb.x, bb.y],
        [bb.x + bb.width, bb.y],
        [bb.x, bb.y + bb.height],
        [bb.x + bb.width, bb.y + bb.height],
      ] as const) {
        const q = m ? new DOMPoint(cx, cy).matrixTransform(m) : { x: cx, y: cy };
        x0 = Math.min(x0, q.x);
        y0 = Math.min(y0, q.y);
        x1 = Math.max(x1, q.x);
        y1 = Math.max(y1, q.y);
      }
    }
    const pad = 26;
    const w = x1 - x0 + pad * 2;
    const h = y1 - y0 + pad * 2;
    view.ts = Math.min(W0 / w, H0 / h, 4);
    view.tx = (x0 + x1) / 2 - W0 / view.ts / 2;
    view.ty = (y0 + y1) / 2 - H0 / view.ts / 2;
    clampView(view);
  }

  const ro = new ResizeObserver(() => {
    const z = view.ts;
    fitBase();
    if (z <= 1.01) {
      fit();
      view.x = BX;
      view.y = BY;
    } else clampView(view);
  });
  ro.observe(svg);

  // pinch on a trackpad arrives as ctrl+wheel; plain wheel keeps scrolling the page
  const onWheel = (e: WheelEvent): void => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const [ux, uy] = toUser(e.clientX, e.clientY);
    zoomAt(Math.exp(-e.deltaY * 0.012), ux, uy);
  };
  const touches = new Map<number, [number, number]>();
  let drag: { x: number; y: number; tx: number; ty: number; moved: boolean } | null = null;
  let pinch0: { d: number; s: number } | null = null;
  const onDown = (e: PointerEvent): void => {
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()] as [[number, number], [number, number]];
      pinch0 = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), s: view.ts };
      drag = null;
      return;
    }
    if (view.ts > 1.01) {
      drag = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false };
      svg.setPointerCapture(e.pointerId);
    }
  };
  const onMove = (e: PointerEvent): void => {
    if (touches.has(e.pointerId)) touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch0 && touches.size === 2) {
      const [a, b] = [...touches.values()] as [[number, number], [number, number]];
      const [ux, uy] = toUser((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      zoomAt((pinch0.s * Math.hypot(a[0] - b[0], a[1] - b[1])) / pinch0.d / view.ts, ux, uy);
      return;
    }
    if (!drag) return;
    const bb = svg.getBoundingClientRect();
    const k = W0 / view.s / bb.width;
    view.tx = drag.tx - (e.clientX - drag.x) * k;
    view.ty = drag.ty - (e.clientY - drag.y) * k;
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 3) {
      drag.moved = true;
      panning = true;
      stage?.setAttribute("data-panning", "");
    }
    clampView(view);
    view.x = view.tx;
    view.y = view.ty;
  };
  const onEnd = (e: PointerEvent): void => {
    touches.delete(e.pointerId);
    if (touches.size < 2) pinch0 = null;
    drag = null;
    panning = false;
    stage?.removeAttribute("data-panning");
  };
  const onDbl = (e: MouseEvent): void => {
    const id = opts.assetAt?.(e.clientX, e.clientY) ?? null;
    if (id) flyTo(id);
    else fit();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.target instanceof Element && e.target.closest("input,textarea")) return;
    if (
      e.key.startsWith("Arrow") &&
      e.target instanceof Element &&
      e.target.closest(`[${KEYS_ATTR}]`)
    )
      return;
    const [cx, cy] = centre();
    const step = 40 / view.ts;
    const map = new Map<string, () => void>([
      ["+", () => zoomAt(STEP, cx, cy)],
      ["=", () => zoomAt(STEP, cx, cy)],
      ["-", () => zoomAt(1 / STEP, cx, cy)],
      ["0", fit],
      [
        "ArrowLeft",
        () => {
          view.tx -= step;
          clampView(view);
        },
      ],
      [
        "ArrowRight",
        () => {
          view.tx += step;
          clampView(view);
        },
      ],
      [
        "ArrowUp",
        () => {
          view.ty -= step;
          clampView(view);
        },
      ],
      [
        "ArrowDown",
        () => {
          view.ty += step;
          clampView(view);
        },
      ],
    ]);
    const act = map.get(e.key);
    if (act) {
      e.preventDefault();
      act();
    }
  };
  svg.addEventListener("wheel", onWheel, { passive: false });
  svg.addEventListener("pointerdown", onDown);
  svg.addEventListener("pointermove", onMove);
  svg.addEventListener("pointerup", onEnd);
  svg.addEventListener("pointercancel", onEnd);
  svg.addEventListener("dblclick", onDbl);
  stage?.addEventListener("keydown", onKey);
  const hadTabindex = stage?.hasAttribute("tabindex") ?? true;
  if (stage && !hadTabindex) stage.setAttribute("tabindex", "0");

  return {
    zoomIn: () => zoomAt(STEP, ...centre()),
    zoomOut: () => zoomAt(1 / STEP, ...centre()),
    fit,
    flyTo,
    zoomAt,
    scale: () => view.s,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    step(dt) {
      const k = still() || drag ? 1 : 1 - Math.exp(-dt / 0.12);
      view.x += (view.tx - view.x) * k;
      view.y += (view.ty - view.y) * k;
      view.s += (view.ts - view.s) * k;
      if (Math.abs(view.s - view.ts) < 1e-4) view.s = view.ts;
      const vb = `${view.x.toFixed(2)} ${view.y.toFixed(2)} ${(W0 / view.s).toFixed(2)} ${(H0 / view.s).toFixed(2)}`;
      const flags = `${view.ts > 1.01}|${panning}`;
      if (svg.getAttribute("viewBox") !== vb || flags !== lastKey) {
        svg.setAttribute("viewBox", vb);
        if (view.ts > 1.01) stage?.setAttribute("data-zoomed", "");
        else stage?.removeAttribute("data-zoomed");
        lastKey = flags;
        notify();
      }
    },
    state: view,
    dispose() {
      ro.disconnect();
      svg.removeEventListener("wheel", onWheel);
      svg.removeEventListener("pointerdown", onDown);
      svg.removeEventListener("pointermove", onMove);
      svg.removeEventListener("pointerup", onEnd);
      svg.removeEventListener("pointercancel", onEnd);
      svg.removeEventListener("dblclick", onDbl);
      stage?.removeEventListener("keydown", onKey);
      if (stage && !hadTabindex) stage.removeAttribute("tabindex");
      stage?.removeAttribute("data-zoomed");
      stage?.removeAttribute("data-panning");
      listeners.clear();
    },
  };
}
