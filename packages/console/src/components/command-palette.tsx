import {
  ActivityIcon,
  BoxesIcon,
  BoxIcon,
  CircleDotIcon,
  LayersIcon,
  LayoutDashboardIcon,
  PlugIcon,
  RadioTowerIcon,
  SearchIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import type { ComponentType } from "react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { useTransitionNavigate } from "@/hooks/use-transition-navigate";
import { NAV_FORWARD } from "@/lib/transition-types";
import { cn } from "@/lib/utils";
import type { AssetSummary } from "@/stores/engine-store";
import { useEngineStore } from "@/stores/engine-store";

interface CommandPaletteState {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}

const useCommandPalette = create<CommandPaletteState>((set) => ({
  open: false,
  setOpen: (open) => set({ open }),
}));

interface PaletteItem {
  readonly id: string;
  readonly label: string;
  readonly sublabel?: string;
  readonly Icon: ComponentType<{ className?: string }>;
  readonly action: () => void;
}

interface PaletteGroup {
  readonly heading: string;
  readonly items: readonly PaletteItem[];
}

const NAV_DEFS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly Icon: ComponentType<{ className?: string }>;
  readonly href: string;
}> = [
  { id: "nav-factory", label: "Factory", Icon: LayoutDashboardIcon, href: "/" },
  { id: "nav-assets", label: "Assets", Icon: BoxesIcon, href: "/?tab=assets" },
  { id: "nav-integrations", label: "Integrations", Icon: PlugIcon, href: "/integrations" },
  { id: "nav-control", label: "Control", Icon: SlidersHorizontalIcon, href: "/control" },
  { id: "nav-events", label: "Events", Icon: ActivityIcon, href: "/events" },
  { id: "nav-tags", label: "Tags", Icon: RadioTowerIcon, href: "/tags" },
  { id: "nav-catalog", label: "Catalog", Icon: LayersIcon, href: "/catalog" },
  { id: "nav-models", label: "Models", Icon: BoxIcon, href: "/models" },
];

function usePaletteGroups(query: string, onPick: () => void): readonly PaletteGroup[] {
  const transitionNavigate = useTransitionNavigate();
  const assets = useEngineStore(useShallow((s) => s.assets));

  return useMemo(() => {
    const q = query.toLowerCase().trim();
    const result: PaletteGroup[] = [];

    const navItems = NAV_DEFS.filter(
      (n) => !q || n.label.toLowerCase().includes(q),
    ).map<PaletteItem>((n) => ({
      id: n.id,
      label: n.label,
      Icon: n.Icon,
      action: () => {
        transitionNavigate(n.href);
        onPick();
      },
    }));
    if (navItems.length > 0) result.push({ heading: "Go to", items: navItems });

    if (q) {
      const matched = (assets as readonly AssetSummary[])
        .filter((inst) => inst.id.toLowerCase().includes(q) || inst.model.toLowerCase().includes(q))
        .slice(0, 6)
        .map<PaletteItem>((inst) => ({
          id: `asset-${inst.id}`,
          label: inst.id,
          sublabel: inst.model,
          Icon: CircleDotIcon,
          action: () => {
            transitionNavigate(`/asset/${inst.id}`, { transitionType: NAV_FORWARD });
            onPick();
          },
        }));
      if (matched.length > 0) result.push({ heading: "Assets", items: matched });
    }

    return result;
  }, [query, assets, transitionNavigate, onPick]);
}

interface PaletteResultsProps {
  readonly query: string;
  readonly selectedIndex: number;
  readonly listboxId: string;
  readonly optionBaseId: string;
  readonly onHover: (index: number) => void;
  readonly onPick: () => void;
}

function PaletteResults({
  query,
  selectedIndex,
  listboxId,
  optionBaseId,
  onHover,
  onPick,
}: PaletteResultsProps) {
  const groups = usePaletteGroups(query, onPick);
  const listRef = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: selectedIndex is the trigger
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>("[data-selected]");
    el?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  let flatIdx = 0;
  const groupsWithIndex = groups.map((g) => ({
    ...g,
    items: g.items.map((item) => ({ ...item, flatIndex: flatIdx++ })),
  }));

  return (
    <div
      ref={listRef}
      id={listboxId}
      role="listbox"
      className="max-h-[28rem] overflow-y-auto py-1.5"
    >
      {groupsWithIndex.length > 0 ? (
        groupsWithIndex.map((group) => (
          <div key={group.heading}>
            <p className="px-3 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
              {group.heading}
            </p>
            {group.items.map((item) => {
              const isSelected = item.flatIndex === selectedIndex;
              const secondaryOnAccent = isSelected
                ? "text-sidebar-accent-foreground"
                : "group-hover:text-sidebar-accent-foreground";
              return (
                <button
                  key={item.id}
                  type="button"
                  id={`${optionBaseId}-${item.flatIndex}`}
                  role="option"
                  aria-selected={isSelected}
                  data-selected={isSelected || undefined}
                  className={cn(
                    "group flex w-full items-center gap-3 px-3 py-2 text-left text-sm transition-colors",
                    isSelected
                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                      : "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                  )}
                  onMouseEnter={() => onHover(item.flatIndex)}
                  onClick={item.action}
                >
                  <item.Icon
                    className={cn("size-3.5 shrink-0 text-muted-foreground", secondaryOnAccent)}
                    aria-hidden
                  />
                  <span className="flex-1 truncate">{item.label}</span>
                  {item.sublabel && (
                    <span
                      className={cn(
                        "shrink-0 font-mono text-[11px] text-muted-foreground",
                        secondaryOnAccent,
                      )}
                    >
                      {item.sublabel}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))
      ) : (
        <p className="py-8 text-center text-sm text-muted-foreground">
          No results for &ldquo;{query}&rdquo;
        </p>
      )}
    </div>
  );
}

function paletteFlatCount(query: string, assets: readonly AssetSummary[]): number {
  const q = query.toLowerCase().trim();
  const navCount = NAV_DEFS.filter((n) => !q || n.label.toLowerCase().includes(q)).length;
  const assetCount = q
    ? assets.filter(
        (inst) => inst.id.toLowerCase().includes(q) || inst.model.toLowerCase().includes(q),
      ).length
    : 0;
  return navCount + Math.min(assetCount, 6);
}

function CommandPalette() {
  const { open, setOpen } = useCommandPalette();
  const assets = useEngineStore(useShallow((s) => s.assets));
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const uid = useId();
  const listboxId = `${uid}-listbox`;
  const optionBaseId = `${uid}-option`;

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [setOpen]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSelectedIndex(0);
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      const t = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(t);
    }
  }, [open]);

  const resultsCount = open ? paletteFlatCount(query, assets) : 0;
  const selectedOptionId = resultsCount > 0 ? `${optionBaseId}-${selectedIndex}` : undefined;

  useEffect(() => {
    if (resultsCount === 0) {
      if (selectedIndex !== 0) setSelectedIndex(0);
      return;
    }
    if (selectedIndex >= resultsCount) setSelectedIndex(resultsCount - 1);
  }, [resultsCount, selectedIndex]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (resultsCount === 0) return;
      setSelectedIndex((i) => Math.min(i + 1, resultsCount - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (resultsCount === 0) return;
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (resultsCount === 0) return;
      const el = document.querySelector<HTMLButtonElement>("[data-palette-dialog] [data-selected]");
      el?.click();
    }
  };

  const handlePick = () => {
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        data-palette-dialog
        showCloseButton={false}
        className="top-[15%] translate-y-0 max-w-2xl gap-0 overflow-hidden p-0"
      >
        <div
          role="combobox"
          tabIndex={-1}
          aria-label="Command palette search"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={listboxId}
        >
          <div className="flex items-center gap-2 border-b px-3 py-2.5">
            <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setSelectedIndex(0);
              }}
              onKeyDown={handleKeyDown}
              placeholder="Search pages, assets…"
              className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              aria-label="Command palette search"
              aria-autocomplete="list"
              aria-controls={listboxId}
              aria-activedescendant={selectedOptionId}
            />
            <kbd className="hidden shrink-0 rounded-[var(--miravo-radius-tight)] border border-border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground sm:inline">
              esc
            </kbd>
          </div>
          <PaletteResults
            query={query}
            selectedIndex={selectedIndex}
            listboxId={listboxId}
            optionBaseId={optionBaseId}
            onHover={setSelectedIndex}
            onPick={handlePick}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

export { CommandPalette };
