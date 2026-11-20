import { BellIcon, BookOpenIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { NavUser } from "@/components/nav-user";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MIRAVO_DOCS_URL } from "@/lib/docs";
import {
  countActiveAlerts,
  formatAlertAge,
  type OperatorAlert,
  selectActiveAlerts,
  selectRecentAlerts,
  selectTopCriticalAlert,
} from "@/lib/operator-alerts";
import { cn } from "@/lib/utils";
import { useAlertsStore } from "@/stores/alerts-store";

const ALERT_DESTRUCTIVE_BADGE = "bg-destructive/15 text-destructive";
const ALERT_DESTRUCTIVE_DOT = "bg-destructive/60";

function alertActionHref(alert: OperatorAlert): string {
  return alert.eventHref ?? alert.href;
}

function alertActionLabel(alert: OperatorAlert): string {
  return alert.eventHref ? "View events" : "Open control";
}

function alertSeverityBadgeClass(alert: OperatorAlert): string {
  const base =
    "inline-flex h-5 items-center rounded-full px-2 text-[10px] font-medium uppercase tracking-[0.12em]";
  if (alert.severity === "critical") {
    return `${base} ${ALERT_DESTRUCTIVE_BADGE}`;
  }
  return `${base} bg-warning/[0.08] text-warning`;
}

function AlertRow({
  alert,
  onDismiss,
}: {
  readonly alert: OperatorAlert;
  readonly onDismiss: (alertId: string) => void;
}) {
  const ageLabel = formatAlertAge(alert.startedAt);

  return (
    <article className="py-3">
      <div className="flex items-start gap-3">
        <span
          className={cn(
            "mt-1.5 inline-flex size-2 shrink-0 rounded-full",
            alert.severity === "critical" ? ALERT_DESTRUCTIVE_DOT : "bg-warning",
          )}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <h4 className="min-w-0 flex-1 text-sm font-medium tracking-tight text-foreground">
              {alert.title}
            </h4>
            <span className={alertSeverityBadgeClass(alert)}>{alert.severity}</span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {ageLabel} · {alert.summary}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] text-muted-foreground">
            <span>{alert.sourceLabel}</span>
            <span>
              {alert.metricLabel} · {alert.thresholdLabel}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="h-6 border-border/70"
              onClick={() => onDismiss(alert.id)}
            >
              Dismiss
            </Button>
            <Link
              to={alertActionHref(alert)}
              className={cn(buttonVariants({ size: "xs", variant: "ghost" }), "h-6 px-2 text-xs")}
            >
              {alertActionLabel(alert)}
            </Link>
          </div>
        </div>
      </div>
    </article>
  );
}

function RecentAlertRow({ alert }: { readonly alert: OperatorAlert }) {
  const ageLabel = formatAlertAge(alert.clearedAt ?? alert.lastUpdatedAt);

  return (
    <article className="flex items-start gap-3 py-2.5">
      <span
        className={cn(
          "mt-1.5 inline-flex size-1.5 shrink-0 rounded-full",
          alert.severity === "critical" ? ALERT_DESTRUCTIVE_DOT : "bg-warning/70",
        )}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <h4 className="truncate text-xs font-medium text-foreground">{alert.title}</h4>
        <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
          {alert.sourceLabel} · {ageLabel}
        </p>
      </div>
    </article>
  );
}

function AlertsControl() {
  const alerts = useAlertsStore((state) => state.alerts);
  const dismissAlert = useAlertsStore((state) => state.dismissAlert);
  const clearRecentAlerts = useAlertsStore((state) => state.clearRecentAlerts);
  const activeAlerts = selectActiveAlerts(alerts);
  const recentAlerts = selectRecentAlerts(alerts).slice(0, 6);
  const topCriticalAlert = selectTopCriticalAlert(alerts);
  const activeCount = countActiveAlerts(alerts);

  const hasCriticalPulse = topCriticalAlert !== null && topCriticalAlert.status === "active";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label={
              activeCount > 0
                ? `Open alerts (${activeCount} active alert${activeCount === 1 ? "" : "s"})`
                : "Open alerts"
            }
            className={cn(
              "relative text-muted-foreground hover:bg-accent hover:text-accent-foreground",
              hasCriticalPulse && "text-destructive hover:bg-destructive/15 hover:text-destructive",
            )}
          />
        }
      >
        <BellIcon className={cn("size-4", hasCriticalPulse && "animate-pulse")} />
        {activeCount > 0 && (
          <span
            className={cn(
              "absolute -right-1 -top-0.5 inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-semibold leading-4 ring-1 ring-destructive/25",
              ALERT_DESTRUCTIVE_BADGE,
            )}
          >
            {activeCount > 9 ? "9+" : activeCount}
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        sideOffset={8}
        className="w-[22rem] min-w-[22rem] max-w-[calc(100vw-1rem)] p-0"
      >
        <div className="border-b border-border/70 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-muted-foreground">
              Alerts
            </p>
            <span className="rounded-full bg-muted px-2 py-1 text-[10px] font-semibold tabular-nums text-muted-foreground">
              {activeAlerts.length} active
            </span>
          </div>
        </div>

        <div className="max-h-[70svh] overflow-y-auto px-3 py-3">
          <section aria-label="Active alerts">
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              Active
            </h3>
            {activeAlerts.length > 0 ? (
              <div className="divide-y divide-border/60">
                {activeAlerts.map((alert) => (
                  <AlertRow key={alert.id} alert={alert} onDismiss={dismissAlert} />
                ))}
              </div>
            ) : (
              <p className="py-2 text-xs text-muted-foreground">No active alerts.</p>
            )}
          </section>

          {recentAlerts.length > 0 && (
            <>
              <DropdownMenuSeparator className="mx-0 my-3" />
              <section aria-label="Recent alerts">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                    Recent
                  </h3>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    className="h-6 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                    aria-label="Clear recent alerts"
                    onClick={clearRecentAlerts}
                  >
                    Clear
                  </Button>
                </div>
                <div className="divide-y divide-border/60">
                  {recentAlerts.map((alert) => (
                    <RecentAlertRow key={alert.id} alert={alert} />
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function CommandBar() {
  return (
    <header className="relative z-30 bg-chrome">
      <div className="flex h-(--header-height) min-w-0 items-center gap-2 pt-2 pl-2.5 pr-3 sm:pr-5 lg:pr-6">
        <div className="flex min-w-0 shrink-0 items-center gap-2">
          <Link
            to="/"
            className="ml-1 inline-flex h-7 min-w-0 rounded-[var(--miravo-radius-tight)] px-0.5 py-0 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            <div className="flex h-full min-w-0 items-center gap-2">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center" aria-hidden>
                <img
                  src="/miravo-logo.webp"
                  alt=""
                  width={28}
                  height={28}
                  loading="eager"
                  decoding="async"
                  className="block size-full object-contain translate-y-[1.5px]"
                />
              </span>
              <span className="min-w-0 shrink truncate font-heading text-xl font-semibold leading-none tracking-tight">
                Miravo
              </span>
            </div>
          </Link>
        </div>

        <div className="ml-auto shrink-0">
          <div className="flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger
                render={
                  <a
                    href={MIRAVO_DOCS_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label="Help — documentation opens in a new tab"
                    className={cn(
                      buttonVariants({ variant: "ghost", size: "icon-sm" }),
                      "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                    )}
                  >
                    <BookOpenIcon className="size-4" aria-hidden />
                  </a>
                }
              />
              <TooltipContent side="bottom">Documentation</TooltipContent>
            </Tooltip>

            <AlertsControl />

            <Separator
              orientation="vertical"
              aria-hidden
              className="h-5 shrink-0 self-center bg-border/70 data-vertical:self-center"
            />

            <NavUser />
          </div>
        </div>
      </div>
    </header>
  );
}
