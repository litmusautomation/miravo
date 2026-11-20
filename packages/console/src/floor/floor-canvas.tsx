import { MaximizeIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";
import "./floor.css";
import "./floor-states.css";
import "./floor-water.css";
import "./floor-utilities.css";
import "./floor-building.css";
import type { FloorLayout, FloorThing } from "./layouts/layout";
import { FloorKitProvider } from "./machines/markup";
import { createFloorRuntime, debugHandle, type FloorRuntime } from "./runtime";
import type { FloorFeed } from "./runtime/feed";
import { MachineKeys } from "./ui/machine-keys";
import { stateLabel } from "./ui/state-tone";

/** A press-and-release that moved further than this (px) was a pan, not a click. */
const CLICK_SLOP = 4;
const TAG_REFRESH_MS = 400;

const LAMP_DOT: Readonly<Record<string, string>> = {
  g: "bg-success",
  a: "bg-warning",
  r: "bg-destructive",
  "": "bg-muted-foreground/50",
};

interface TagState {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** The machine's on-screen box, relative to the frame: where a keyboard focus ring goes. */
  readonly box: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
}

function tagPosition(frame: HTMLElement, svg: SVGSVGElement, id: string): TagState | null {
  const f = frame.getBoundingClientRect();
  let x0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const g of svg.querySelectorAll(`[data-asset="${CSS.escape(id)}"]`)) {
    const b = g.getBoundingClientRect();
    if (!b.width) continue;
    x0 = Math.min(x0, b.left);
    x1 = Math.max(x1, b.right);
    y0 = Math.min(y0, b.top);
    y1 = Math.max(y1, b.bottom);
  }
  if (!Number.isFinite(x0)) return null;
  return {
    id,
    x: Math.max(72, Math.min(f.width - 72, (x0 + x1) / 2 - f.left)),
    y: Math.max(40, y0 - f.top - 10),
    box: { left: x0 - f.left, top: y0 - f.top, width: x1 - x0, height: y1 - y0 },
  };
}

function mark(svg: SVGSVGElement, attr: string, id: string | null): void {
  for (const g of svg.querySelectorAll(`[${attr}]`)) g.removeAttribute(attr);
  if (!id) return;
  for (const g of svg.querySelectorAll(`[data-asset="${CSS.escape(id)}"]`))
    g.setAttribute(attr, "");
}

interface FloorCanvasProps<Ids> {
  readonly layout: FloorLayout<Ids>;
  readonly ids: Ids;
  /** Words after "Floor ·" in the caption. */
  readonly caption: string;
  readonly feed: FloorFeed;
  readonly things: readonly FloorThing[];
  readonly selected: string | null;
  readonly onSelect: (key: string | null) => void;
  readonly onRuntime: (runtime: FloorRuntime | null) => void;
}

function FloorCanvas<Ids>({
  layout,
  ids,
  caption,
  feed,
  things,
  selected,
  onSelect,
  onRuntime,
}: FloorCanvasProps<Ids>) {
  const frameRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [runtime, setRuntime] = useState<FloorRuntime | null>(null);
  const [tag, setTag] = useState<TagState | null>(null);
  const [keyFocus, setKeyFocus] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [, setTick] = useState(0);
  const callbacks = useRef({ onSelect, onRuntime });
  callbacks.current = { onSelect, onRuntime };

  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    const rt = createFloorRuntime(
      {
        svg,
        size: { width: layout.width, height: layout.height },
        P: layout.kit.P,
        feed,
        flows: layout.flows,
        ids,
        reducedMotion: () => still.matches,
      },
      layout.compose,
    );
    rt.start();
    setRuntime(rt);
    callbacks.current.onRuntime(rt);
    const unsubscribe = rt.view.subscribe((change) => {
      setScale(change.scale);
      if (change.panning) setTag(null);
      else setTag((t) => (t && frameRef.current ? tagPosition(frameRef.current, svg, t.id) : t));
    });
    const handle = debugHandle(rt);
    const w = window as unknown as Record<string, unknown>;
    if (handle) {
      w["__sf"] = {
        ...handle,
        joints: layout.joints,
        select: (id: string | null) => callbacks.current.onSelect(id),
        showTag: (id: string) => frameRef.current && setTag(tagPosition(frameRef.current, svg, id)),
      };
    }
    return () => {
      unsubscribe();
      rt.dispose();
      callbacks.current.onRuntime(null);
      if (handle) delete w["__sf"];
    };
  }, [layout, ids, feed]);

  useEffect(() => {
    const svg = svgRef.current;
    if (svg) mark(svg, "data-selected", selected);
  }, [selected]);

  useEffect(() => {
    const svg = svgRef.current;
    if (svg) mark(svg, "data-hover", tag?.id ?? null);
    if (!tag) return;
    const timer = setInterval(() => setTick((n) => n + 1), TAG_REFRESH_MS);
    return () => clearInterval(timer);
  }, [tag?.id, tag]);

  const down = useRef<readonly [number, number] | null>(null);
  const tagThing = tag ? things.find((t) => t.key === tag.id) : undefined;
  const [tagLabel, tagLamp] = tag && runtime ? runtime.status(tag.id) : ["", ""];

  const assets = useEngineStore((s) => s.assets);
  const alarms = things.flatMap((t) =>
    (assets.find((a) => a.id === t.assetId)?.activeFaults ?? []).map((fault) => ({
      thing: t,
      fault,
    })),
  );

  return (
    <section
      ref={frameRef}
      aria-label="Factory floor"
      className="floor-scene @container relative min-h-0 overflow-hidden bg-background outline-none [background-image:linear-gradient(color-mix(in_srgb,var(--border)_45%,transparent)_1px,transparent_1px),linear-gradient(90deg,color-mix(in_srgb,var(--border)_45%,transparent)_1px,transparent_1px)] [background-size:48px_48px] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onPointerMove={(e) => {
        const frame = frameRef.current;
        const svg = svgRef.current;
        if (!runtime || !frame || !svg || frame.hasAttribute("data-panning")) return;
        const id = runtime.assetAt(e.clientX, e.clientY);
        if (id === (tag?.id ?? null)) return;
        setTag(id ? tagPosition(frame, svg, id) : null);
      }}
      onPointerLeave={() => setTag(null)}
      onPointerDown={(e) => {
        down.current = [e.clientX, e.clientY];
      }}
      onClick={(e) => {
        const start = down.current;
        if (start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > CLICK_SLOP) return;
        onSelect(runtime?.assetAt(e.clientX, e.clientY) ?? null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && selected) onSelect(null);
      }}
    >
      <svg
        ref={svgRef}
        className="iso-svg floor-svg"
        viewBox={`0 0 ${layout.width} ${layout.height}`}
        role="img"
        aria-label={layout.label}
      >
        <FloorKitProvider value={layout.kit}>
          <layout.Scene ids={ids} />
        </FloorKitProvider>
      </svg>

      <div className="pointer-events-none absolute inset-x-3 top-3 flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <p className="pt-1 pl-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          Floor <span className="text-primary">·</span> {caption}
        </p>
        {alarms.length > 0 ? (
          <ul className="pointer-events-auto ml-auto flex max-w-full flex-col items-end gap-1.5">
            {alarms.map(({ thing, fault }) => (
              <li key={`${thing.key}:${fault}`}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(thing.key);
                  }}
                  className="flex max-w-full items-center gap-2 rounded-[var(--miravo-radius-pill)] border border-destructive/40 bg-background/90 px-2.5 py-1 text-[11px] text-destructive outline-none transition-colors hover:border-destructive/70 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-destructive" />
                  <span className="shrink-0 font-medium">{thing.name}</span>
                  <span className="min-w-0 truncate font-mono text-[10px] opacity-80">
                    {fault.replace(/_/g, " ")}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>

      {tag ? (
        <div
          role="status"
          className="pointer-events-none absolute z-10 flex -translate-x-1/2 -translate-y-full items-center gap-2 whitespace-nowrap rounded-[var(--miravo-radius-pill)] border border-border/80 bg-background/95 px-2.5 py-1 shadow-[0_14px_40px_-20px_#000]"
          style={{ left: tag.x, top: tag.y }}
        >
          <span className={cn("size-1.5 rounded-full", LAMP_DOT[tagLamp] ?? LAMP_DOT[""])} />
          <span className="text-xs font-medium">{tagThing?.name ?? tag.id}</span>
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
            {stateLabel(tagLabel)}
          </span>
        </div>
      ) : null}

      {keyFocus && tag?.id === keyFocus ? (
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-[var(--miravo-radius-tight)] ring-2 ring-ring ring-offset-2 ring-offset-background"
          style={{
            left: tag.box.left - 4,
            top: tag.box.top - 4,
            width: tag.box.width + 8,
            height: tag.box.height + 8,
          }}
        />
      ) : null}

      <MachineKeys
        things={things}
        selected={selected}
        label={(thing) =>
          `${thing.name}, ${stateLabel(runtime ? runtime.status(thing.key)[0] : "")}`
        }
        onFocusMachine={(key) => {
          setKeyFocus(key);
          const frame = frameRef.current;
          const svg = svgRef.current;
          setTag(key && frame && svg ? tagPosition(frame, svg, key) : null);
        }}
        onActivate={(key) => {
          onSelect(key);
          runtime?.view.flyTo(key);
        }}
      />

      <p className="pointer-events-none absolute bottom-3 left-4 hidden text-[10px] text-muted-foreground/80 @3xl:block">
        Drag to pan · Ctrl/⌘ + scroll to zoom · Double-click a machine, or Tab to it and press
        Enter, to fly to it
      </p>

      <div className="absolute right-3 bottom-3 flex items-center gap-0.5 rounded-[var(--miravo-radius-stadium-sm)] border border-border/70 bg-background/90 p-0.5">
        <ViewButton label="Zoom out" onClick={() => runtime?.view.zoomOut()}>
          <MinusIcon className="size-3.5" aria-hidden />
        </ViewButton>
        <span className="min-w-10 text-center font-mono text-[10px] tabular-nums text-muted-foreground">
          {scale.toFixed(1)}×
        </span>
        <ViewButton label="Zoom in" onClick={() => runtime?.view.zoomIn()}>
          <PlusIcon className="size-3.5" aria-hidden />
        </ViewButton>
        <ViewButton label="Fit floor" onClick={() => runtime?.view.fit()}>
          <MaximizeIcon className="size-3.5" aria-hidden />
        </ViewButton>
      </div>
    </section>
  );
}

function ViewButton({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="grid size-7 place-items-center rounded-[var(--miravo-radius-tight)] text-muted-foreground outline-none transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </button>
  );
}

export { FloorCanvas };
