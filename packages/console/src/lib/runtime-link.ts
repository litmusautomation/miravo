import type { RuntimeConnectionState } from "@/stores/engine-store";

class CommandBlockedByRuntimeLink extends Error {
  readonly detail: string;
  constructor(detail: string) {
    super(detail);
    this.name = "CommandBlockedByRuntimeLink";
    this.detail = detail;
  }
}

function commandBlockedReason(state: RuntimeConnectionState): string | null {
  switch (state) {
    case "live":
      return null;
    case "booting":
      return "Runtime session is still starting. Try again in a moment.";
    case "reconnecting":
      return "Miravo is reconnecting. Wait until the link is live, then try again.";
    case "resyncing":
      return "Miravo is re-syncing. Wait until the link is live, then try again.";
    case "unauthenticated":
      return "Session is no longer valid on the server. Sign in again if prompted.";
    case "fatal":
      return "Cannot reach Miravo. Recover from the error screen, then try again.";
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

function assertRuntimeLinkAllowsEngineCommand(state: RuntimeConnectionState): void {
  const reason = commandBlockedReason(state);
  if (reason) throw new CommandBlockedByRuntimeLink(reason);
}

export { assertRuntimeLinkAllowsEngineCommand, CommandBlockedByRuntimeLink, commandBlockedReason };
