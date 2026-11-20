import type { CommandResult, EngineCommand } from "@miravo/shared";
import { ApiError } from "@miravo/shared/admin";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { CommandError, postCommand } from "@/lib/api";
import { summarizeIds } from "@/lib/format";
import {
  assertRuntimeLinkAllowsEngineCommand,
  CommandBlockedByRuntimeLink,
  commandBlockedReason,
} from "@/lib/runtime-link";
import { requestReconnect } from "@/lib/ws-controller";
import { useEngineStore } from "@/stores/engine-store";

const STRUCTURAL_COMMANDS: ReadonlySet<EngineCommand["type"]> = new Set([
  "spawn",
  "removeAsset",
  "loadTemplate",
  "unloadTemplate",
  "resetFactory",
  "enableAdapter",
  "disableAdapter",
]);

function showCommandSuccess(command: EngineCommand, result: CommandResult) {
  const created =
    command.type === "spawn" && Array.isArray(result.data) ? summarizeIds(result.data) : undefined;
  toast.success(result.message, created ? { description: `Created ${created}` } : undefined);
}

function showCommandError(error: unknown): void {
  if (error instanceof CommandBlockedByRuntimeLink) {
    toast.error("Command not sent", { description: error.detail });
    return;
  }
  if (error instanceof CommandError) {
    toast.error(error.result.message, { description: error.result.error });
    return;
  }
  if (ApiError.is(error)) {
    toast.error(error.message, { description: error.hint });
    return;
  }
  // `fetch` throws TypeError for offline, DNS, connection refused, and CORS faults.
  if (error instanceof TypeError) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      toast.error("Command not sent", {
        description: "This browser is offline — reconnect to the network and try again.",
      });
      return;
    }
    const { connectionState } = useEngineStore.getState();
    const blocked = commandBlockedReason(connectionState);
    if (blocked) {
      toast.error("Command not sent", { description: blocked });
      return;
    }
    toast.error("Command failed", {
      description: "Could not reach the Miravo server — it may have stopped or restarted.",
    });
    return;
  }
  toast.error("Command failed", {
    description: error instanceof Error ? error.message : "Unknown error.",
  });
}

function syncRuntime(command: EngineCommand): void {
  if (command.type === "setSpeed") {
    useEngineStore.setState({ speedMultiplier: command.multiplier });
    return;
  }
  if (STRUCTURAL_COMMANDS.has(command.type)) {
    const store = useEngineStore.getState();
    if (store.connectionState === "live" || store.connectionState === "resyncing") {
      store.markConnection("resyncing");
      requestReconnect();
    }
  }
}

function useEngineCommandMutation() {
  const [isPending, setIsPending] = useState(false);
  const blockedReason = useEngineStore((s) => commandBlockedReason(s.connectionState));

  const mutate = useCallback((command: EngineCommand) => {
    try {
      assertRuntimeLinkAllowsEngineCommand(useEngineStore.getState().connectionState);
    } catch (error: unknown) {
      showCommandError(error);
      return;
    }
    setIsPending(true);
    postCommand(command)
      .then((result) => {
        showCommandSuccess(command, result);
        syncRuntime(command);
      })
      .catch(showCommandError)
      .finally(() => {
        setIsPending(false);
      });
  }, []);

  const mutateAsync = useCallback(async (command: EngineCommand) => {
    try {
      assertRuntimeLinkAllowsEngineCommand(useEngineStore.getState().connectionState);
    } catch (error: unknown) {
      showCommandError(error);
      throw error;
    }
    setIsPending(true);
    try {
      const result = await postCommand(command);
      showCommandSuccess(command, result);
      syncRuntime(command);
      return result;
    } catch (error: unknown) {
      showCommandError(error);
      throw error;
    } finally {
      setIsPending(false);
    }
  }, []);

  return {
    mutate,
    mutateAsync,
    isPending,
    blockedReason,
    isDisabled: isPending || blockedReason !== null,
  };
}

export { useEngineCommandMutation };
