import type { DetroitPresenterState } from "./presenter-contract";

export type Session = NonNullable<DetroitPresenterState["session"]>;

export function isOpen(session: Session) {
  return session.phase === "normal" || session.phase === "active" || session.phase === "recovering";
}

export function presenterActions(state: DetroitPresenterState, operator: string, now: number) {
  const { runId, session } = state;
  if (!state.enabled || !runId || !operator || operator === "anonymous") return {};
  if (session && session.runId !== runId) return {};
  if (!session || !isOpen(session)) return { start: { action: "start", runId } as const };
  // Cookie logins append an opaque suffix. Only the server can verify the exact login.
  if (operator !== session.operator.split(":")[0] || now >= session.expiresAt) return {};
  const bound = { runId, sessionId: session.sessionId };
  const cancel = { ...bound, action: "cancel" } as const;
  if (session.mode === "unattended" || session.phase === "recovering") return { cancel };
  if (session.phase === "normal") {
    if (session.drill === "mqtt" && !state.mqtt) return { cancel };
    return { cancel, trigger: { ...bound, action: "trigger" } as const };
  }
  const restore = { ...bound, action: "restore" } as const;
  if (
    session.drill !== "air" ||
    session.service !== "proposed" ||
    !session.proposalId ||
    session.approvalExpiresAt === null ||
    now >= session.approvalExpiresAt ||
    session.pressureBar === null ||
    session.pressureBar >= 6
  )
    return { cancel, restore };
  return {
    cancel,
    restore,
    approve: {
      ...bound,
      action: "approve",
      proposalId: session.proposalId,
      asset: "compressor-001",
    } as const,
  };
}
