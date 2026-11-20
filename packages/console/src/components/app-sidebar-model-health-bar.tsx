import { Fragment } from "react";

interface ModelGroupHealthBarProps {
  readonly healthy: number;
  readonly faulted: number;
  readonly quarantined: number;
  readonly total: number;
  /** When true, healthy segments use warning (amber) instead of success — e.g. factory paused. */
  readonly factoryPaused?: boolean;
}

export function ModelGroupHealthBar({
  healthy,
  faulted,
  quarantined,
  total,
  factoryPaused = false,
}: ModelGroupHealthBarProps) {
  if (total === 0) return null;
  const hPct = (healthy / total) * 100;
  const fPct = (faulted / total) * 100;
  const qPct = (quarantined / total) * 100;

  const okBar = factoryPaused ? "bg-warning" : "bg-success";
  const okText = factoryPaused ? "text-warning" : "text-success";

  const statusLine: { id: string; text: string; className: string }[] = [];
  if (healthy > 0) {
    statusLine.push({ id: "ok", text: `${healthy} ok`, className: okText });
  }
  const faultBar = "bg-destructive/60";
  const faultCaption = "text-destructive";

  if (faulted > 0) {
    statusLine.push({ id: "faulted", text: `${faulted} faulted`, className: faultCaption });
  }
  if (quarantined > 0) {
    statusLine.push({ id: "qrtn", text: `${quarantined} qrtn`, className: faultCaption });
  }

  return (
    <div className="mt-0.5 flex w-full min-w-0 flex-col gap-0.5 pl-8 pr-2">
      <div className="flex h-1 w-full min-w-0 flex-row overflow-hidden rounded-full bg-muted">
        {hPct > 0 && <div className={`h-full min-h-0 ${okBar}`} style={{ flex: `0 0 ${hPct}%` }} />}
        {fPct > 0 && (
          <div className={`h-full min-h-0 ${faultBar}`} style={{ flex: `0 0 ${fPct}%` }} />
        )}
        {qPct > 0 && (
          <div className={`h-full min-h-0 ${faultBar}`} style={{ flex: `0 0 ${qPct}%` }} />
        )}
      </div>
      <span className="text-[10px] leading-snug">
        {statusLine.map((part, i) => (
          <Fragment key={part.id}>
            {i > 0 && <span className="text-muted-foreground"> · </span>}
            <span className={part.className}>{part.text}</span>
          </Fragment>
        ))}
      </span>
    </div>
  );
}
