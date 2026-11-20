import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { useDefaultLayout, usePanelRef } from "react-resizable-panels";
import { Button } from "@/components/ui/button";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

const WIDE = "(min-width: 64rem)";
const TOGGLE_KEY = "]";

function useWide(): boolean {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const mql = matchMedia(WIDE);
    const onChange = () => setWide(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);
  return wide;
}

function typing(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

function useInspectorPanel() {
  const panelRef = usePanelRef();
  const [collapsed, setCollapsed] = useState(false);
  const toggle = useCallback(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.expand();
    else panel.collapse();
  }, [panelRef]);
  const expand = useCallback(() => {
    if (panelRef.current?.isCollapsed()) panelRef.current.expand();
  }, [panelRef]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== TOGGLE_KEY || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  return { panelRef, collapsed, setCollapsed, toggle, expand };
}

type InspectorPanel = ReturnType<typeof useInspectorPanel>;

function InspectorToggle({ panel }: { readonly panel: InspectorPanel }) {
  const label = panel.collapsed ? "Show inspector" : "Hide inspector";
  const Icon = panel.collapsed ? PanelRightOpenIcon : PanelRightCloseIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            aria-pressed={!panel.collapsed}
            className="max-lg:hidden"
            onClick={panel.toggle}
          />
        }
      >
        <Icon className="size-4" aria-hidden />
      </TooltipTrigger>
      <TooltipContent>
        {label} <kbd className="ml-1 font-mono text-[10px] text-muted-foreground">{TOGGLE_KEY}</kbd>
      </TooltipContent>
    </Tooltip>
  );
}

function FloorSplit({
  panel,
  canvas,
  inspector,
}: {
  readonly panel: InspectorPanel;
  readonly canvas: ReactNode;
  readonly inspector: ReactNode;
}) {
  const wide = useWide();
  const saved = useDefaultLayout({ id: "miravo:floor-split", storage: localStorage });

  if (!wide)
    return (
      <div className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[clamp(18rem,68vw,34rem)_auto]">
        {canvas}
        {inspector}
      </div>
    );

  return (
    <ResizablePanelGroup
      id="floor-split"
      className="min-h-0 flex-1"
      defaultLayout={saved.defaultLayout}
      onLayoutChanged={saved.onLayoutChanged}
    >
      <ResizablePanel id="canvas" minSize="40" className="grid overflow-hidden!">
        {canvas}
      </ResizablePanel>
      <ResizableHandle
        disableDoubleClick
        onDoubleClick={panel.toggle}
        className="w-px bg-border/50 transition-colors after:w-2 hover:bg-primary/40 data-[separator=active]:bg-primary/60"
      />
      <ResizablePanel
        id="inspector"
        panelRef={panel.panelRef}
        defaultSize={368}
        minSize={288}
        maxSize={640}
        collapsible
        onResize={(size) => panel.setCollapsed(size.inPixels === 0)}
        className="flex flex-col"
      >
        {inspector}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

export { FloorSplit, InspectorToggle, useInspectorPanel };
