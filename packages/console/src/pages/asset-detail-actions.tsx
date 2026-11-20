import type { AssetDetail } from "@miravo/shared";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  Loader2Icon,
  PlayIcon,
  Trash2Icon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";
import { RuntimeCommandNotice } from "@/components/runtime-command-notice";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { formatIdentifierDisplay } from "@/lib/format";
import { commandBlockedReason } from "@/lib/runtime-link";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

const OUTLINE_SURFACE = "bg-transparent bg-transparent";
const OPERATIONS_TITLE_CLASS = "blueprint-title text-foreground";

function placeholderForArg(dataType: string, name: string): string {
  if (name.includes("rpm") || name.includes("speed")) return "e.g. 2500";
  if (name.includes("temp")) return "e.g. 70.0";
  if (name.includes("pressure")) return "e.g. 4.5";
  if (dataType === "Boolean") return "true / false";
  if (dataType === "String") return "value";
  return "e.g. 100";
}

interface ActionsBodyProps {
  readonly detail: AssetDetail;
  readonly methodArgs: Record<string, Record<string, string>>;
  readonly setMethodArgs: React.Dispatch<
    React.SetStateAction<Record<string, Record<string, string>>>
  >;
  readonly onInvoke: (methodName: string) => void;
  readonly isPending?: boolean;
  readonly pendingMethod?: string | null;
}

function ActionsBody({
  detail,
  methodArgs,
  setMethodArgs,
  onInvoke,
  isPending = false,
  pendingMethod = null,
}: ActionsBodyProps) {
  const blocked = useEngineStore((s) => commandBlockedReason(s.connectionState) !== null);
  const entries = Object.entries(detail.methods);
  if (entries.length === 0) return null;

  const simple = entries.filter(([, m]) => m.inputArguments.length === 0);
  const complex = entries.filter(([, m]) => m.inputArguments.length > 0);

  return (
    <div id="commands" className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className={OPERATIONS_TITLE_CLASS}>Commands</h2>
        <p className="text-[10px] text-muted-foreground/75">Executable methods on this asset</p>
      </div>
      {simple.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {simple.map(([name, method]) => {
            const isActive = pendingMethod === name && isPending;
            const Icon = isActive ? Loader2Icon : PlayIcon;
            return method.description ? (
              <Tooltip key={name}>
                <TooltipTrigger
                  render={
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={isPending || blocked}
                      title={name}
                      className={cn("h-8 gap-1.5 font-mono text-xs", OUTLINE_SURFACE)}
                      onClick={() => onInvoke(name)}
                    >
                      <Icon className={cn("size-3", isActive && "animate-spin")} aria-hidden />
                      {formatIdentifierDisplay(name)}
                    </Button>
                  }
                />
                <TooltipContent side="bottom" className="max-w-xs">
                  {method.description}
                </TooltipContent>
              </Tooltip>
            ) : (
              <Button
                key={name}
                size="sm"
                variant="outline"
                disabled={isPending || blocked}
                title={name}
                className={cn("h-8 gap-1.5 font-mono text-xs", OUTLINE_SURFACE)}
                onClick={() => onInvoke(name)}
              >
                <Icon className={cn("size-3", isActive && "animate-spin")} aria-hidden />
                {formatIdentifierDisplay(name)}
              </Button>
            );
          })}
        </div>
      )}

      {complex.length > 0 && simple.length > 0 && <Separator className="bg-border/60" />}
      {complex.map(([name, method]) => {
        const isActive = pendingMethod === name && isPending;
        return (
          <div key={name} className="flex flex-col gap-2">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p title={name} className="font-mono text-sm font-medium">
                  {formatIdentifierDisplay(name)}
                </p>
                {method.description && (
                  <p className="mt-0.5 text-[10px] text-muted-foreground">{method.description}</p>
                )}
              </div>
              <Button
                size="sm"
                variant="default"
                disabled={isPending || blocked}
                className="shrink-0"
                onClick={() => onInvoke(name)}
              >
                {isActive ? (
                  <Loader2Icon className="mr-1 size-3 animate-spin" aria-hidden />
                ) : (
                  <PlayIcon className="mr-1 size-3" aria-hidden />
                )}
                Execute
              </Button>
            </div>
            <div className="mt-3 flex flex-col gap-1.5 border-t border-border/50 pt-3">
              {method.inputArguments.map((arg) => (
                <div key={arg.name} className="flex items-start gap-2">
                  <span
                    title={arg.name}
                    className="w-28 shrink-0 truncate pt-1.5 font-mono text-[10px] leading-tight text-muted-foreground"
                  >
                    {formatIdentifierDisplay(arg.name)}
                  </span>
                  <Input
                    className="h-7 flex-1 font-mono text-xs"
                    placeholder={placeholderForArg(arg.dataType, arg.name)}
                    value={methodArgs[name]?.[arg.name] ?? ""}
                    onChange={(e) =>
                      setMethodArgs((prev) => ({
                        ...prev,
                        [name]: { ...prev[name], [arg.name]: e.target.value },
                      }))
                    }
                  />
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

interface FaultsBodyProps {
  readonly activeFaults: readonly string[];
  readonly availableFaults: readonly string[];
  readonly onTriggerFault: (fault: string) => void;
  readonly onClearFault: (fault: string) => void;
}

function FaultsBody({
  activeFaults,
  availableFaults,
  onTriggerFault,
  onClearFault,
}: FaultsBodyProps) {
  const blocked = useEngineStore((s) => commandBlockedReason(s.connectionState) !== null);
  const hasFaults = activeFaults.length > 0;
  const [pendingFault, setPendingFault] = useState<string | null>(null);

  const confirmInject = () => {
    if (pendingFault) onTriggerFault(pendingFault);
    setPendingFault(null);
  };

  return (
    <div id="faults" className="flex min-w-0 flex-col gap-3 p-4">
      <div className="flex flex-col gap-0.5">
        <h2 className={OPERATIONS_TITLE_CLASS}>Alarms</h2>
        <p className="text-[10px] text-muted-foreground/75">
          Active faults and injectable failure modes (factory)
        </p>
      </div>
      {hasFaults ? (
        <div className="flex flex-col gap-2">
          {activeFaults.map((fault) => (
            <div
              key={fault}
              className="flex flex-col gap-2 rounded-[var(--miravo-radius-tight)] border border-destructive/30 bg-transparent py-2.5 pl-3 pr-2 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangleIcon className="size-4 shrink-0 text-destructive" />
                <span title={fault} className="font-mono text-sm font-medium text-destructive">
                  {formatIdentifierDisplay(fault)}
                </span>
              </div>
              <Button
                size="sm"
                variant="outline"
                className={cn(
                  "h-8 shrink-0 gap-1 border-destructive/30 px-2.5 font-mono text-[0.75rem] text-destructive shadow-none",
                  "hover:border-destructive/45 hover:bg-destructive/5 hover:text-destructive",
                  "focus-visible:border-destructive/40 focus-visible:ring-destructive/20",
                  OUTLINE_SURFACE,
                )}
                disabled={blocked}
                onClick={() => onClearFault(fault)}
              >
                <XCircleIcon className="size-3.5" aria-hidden />
                Clear
              </Button>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <CheckCircle2Icon className="size-4 text-success" />
          All clear — no active faults
        </div>
      )}

      {availableFaults.length > 0 && (
        <>
          <Separator className="bg-border/60" />
          <div>
            <p className={cn(OPERATIONS_TITLE_CLASS, "mb-2")}>
              Inject fault
              <Badge variant="secondary" className="ml-2 text-[10px]">
                {availableFaults.filter((f) => !activeFaults.includes(f)).length} available
              </Badge>
            </p>
            <div className="flex flex-wrap gap-1.5">
              {availableFaults
                .filter((f) => !activeFaults.includes(f))
                .map((f) => (
                  <Button
                    key={f}
                    size="sm"
                    variant="outline"
                    title={f}
                    className={cn("h-7 font-mono text-[10px]", OUTLINE_SURFACE)}
                    onClick={() => setPendingFault(f)}
                  >
                    {formatIdentifierDisplay(f)}
                  </Button>
                ))}
            </div>
          </div>
        </>
      )}

      <Dialog
        open={pendingFault !== null}
        onOpenChange={(open) => {
          if (!open) setPendingFault(null);
        }}
      >
        <DialogContent>
          <DialogTitle className="font-heading text-lg font-semibold tracking-tight">
            Inject fault?
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            This asserts{" "}
            <span title={pendingFault ?? undefined} className="font-mono text-foreground">
              {pendingFault ? formatIdentifierDisplay(pendingFault) : ""}
            </span>{" "}
            on the running factory. Downstream consumers will see the fault immediately. Clear it
            from the active list when you're done.
          </DialogDescription>
          <RuntimeCommandNotice />
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingFault(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmInject} disabled={blocked}>
              <AlertTriangleIcon className="mr-1 size-3.5" aria-hidden />
              Inject fault
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface RemoveAssetBodyProps {
  readonly assetId: string;
  readonly onRemoved: () => void;
}

function RemoveAssetBody({ assetId, onRemoved }: RemoveAssetBodyProps) {
  const [open, setOpen] = useState(false);
  const [inFlight, setInFlight] = useState(false);
  const commandMutation = useEngineCommandMutation();
  const owner = useEngineStore((s) => s.templates.find((t) => t.assetIds.includes(assetId)));
  const stationLine = useEngineStore(
    (s) => s.lines.find((l) => l.stations.some((st) => st.id === assetId))?.line,
  );

  const confirmRemove = async () => {
    setInFlight(true);
    try {
      await commandMutation.mutateAsync({ type: "removeAsset", assetId });
      setOpen(false);
      onRemoved();
    } catch {
    } finally {
      setInFlight(false);
    }
  };

  if (stationLine) {
    return (
      <div className="rounded-[var(--miravo-radius-stadium-sm)] border border-dashed border-border p-4">
        <h2 className={OPERATIONS_TITLE_CLASS}>Remove asset</h2>
        <p className="text-[10px] text-muted-foreground/75">
          This asset is a station on line {stationLine}. Unload{" "}
          {owner?.templateName ?? "its template"} to remove the line.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-[var(--miravo-radius-stadium-sm)] border border-dashed border-border p-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <h2 className={OPERATIONS_TITLE_CLASS}>Remove asset</h2>
        <p className="text-[10px] text-muted-foreground/75">
          {owner
            ? `Removes this asset from the running factory. ${owner.templateName} stays loaded without it.`
            : "Removes this standalone asset from the running factory."}
        </p>
      </div>
      <Button size="sm" variant="destructive" className="shrink-0" onClick={() => setOpen(true)}>
        <Trash2Icon className="mr-1 size-3.5" aria-hidden />
        Remove
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle className="font-heading text-lg font-semibold tracking-tight">
            Remove {assetId}?
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            The asset and its live values are removed from the factory. With persistence on, the
            change is saved.
          </DialogDescription>
          <RuntimeCommandNotice />
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={inFlight}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={confirmRemove}
              disabled={commandMutation.isDisabled || inFlight}
            >
              Remove asset
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export { ActionsBody, FaultsBody, RemoveAssetBody };
