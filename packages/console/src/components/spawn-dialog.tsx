import type { ProtocolName } from "@miravo/shared";
import { MAX_ASSET_ID_INPUT_LENGTH, validateOptionalAssetField } from "@miravo/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { SpawnProtocolScopePicker } from "@/components/spawn-protocol-scope-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { useEngineCommandMutation } from "@/hooks/use-engine-command-mutation";
import { CommandError, postCommand } from "@/lib/api";
import { formatKebabCase, summarizeIds } from "@/lib/format";
import { queryKeys } from "@/lib/query-keys";
import { readyPreviewIds, resolveSpawnTarget } from "@/lib/spawn-target";
import { cn } from "@/lib/utils";
import { useEngineStore } from "@/stores/engine-store";

const PREVIEW_DEBOUNCE_MS = 300;

function previewErrorText(error: unknown): string {
  if (error instanceof CommandError) {
    return error.result.error ? `${error.result.message} ${error.result.error}` : error.message;
  }
  return error instanceof Error ? error.message : "Could not preview the spawn.";
}

interface SpawnDialogProps {
  readonly modelName: string | null;
  readonly count: number;
  readonly onClose: () => void;
}

function SpawnDialog({ modelName, count, onClose }: SpawnDialogProps) {
  const [value, setValue] = useState("");
  const [protocolScope, setProtocolScope] = useState<ProtocolName[]>([]);
  const [spawning, setSpawning] = useState(false);
  const commandMutation = useEngineCommandMutation();
  const assetIds = useEngineStore((s) => s.assets.map((a) => a.id).join(","));
  const queryClient = useQueryClient();
  // biome-ignore lint/correctness/useExhaustiveDependencies: assetIds is the trigger, not a value read.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.spawnPreviewAll });
  }, [assetIds, queryClient]);

  useEffect(() => {
    if (modelName === null) return;
    setValue("");
    setProtocolScope([]);
  }, [modelName]);

  const fieldError = validateOptionalAssetField(value);
  const debouncedValue = useDebouncedValue(value, PREVIEW_DEBOUNCE_MS);
  const target = resolveSpawnTarget(debouncedValue);
  const settled = debouncedValue === value;

  const preview = useQuery({
    queryKey: queryKeys.spawnPreview(
      modelName ?? "",
      count,
      debouncedValue.trim(),
      protocolScope.join(","),
    ),
    queryFn: async () => {
      const result = await postCommand({
        type: "spawn",
        model: modelName ?? "",
        count,
        dryRun: true,
        ...target,
        ...(protocolScope.length > 0 ? { protocolScope } : {}),
      });
      return Array.isArray(result.data) ? (result.data as string[]) : [];
    },
    enabled:
      modelName !== null &&
      commandMutation.blockedReason === null &&
      validateOptionalAssetField(debouncedValue) === null,
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });

  const errorText =
    fieldError ??
    (commandMutation.blockedReason === null && settled && preview.isError
      ? previewErrorText(preview.error)
      : null);
  const ids = commandMutation.blockedReason ? null : readyPreviewIds({ settled, ...preview });

  const handleSpawn = async () => {
    if (modelName === null) return;
    const resolved = resolveSpawnTarget(value);
    setSpawning(true);
    try {
      await commandMutation.mutateAsync({
        type: "spawn",
        model: modelName,
        count,
        ...resolved,
        ...(protocolScope.length > 0 ? { protocolScope } : {}),
      });
      onClose();
    } catch {
      // The mutation already surfaced the error as a toast.
    } finally {
      setSpawning(false);
    }
  };

  return (
    <Dialog
      open={modelName !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="min-w-0 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Spawn assets?</DialogTitle>
          <DialogDescription>
            {modelName !== null && (
              <>
                This spawns {count} asset{count === 1 ? "" : "s"} of{" "}
                <span className="font-medium text-foreground">{formatKebabCase(modelName)}</span>{" "}
                into the running factory.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor="spawn-asset-target" className="text-xs font-medium text-foreground">
              ID or prefix
            </Label>
            <Input
              id="spawn-asset-target"
              value={value}
              maxLength={MAX_ASSET_ID_INPUT_LENGTH}
              onChange={(e) => setValue(e.target.value)}
              placeholder="Default"
              className={cn("min-w-0 font-mono text-xs", errorText && "border-destructive")}
              aria-invalid={errorText != null}
              aria-describedby="spawn-asset-target-hint spawn-asset-target-preview"
            />
            <p
              id="spawn-asset-target-hint"
              className="min-w-0 wrap-break-word text-[11px] text-muted-foreground"
            >
              A name ending in a number (pump-007) is an exact ID and needs a count of 1. Anything
              else is a prefix (pump gives pump-001, pump-002).
            </p>
            <p
              id="spawn-asset-target-preview"
              role="status"
              className={cn(
                "min-w-0 wrap-break-word text-[11px]",
                errorText ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {errorText ??
                commandMutation.blockedReason ??
                (ids !== null ? (
                  <>
                    Will likely create{" "}
                    <span className="break-all font-mono text-foreground">{summarizeIds(ids)}</span>
                  </>
                ) : (
                  "Checking IDs..."
                ))}
            </p>
          </div>
          <SpawnProtocolScopePicker value={protocolScope} onChange={setProtocolScope} />
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={spawning} onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={
              commandMutation.isDisabled ||
              spawning ||
              modelName === null ||
              fieldError != null ||
              ids === null
            }
            onClick={() => void handleSpawn()}
          >
            {spawning ? "Spawning..." : "Spawn"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { SpawnDialog };
