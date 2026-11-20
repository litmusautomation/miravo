import type { LoggedEvent } from "@miravo/shared";
import { DISPLAY_LOCALE, formatSnakeCase } from "@/lib/format";

function eventBadgeVariant(type: string) {
  if (type.includes("triggered")) return "destructive" as const;
  if (type.includes("cleared")) return "default" as const;
  if (type.includes("created")) return "default" as const;
  if (type.includes("removed")) return "secondary" as const;
  if (type.includes("lifecycle")) return "secondary" as const;
  if (type.includes("state-changed")) return "outline" as const;
  return "outline" as const;
}

function eventBadgeClass(type: string): string {
  if (type.includes("state-changed")) return "border-info/30 bg-info/20 text-info hover:bg-info/20";
  return "";
}

function isIntegrationEvent(evt: LoggedEvent): boolean {
  return evt.type === "integration:operation" || evt.type === "integration:resource";
}

function formatWallClock(timestamp: number, today: Date): string {
  const d = new Date(timestamp);
  if (d.toDateString() === today.toDateString()) {
    return d.toLocaleTimeString(DISPLAY_LOCALE);
  }
  return d.toLocaleString(DISPLAY_LOCALE, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function getAssetId(evt: LoggedEvent): string | undefined {
  if ("assetId" in evt && typeof evt.assetId === "string") return evt.assetId;
  return undefined;
}

function getContextLabel(evt: LoggedEvent): string | undefined {
  return getAssetId(evt);
}

function formatEventDetail(evt: LoggedEvent): string {
  if ("fault" in evt) return formatSnakeCase(evt.fault);
  if ("from" in evt && "to" in evt)
    return `${formatSnakeCase(evt.from)} \u2192 ${formatSnakeCase(evt.to)}`;
  return "";
}

function buildEventsUrl(type: string, assetId: string, cursor: number | null): string {
  const params = new URLSearchParams();
  params.set("limit", "50");
  if (type !== "all") params.set("type", type);
  if (assetId) params.set("assetId", assetId);
  if (cursor !== null) params.set("cursor", String(cursor));
  return `/events?${params.toString()}`;
}

export {
  buildEventsUrl,
  eventBadgeClass,
  eventBadgeVariant,
  formatEventDetail,
  formatWallClock,
  getAssetId,
  getContextLabel,
  isIntegrationEvent,
};
