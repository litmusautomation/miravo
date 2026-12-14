import { TimerIcon, WrenchIcon } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getErrorMessage } from "@/lib/get-error-message";
import { cn } from "@/lib/utils";
import { PanelError } from "../../ui/status-kit";
import { isOpen, type Session } from "./presenter-actions";
import { drills, EdgeCheck, Evidence } from "./presenter-evidence";
import { usePresenter } from "./use-presenter";

type Presenter = ReturnType<typeof usePresenter>;
const modes = [
  { value: "guided", label: "Guided" },
  { value: "free", label: "Free" },
  { value: "unattended", label: "Unattended" },
] as const;
const choices = ["air", "mqtt", "cooling"] as const;
const instructions = {
  guided:
    "Follow the prompts from normal production through recovery. You choose when to trigger the drill.",
  free: "Trigger and end the drill at your own pace. Inspect any machine, then return here.",
  unattended:
    "One cycle. Miravo triggers after 10 seconds and releases the drill 90 seconds later. It never approves service.",
};

function countdown(deadline: number, now: number) {
  const seconds = Math.max(0, Math.ceil((deadline - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  readonly label: string;
  readonly value: T;
  readonly options: readonly { value: T; label: string; disabled?: boolean }[];
  readonly onChange: (value: T) => void;
  readonly disabled: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        items={options}
        value={value}
        onValueChange={(v) => v && onChange(v)}
        disabled={disabled}
      >
        <SelectTrigger id={id} className="w-full max-lg:min-h-11">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {options.map((item) => (
              <SelectItem
                key={item.value}
                value={item.value}
                disabled={!!item.disabled}
                className="max-lg:min-h-11"
              >
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}

function Setup({
  presenter,
  drill,
  onDrill,
  mqtt,
}: {
  readonly presenter: Presenter;
  readonly drill: Session["drill"];
  readonly onDrill: (d: Session["drill"]) => void;
  readonly mqtt: boolean;
}) {
  const [mode, setMode] = useState<Session["mode"]>("guided");
  const {
    busy,
    actions: { start },
    blocked,
    send,
  } = presenter;
  const options = choices.map((value) => ({
    value,
    label: drills[value].title,
    disabled: value === "mqtt" && !mqtt,
  }));
  return (
    <div className="flex flex-col gap-3 px-4 pt-2 pb-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-heading text-xl font-medium tracking-tight">Detroit drills</h2>
        <span className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
          <TimerIcon aria-hidden className="size-3.5" />5 min max
        </span>
      </div>
      <Choice
        label="Simulation drill"
        value={drill}
        options={options}
        onChange={onDrill}
        disabled={busy}
      />
      {!mqtt && (
        <p className="text-muted-foreground">
          MQTT drill unavailable. Check the Detroit publisher connection and scope.
        </p>
      )}
      <Choice label="Mode" value={mode} options={modes} onChange={setMode} disabled={busy} />
      <p className="text-pretty leading-relaxed text-muted-foreground">{instructions[mode]}</p>
      <Button
        className="max-lg:min-h-11"
        disabled={!start || !!blocked || busy || (drill === "mqtt" && !mqtt)}
        onClick={() => start && send({ ...start, mode, drill })}
      >
        {mode === "unattended" ? "Start unattended cycle" : "Start session"}
      </Button>
    </div>
  );
}

function Repair({
  presenter,
  session,
}: {
  readonly presenter: Presenter;
  readonly session: Session;
}) {
  const {
    actions: { approve },
    busy,
    blocked,
    now,
    send,
  } = presenter;
  if (!approve || !session.approvalExpiresAt || session.pressureBar === null || blocked)
    return null;
  const remaining = countdown(session.approvalExpiresAt, now);
  return (
    <Dialog>
      <DialogTrigger render={<Button className="max-lg:min-h-11" disabled={busy} />}>
        <WrenchIcon data-icon="inline-start" aria-hidden />
        Review repair · {remaining}
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Approve simulated leak repair?</DialogTitle>
          <DialogDescription>
            Miravo will clear this drill’s leak on the shop air compressor and check for pressure
            and good output. No controller receives a command.
          </DialogDescription>
        </DialogHeader>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-xs text-muted-foreground [&_dd]:text-right [&_dd]:font-mono [&_dd]:text-foreground">
          <dt>Asset</dt>
          <dd>DET-UTL-AC01 · compressor-001</dd>
          <dt>Header pressure</dt>
          <dd>{session.pressureBar.toFixed(3)} bar</dd>
          <dt>Run</dt>
          <dd className="[overflow-wrap:anywhere]">{session.runId}</dd>
          <dt>Approval expires in</dt>
          <dd>{remaining}</dd>
        </dl>
        <DialogFooter className="max-lg:[&_button]:min-h-11">
          <DialogClose render={<Button variant="outline" />}>Go back</DialogClose>
          <Button disabled={busy} onClick={() => send(approve)}>
            Approve simulated repair
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Step({ session, now }: { readonly session: Session; readonly now: number }) {
  const { mode, drill, phase, startedAt, triggeredAt } = session;
  if (mode === "unattended") {
    if (phase === "normal") return <>Automatic trigger in {countdown(startedAt + 10_000, now)}.</>;
    if (phase === "active" && triggeredAt !== null)
      return <>Automatic release in {countdown(triggeredAt + 90_000, now)}. No service approval.</>;
  }
  if (mode === "guided") {
    if (phase === "normal") return drills[drill].before;
    if (phase === "active") return drills[drill].observe;
  }
  return null;
}

function SessionPanel({
  presenter,
  session,
  onSetup,
}: {
  readonly presenter: Presenter;
  readonly session: Session;
  readonly onSetup: () => void;
}) {
  const {
    busy,
    blocked,
    actions: { trigger, restore, cancel },
    now,
    send,
  } = presenter;
  const { phase, mode, service, drill, expiresAt } = session;
  const open = isOpen(session);
  const mqttUnavailable = drill === "mqtt" && phase === "normal" && !presenter.status.data?.mqtt;
  const remaining = countdown(expiresAt, now);
  const expired = now >= expiresAt;
  const awaitingLoss = mode === "guided" && drill === "air" && !service;
  return (
    <section className="flex flex-col gap-3 px-4 pt-2 pb-4">
      <header className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-1 text-[11px] uppercase tracking-wider text-muted-foreground">
          <span>{mode} · simulation</span>
          {open && <span className="font-mono tabular-nums">{remaining} left</span>}
        </div>
        <h2 className="font-heading text-xl font-medium tracking-tight">{drills[drill].title}</h2>
      </header>
      <div role="status" className="flex flex-col gap-1">
        <p className={cn("font-medium capitalize", phase === "active" && "text-warning")}>
          {phase === "normal"
            ? "Baseline"
            : phase === "complete" && drill === "mqtt"
              ? "Hold released"
              : phase}
          {service && ` · service ${service}`}
        </p>
        <p className="text-pretty leading-relaxed">{session.reason}</p>
      </div>
      {open && (
        <p className="text-pretty leading-relaxed text-muted-foreground empty:hidden">
          <Step session={session} now={now} />
        </p>
      )}
      {mqttUnavailable && (
        <p className="text-warning">Reconnect the Detroit MQTT publisher before triggering.</p>
      )}
      {open && !expired && !cancel && (
        <p className="text-warning">
          Another operator owns this drill. You can follow the readings here.
        </p>
      )}
      {open && expired && (
        <p className="text-warning">Time limit reached. Waiting for the server to confirm.</p>
      )}
      <div className="flex flex-col gap-2 empty:hidden [&_button]:max-lg:min-h-11">
        {trigger && (
          <Button disabled={!!blocked || busy} onClick={() => send(trigger)}>
            {drills[drill].trigger}
          </Button>
        )}
        <Repair key={session.proposalId} presenter={presenter} session={session} />
        {restore && (
          <Button
            variant={service === "proposed" ? "outline" : "default"}
            disabled={!!blocked || busy || awaitingLoss}
            onClick={() => send(restore)}
          >
            {drill === "mqtt"
              ? "Resume MQTT"
              : service === "proposed"
                ? "End drill without service"
                : awaitingLoss
                  ? "End drill after pressure drops"
                  : "End drill"}
          </Button>
        )}
        {cancel && (
          <Button variant="ghost" disabled={busy} onClick={() => send(cancel)}>
            Cancel session
          </Button>
        )}
        {!open && (
          <Button variant="outline" onClick={onSetup}>
            Set up another drill
          </Button>
        )}
      </div>
    </section>
  );
}

export function DetroitPresenter({ operator }: { readonly operator: string }) {
  const presenter = usePresenter(operator);
  const { status, blocked, issue } = presenter;
  const [choice, setChoice] = useState<Session["drill"]>("air");
  const [dismissed, setDismissed] = useState<string>();
  if (status.isError)
    return (
      <PanelError
        title="Presenter unavailable"
        message={getErrorMessage(status.error, "Check the Miravo connection.")}
        isRetrying={status.isFetching}
        onRetry={() => void status.refetch()}
      />
    );
  if (!status.data) return <p className="p-4 text-muted-foreground">Checking presenter access…</p>;
  const { session, enabled, mqtt, runId } = status.data;
  if (!enabled || !runId)
    return (
      <p className="p-4 text-muted-foreground">
        Presenter controls are off. Use the Detroit demo with presenter mode enabled, signed in as
        admin at 1× speed.
      </p>
    );
  if (issue)
    return (
      <p role="alert" className="p-4 text-warning">
        {issue}
      </p>
    );
  const current = session && (isOpen(session) || session.sessionId !== dismissed) ? session : null;
  const drill = current?.drill ?? choice;
  return (
    <div className="flex flex-col text-xs [overflow-wrap:anywhere]">
      {blocked && (
        <p role="alert" className="px-4 py-2 text-warning">
          {blocked}
        </p>
      )}
      {current ? (
        <SessionPanel
          presenter={presenter}
          session={current}
          onSetup={() => setDismissed(current.sessionId)}
        />
      ) : (
        <Setup presenter={presenter} mqtt={mqtt} drill={drill} onDrill={setChoice} />
      )}
      {!blocked && <Evidence key={runId} drill={drill} session={current} />}
      <EdgeCheck drill={drill} runId={runId} session={current} />
    </div>
  );
}
