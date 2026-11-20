import type { AssetDetail } from "@miravo/shared";
import type { LucideIcon } from "lucide-react";
import {
  ActivityIcon,
  AlertTriangleIcon,
  GaugeIcon,
  Layers2Icon,
  RadioIcon,
  SignalIcon,
  TimerIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { ViewTransition } from "react";
import { CopyButton } from "@/components/copy-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ASSET_HMI_CARD_SHELL, ASSET_HMI_HEADER_SHELL } from "@/lib/blueprint-card-classes";
import {
  buildTopicPath,
  formatIdentifierDisplay,
  formatKebabCase,
  formatOperatingHours,
  stringEnumAnnunciatorTone,
} from "@/lib/format";
import { useAssetLabel } from "@/lib/use-asset-label";
import { cn } from "@/lib/utils";

interface AssetHmiHeaderProps {
  readonly detail: AssetDetail;
  readonly tick: number;
  readonly activeFaults: readonly string[];
  readonly memberValues:
    | Map<string, { value: number | string | boolean; quality: string }>
    | undefined;
  readonly onBack: () => void;
}

function AssetHmiHeader({ detail, tick, activeFaults, memberValues, onBack }: AssetHmiHeaderProps) {
  const labelOf = useAssetLabel();
  const faultCount = activeFaults.length;
  const quarantined = detail.isQuarantined;

  let healthLabel = "OK";
  let healthTone: "ok" | "warn" | "bad" = "ok";
  if (faultCount > 0) {
    healthLabel = "FAULT";
    healthTone = "bad";
  } else if (quarantined) {
    healthLabel = "QRTN";
    healthTone = "warn";
  }

  let badQuality = 0;
  if (memberValues) {
    for (const mv of memberValues.values()) {
      if (mv.quality !== "good") badQuality++;
    }
  }

  const tagCount = Object.keys(detail.members).length;
  const liveAvailability = memberValues?.get("availability_state")?.value;
  const fallbackAvailability = detail.members["availability_state"]?.value;
  const availabilityState =
    typeof liveAvailability === "string"
      ? liveAvailability
      : typeof fallbackAvailability === "string"
        ? fallbackAvailability
        : "unknown";
  const availabilityTone =
    availabilityState === "running"
      ? {
          dot: "bg-success",
          pulse: "bg-success/60",
          animate: true,
        }
      : availabilityState === "faulted"
        ? {
            dot: "bg-destructive",
            pulse: "bg-destructive/60",
            animate: true,
          }
        : availabilityState === "stopped"
          ? {
              dot: "bg-warning",
              pulse: "bg-warning/60",
              animate: true,
            }
          : {
              dot: "bg-muted-foreground/60",
              pulse: "bg-muted-foreground/50",
              animate: false,
            };
  const availabilityDescription =
    availabilityState === "running"
      ? "Availability state is running — the asset is available and in service."
      : availabilityState === "faulted"
        ? "Availability state is faulted — the asset is unavailable because a fault is active."
        : availabilityState === "stopped"
          ? "Availability state is stopped — the asset is available but not running."
          : "Availability state is not available for this asset yet.";

  return (
    <header className={cn(ASSET_HMI_HEADER_SHELL, "flex w-full min-w-0 flex-col")}>
      <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            <button
              type="button"
              onClick={onBack}
              className="transition-colors hover:text-foreground"
            >
              Assets
            </button>
            <span aria-hidden>/</span>
            <span className="truncate">{formatKebabCase(detail.assetType)}</span>
          </div>
          <ViewTransition name={`asset-${detail.id}`} default="none">
            <h1 className="font-heading mt-1 text-2xl font-semibold uppercase leading-tight tracking-wide">
              {labelOf(detail.id).label}
            </h1>
          </ViewTransition>
          <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
            <p className="m-0 min-w-0 flex-1 font-mono text-[10px] leading-tight tracking-tight text-muted-foreground">
              <span className="break-all">{detail.browsePath.join(" / ")}</span>
            </p>
            <span className="inline-flex shrink-0">
              <CopyButton value={buildTopicPath(detail.browsePath)} label="Copy Topic / UNS path" />
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 self-end font-mono text-xs sm:self-start">
          <RadioIcon className="size-3.5 animate-pulse text-primary" aria-hidden />
          <span className="font-medium text-primary">LIVE</span>
          <span className="tabular-nums text-muted-foreground">t={tick}</span>
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="inline-flex size-3.5 items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring" />
              }
            >
              <span
                aria-hidden
                className="relative flex size-1.5 shrink-0 items-center justify-center"
              >
                <span
                  className={cn("relative inline-flex size-1.5 rounded-full", availabilityTone.dot)}
                />
                {availabilityTone.animate && (
                  <span
                    className={cn(
                      "absolute inline-flex size-2.5 animate-ping rounded-full opacity-75",
                      availabilityTone.pulse,
                    )}
                  />
                )}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" align="end">
              <span className="block max-w-[16rem] text-[11px] leading-snug">
                <span className="font-medium uppercase tracking-[0.08em]">Availability</span>{" "}
                <span className="text-muted-foreground">— {availabilityDescription}</span>
              </span>
            </TooltipContent>
          </Tooltip>
        </div>
      </div>

      <fieldset
        aria-label="Asset status"
        className="m-0 flex flex-col border-0 border-t border-border/50 p-0"
      >
        <div className="grid grid-cols-2 gap-px bg-transparent">
          <AnnunciatorTile
            variant="primary"
            icon={ActivityIcon}
            label="Health"
            value={healthLabel}
            tone={healthTone}
            tooltip="Rolls up active faults and quarantine into a single status — OK when nothing is asserted, FAULT when any fault is active, QRTN when the asset is excluded from the running factory."
          />
          <AnnunciatorTile
            variant="primary"
            icon={AlertTriangleIcon}
            label="Active faults"
            labelCompact="Faults"
            value={String(faultCount)}
            tone={faultCount > 0 ? "bad" : "neutral"}
            tooltip="Fault codes currently asserted on this asset. Clear or inject faults from the Alarms section below."
          />
        </div>
        <div className="grid grid-cols-2 gap-px border-t border-border/50 bg-transparent sm:grid-cols-4">
          <AnnunciatorTile
            variant="compact"
            icon={Layers2Icon}
            label="Lifecycle"
            labelCompact="Life"
            value={formatIdentifierDisplay(detail.lifecycleStage)}
            tone={stringEnumAnnunciatorTone(detail.lifecycleStage)}
            tooltip="Where this asset sits in its operational lifecycle (e.g. commissioning, operating, maintenance, retired)."
          />
          <AnnunciatorTile
            variant="compact"
            icon={GaugeIcon}
            label="Tags"
            value={String(tagCount)}
            tone="neutral"
            tooltip="Total members exposed by this asset — process variables, state flags, counters, commands, and reference fields combined."
          />
          <AnnunciatorTile
            variant="compact"
            icon={SignalIcon}
            label="Bad quality"
            value={String(badQuality)}
            tone={badQuality > 0 ? "warn" : "neutral"}
            tooltip="Members whose quality stamp is anything other than good (uncertain or bad). A healthy asset reads 0."
          />
          <AnnunciatorTile
            variant="compact"
            icon={TimerIcon}
            label="Operating age"
            value={formatOperatingHours(detail.operatingHours)}
            tone="neutral"
            tooltip="Total operating age on this asset, including any factory-seeded starting hours plus simulated runtime elapsed in this session."
          />
        </div>
      </fieldset>
    </header>
  );
}

interface AnnunciatorTileProps {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly labelCompact?: string;
  readonly value: string;
  readonly suffix?: string;
  readonly tone: "ok" | "warn" | "bad" | "neutral";
  readonly variant?: "primary" | "compact";
  readonly tooltip?: string;
}

function AnnunciatorTile({
  icon: Icon,
  label,
  labelCompact,
  value,
  suffix,
  tone,
  variant = "compact",
  tooltip,
}: AnnunciatorTileProps) {
  const isPrimary = variant === "primary";
  return (
    <div
      className={cn(
        "relative flex min-w-0 flex-col justify-center",
        isPrimary
          ? "min-h-20 gap-1.5 px-4 py-4 sm:min-h-24 sm:px-6 sm:py-5 lg:min-h-28 lg:px-8"
          : "min-h-12 gap-1 px-3 py-2.5 sm:min-h-13 sm:px-4 lg:min-h-14 lg:px-5",
      )}
    >
      <div className="flex min-h-0 min-w-0 items-center gap-2">
        <Tooltip>
          <TooltipTrigger
            className="flex min-h-0 min-w-0 flex-1 cursor-default items-center gap-2 text-left"
            render={<div />}
          >
            <Icon
              className={cn("shrink-0 text-muted-foreground", isPrimary ? "size-4" : "size-3.5")}
              aria-hidden
            />
            <span
              className={cn(
                "min-w-0 flex-1 font-medium tracking-wide text-muted-foreground uppercase 2xl:tracking-wider",
                isPrimary
                  ? "text-[11px] leading-snug sm:text-[12px]"
                  : "text-[9px] leading-snug sm:text-[10px]",
              )}
            >
              <span className="block wrap-break-word 2xl:hidden">{labelCompact ?? label}</span>
              <span className="hidden wrap-break-word 2xl:block">{label}</span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" align="start" sideOffset={6} className="max-w-xs">
            <div className="flex flex-col gap-1">
              <span className="font-medium text-foreground">{label}</span>
              <span className="text-muted-foreground">{tooltip ?? label}</span>
            </div>
          </TooltipContent>
        </Tooltip>
      </div>
      <p
        className={cn(
          "min-w-0 wrap-break-word font-mono font-semibold leading-tight tracking-tight tabular-nums",
          isPrimary ? "text-2xl sm:text-3xl lg:text-4xl" : "text-base lg:text-lg",
          tone === "ok" && "text-success",
          tone === "warn" && "text-warning",
          tone === "bad" && "text-destructive",
          tone === "neutral" && "text-foreground",
        )}
      >
        {value}
        {suffix ? (
          <span
            className={cn(
              "ml-0.5 font-medium text-muted-foreground",
              isPrimary ? "text-base lg:text-lg" : "text-xs lg:text-sm",
            )}
          >
            {suffix}
          </span>
        ) : null}
      </p>
    </div>
  );
}

function HmiPanel({
  title,
  subtitle,
  children,
  className,
  id,
}: {
  readonly title: string;
  readonly subtitle?: string;
  readonly children: ReactNode;
  readonly className?: string;
  readonly id?: string;
}) {
  return (
    <section id={id} className={cn(ASSET_HMI_CARD_SHELL, className)}>
      <div className="border-b border-border/60 px-4 py-3">
        <h2 className="blueprint-title text-foreground">{title}</h2>
        {subtitle ? <p className="mt-1 text-xs text-muted-foreground">{subtitle}</p> : null}
      </div>
      <div className="overflow-hidden p-0">{children}</div>
    </section>
  );
}

export { AssetHmiHeader, HmiPanel };
