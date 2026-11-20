import { Link } from "react-router-dom";
import { factoryAssetsHref } from "@/lib/factory-assets-href";
import type { AssetGroup, AssetHealth } from "@/lib/factory-lines";
import { cn } from "@/lib/utils";

const CHIP_TONE: Readonly<Record<AssetHealth, string>> = {
  healthy:
    "border-muted-foreground/25 bg-muted/40 text-foreground/90 hover:border-muted-foreground/50",
  faulted: "border-destructive/40 bg-destructive/10 text-destructive hover:border-destructive/70",
  quarantined: "border-warning/40 bg-warning/10 text-warning hover:border-warning/70",
};

const DOT_TONE: Readonly<Record<AssetHealth, string>> = {
  healthy: "bg-success",
  faulted: "bg-destructive",
  quarantined: "bg-warning",
};

function AssetChip({
  group,
  label,
  templateId,
}: {
  readonly group: AssetGroup;
  readonly label: string;
  readonly templateId?: string | undefined;
}) {
  const [only] = group.ids;
  const href =
    group.ids.length === 1 && only
      ? `/asset/${only}`
      : factoryAssetsHref({ model: group.model, template: templateId });
  return (
    <Link
      to={href}
      title={group.ids.join(", ")}
      className={cn(
        "inline-flex h-6 items-center gap-1.5 rounded-[var(--miravo-radius-tight)] border px-1.5 font-mono text-[11px] outline-none transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring",
        CHIP_TONE[group.health],
      )}
    >
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", DOT_TONE[group.health])} />
      {label}
      {group.ids.length > 1 && <span className="text-muted-foreground">×{group.ids.length}</span>}
      {group.health !== "healthy" && <span className="sr-only">, {group.health}</span>}
    </Link>
  );
}

export { AssetChip };
