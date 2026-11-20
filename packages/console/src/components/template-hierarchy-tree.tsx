import type { CatalogTemplateDetail } from "@miravo/shared";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { formatIdentifierDisplay } from "@/lib/format";
import { cn } from "@/lib/utils";

interface MemberInfo {
  readonly name: string;
  readonly kind: string;
  readonly dataType: string;
  readonly unit: string | null;
  readonly euRange: readonly [number, number] | null;
}

interface AssetHierarchyNode {
  readonly id: string;
  readonly model: string;
  readonly tags: readonly MemberInfo[];
  readonly properties: readonly MemberInfo[];
}

const MEMBER_ROW_INSET = 20;
const PROPERTY_MEMBER_EXTRA_INSET = 14;
const MEMBER_LEADING_SLOT_CLASS = "flex w-3.5 shrink-0 items-center justify-center";

function MemberList({
  asset,
  depth,
  area,
  line,
  detail,
}: {
  readonly asset: AssetHierarchyNode;
  readonly depth: number;
  readonly area: string;
  readonly line: string;
  readonly detail: CatalogTemplateDetail;
}) {
  const [showAllTags, setShowAllTags] = useState(false);
  const [showProps, setShowProps] = useState(false);

  const visibleTags = showAllTags ? asset.tags : asset.tags.slice(0, 10);
  const remainingTags = asset.tags.length - 10;

  return (
    <>
      {visibleTags.map((m) => (
        <MemberRow
          key={m.name}
          member={m}
          depth={depth}
          area={area}
          line={line}
          assetId={asset.id}
          detail={detail}
        />
      ))}
      {!showAllTags && remainingTags > 0 && (
        <button
          type="button"
          className="flex min-h-11 w-full items-center gap-1.5 border-t border-border/30 py-2 text-left font-mono text-xs text-muted-foreground hover:bg-muted/40 touch-manipulation sm:min-h-0 sm:py-1.5"
          style={{ paddingLeft: `${depth * 14 + MEMBER_ROW_INSET}px` }}
          onClick={() => setShowAllTags(true)}
        >
          <span className={MEMBER_LEADING_SLOT_CLASS} aria-hidden />
          <span>+{remainingTags} more tags</span>
        </button>
      )}
      {asset.properties.length > 0 && (
        <>
          <button
            type="button"
            className="flex min-h-11 w-full items-center gap-1.5 border-t border-border/30 py-2 text-left font-mono text-xs text-muted-foreground hover:bg-muted/40 touch-manipulation sm:min-h-0 sm:py-1.5"
            style={{ paddingLeft: `${depth * 14 + MEMBER_ROW_INSET}px` }}
            onClick={() => setShowProps((p) => !p)}
          >
            <span className={MEMBER_LEADING_SLOT_CLASS} aria-hidden>
              {showProps ? (
                <ChevronDownIcon className="size-3.5 opacity-60" aria-hidden />
              ) : (
                <ChevronRightIcon className="size-3.5 opacity-60" aria-hidden />
              )}
            </span>
            <span>{asset.properties.length} properties</span>
          </button>
          {showProps &&
            asset.properties.map((m) => (
              <MemberRow
                key={m.name}
                member={m}
                depth={depth}
                area={area}
                line={line}
                assetId={asset.id}
                detail={detail}
              />
            ))}
        </>
      )}
    </>
  );
}

function MemberRow({
  member,
  depth,
  area,
  line,
  assetId,
  detail,
}: {
  readonly member: MemberInfo;
  readonly depth: number;
  readonly area: string;
  readonly line: string;
  readonly assetId: string;
  readonly detail: CatalogTemplateDetail;
}) {
  const isProperty = member.kind === "property";
  const rowPadLeft = depth * 14 + MEMBER_ROW_INSET + (isProperty ? PROPERTY_MEMBER_EXTRA_INSET : 0);
  const ns = detail.namespace;
  const prefix = ns?.enterprise ? `${ns.enterprise}/${ns.site ?? ""}` : (ns?.prefix ?? "");
  const path = [prefix, area, line, assetId, member.name].filter(Boolean).join("/");
  return (
    <CopyButton
      value={path}
      label="Copy UNS path"
      successMessage="UNS path copied"
      successDescription={path}
      tooltipSide="top"
      render={() => (
        <button
          type="button"
          className={cn(
            "flex w-full cursor-pointer flex-col gap-1 border-t border-border/25 py-2 text-left font-mono text-xs hover:bg-muted/35 touch-manipulation sm:min-h-0 sm:flex-row sm:items-center sm:gap-1.5 sm:py-1.5",
            isProperty && "opacity-65",
          )}
          style={{ paddingLeft: `${rowPadLeft}px` }}
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <span className={MEMBER_LEADING_SLOT_CLASS} aria-hidden>
              <span
                className={cn(
                  "size-1 rounded-full ring-1 ring-border/50",
                  isProperty ? "bg-muted-foreground/25" : "bg-primary/50",
                )}
              />
            </span>
            <span
              title={member.name}
              className={cn(
                "min-w-0 truncate",
                isProperty ? "text-muted-foreground" : "text-foreground",
              )}
            >
              {formatIdentifierDisplay(member.name)}
            </span>
            {isProperty && (
              <span className="shrink-0 rounded-[var(--miravo-radius-tight)] bg-muted/60 px-1 py-px text-[10px] text-muted-foreground">
                PROP
              </span>
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 pl-0 sm:ml-auto sm:flex-1 sm:justify-end sm:pl-0 sm:pr-1">
            <span className="shrink-0 text-muted-foreground">{member.dataType}</span>
            {member.unit && <span className="shrink-0 text-muted-foreground">{member.unit}</span>}
            {member.euRange && (
              <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                [{member.euRange[0]}&ndash;{member.euRange[1]}]
              </span>
            )}
          </div>
        </button>
      )}
    />
  );
}

function TreeRow({
  depth,
  label,
  labelTitle,
  tag,
  tagKind,
  subtitle,
  subtitleTitle,
  count,
  expanded,
  onToggle,
  hasChildren,
}: {
  readonly depth: number;
  readonly label: string;
  readonly labelTitle?: string;
  readonly tag: string;
  readonly tagKind: "area" | "line" | "inst";
  readonly subtitle?: string;
  readonly subtitleTitle?: string;
  readonly count?: number;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly hasChildren: boolean;
}) {
  const Icon = expanded ? ChevronDownIcon : ChevronRightIcon;
  const labelClass =
    tagKind === "area"
      ? "text-primary"
      : tagKind === "line"
        ? "text-foreground"
        : "text-foreground";
  return (
    <button
      type="button"
      className="flex min-h-11 w-full flex-col gap-1 border-t border-border/35 py-2 pr-2 text-left text-xs transition-colors touch-manipulation first:border-t-0 hover:bg-muted/40 sm:min-h-0 sm:flex-row sm:flex-wrap sm:items-center sm:gap-1.5 sm:gap-y-0 sm:py-1.5"
      style={{ paddingLeft: `${12 + depth * 14}px` }}
      onClick={onToggle}
    >
      <div className="flex min-w-0 w-full items-center gap-1.5 sm:w-auto sm:flex-1 sm:flex-wrap sm:items-center">
        {hasChildren ? (
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <span className="size-3.5 shrink-0" aria-hidden />
        )}
        <span
          title={labelTitle ?? undefined}
          className={cn("min-w-0 flex-1 truncate font-medium", labelClass)}
        >
          {label}
        </span>
        <span className="shrink-0 text-[10px] tracking-wide text-muted-foreground uppercase">
          {tag}
        </span>
        {subtitle && (
          <span
            title={subtitleTitle ?? undefined}
            className="hidden min-w-0 max-w-[min(11rem,38vw)] shrink truncate font-mono text-xs text-muted-foreground sm:inline"
          >
            {subtitle}
          </span>
        )}
        {count !== undefined && (
          <span className="ml-auto shrink-0 tabular-nums text-xs text-muted-foreground">
            {count}
          </span>
        )}
      </div>
      {subtitle && (
        <span
          title={subtitleTitle ?? undefined}
          className="min-w-0 truncate pl-7 font-mono text-xs text-muted-foreground sm:hidden"
        >
          {subtitle}
        </span>
      )}
    </button>
  );
}

export type { AssetHierarchyNode, MemberInfo };
export { MemberList, TreeRow };
