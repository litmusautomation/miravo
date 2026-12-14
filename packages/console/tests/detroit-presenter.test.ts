import { expect, test } from "bun:test";
import { presenterView } from "../src/floor/layouts/acme-detroit/presenter-actions";

const proposal = {
  runId: crypto.randomUUID(),
  sessionId: crypto.randomUUID(),
  operator: "sam:9b8d7e610c2e89ef181bcc21",
  mode: "guided",
  drill: "air",
  phase: "active",
  startedAt: 1_000,
  expiresAt: 301_000,
  triggeredAt: 6_000,
  restoredAt: null,
  proposalId: crypto.randomUUID(),
  approvalExpiresAt: 70_000,
  service: "proposed",
  pressureBar: 5.4,
  baselineBar: 7.1,
  reason: "Review proposed service.",
} as const;
const state = {
  enabled: true,
  runId: proposal.runId,
  mqtt: true,
  session: proposal,
  ownsSession: true,
  serverTime: 10_000,
};

function presenterActions(
  snapshot: Parameters<typeof presenterView>[0],
  operator: string,
  time: number,
) {
  return presenterView({ ...snapshot, serverTime: time }, operator, time, time).actions;
}

test("a second admin login can observe but cannot control the owner's session", () => {
  const session = { ...proposal, operator: "admin:A" };
  const observer = { ...state, session, ownsSession: false };
  expect(presenterActions(observer, "admin", 10_000)).toEqual({});
  expect(
    presenterActions({ ...observer, session: { ...session, phase: "normal" } }, "admin", 10_000),
  ).toEqual({});
  expect(presenterActions({ ...state, session }, "admin", 10_000).approve?.proposalId).toBe(
    proposal.proposalId,
  );
});

test("browser skew cannot shorten approval or remove cancellation before the server deadline", () => {
  const fast = state.serverTime + 65_000;
  const initial = presenterView(state, "sam", fast, fast);
  expect(initial.now).toBe(10_000);
  expect(initial.actions.approve?.proposalId).toBe(proposal.proposalId);
  const lastSecond = { ...state, serverTime: proposal.expiresAt - 1_000 };
  const received = lastSecond.serverTime + 65_000;
  expect(presenterView(lastSecond, "sam", received + 999, received).actions.cancel?.sessionId).toBe(
    proposal.sessionId,
  );
  expect(presenterView(lastSecond, "sam", received + 1_000, received).actions).toEqual({});
});

test("a slow browser cannot keep approval open between polls", () => {
  const nearlyExpired = { ...state, serverTime: proposal.approvalExpiresAt - 500 };
  const received = nearlyExpired.serverTime - 65_000;
  const before = presenterView(nearlyExpired, "sam", received + 499, received);
  expect(before.now).toBe(69_999);
  expect(before.actions.approve?.proposalId).toBe(proposal.proposalId);
  expect(
    presenterView(nearlyExpired, "sam", received + 500, received).actions.approve,
  ).toBeUndefined();
});

test("no start is offered without an enabled run and authenticated login", () => {
  const idle = { ...state, session: null, ownsSession: false };
  expect(presenterActions(idle, "anonymous", 0)).toEqual({});
  expect(presenterActions({ ...idle, enabled: false }, "sam", 0)).toEqual({});
  expect(presenterActions({ ...idle, runId: null }, "sam", 0)).toEqual({});
  expect(presenterActions(idle, "sam", 0)).toEqual({
    start: { action: "start", runId: proposal.runId },
  });
});

test("a manual MQTT trigger needs publication control, and an unattended cycle only offers cancellation", () => {
  const session = {
    ...proposal,
    phase: "normal",
    drill: "mqtt",
    operator: "sam",
    triggeredAt: null,
    proposalId: null,
    approvalExpiresAt: null,
    service: null,
  } as const;
  const bound = { runId: session.runId, sessionId: session.sessionId };
  const cancel = { ...bound, action: "cancel" };
  expect(presenterActions({ ...state, session }, "sam", 5_000)).toEqual({
    cancel,
    trigger: { ...bound, action: "trigger" },
  });
  expect(presenterActions({ ...state, session, mqtt: false }, "sam", 5_000)).toEqual({ cancel });
  expect(
    presenterActions({ ...state, session: { ...session, mode: "unattended" } }, "sam", 5_000),
  ).toEqual({ cancel });
});

test("approval binds the signed-in operator’s live low-pressure proposal to its run and compressor", () => {
  const actions = presenterActions(state, "sam", 69_999);
  expect(actions.approve).toEqual({
    action: "approve",
    runId: proposal.runId,
    sessionId: proposal.sessionId,
    proposalId: proposal.proposalId,
    asset: "compressor-001",
  });
  expect(actions.start).toBeUndefined();
  expect(actions.cancel).toEqual({
    action: "cancel",
    runId: proposal.runId,
    sessionId: proposal.sessionId,
  });
  expect(presenterActions(state, "sam", 301_000)).toEqual({});
  expect(presenterActions(state, "sam", 70_000).approve).toBeUndefined();
  expect(presenterActions({ ...state, ownsSession: false }, "other", 69_999)).toEqual({});
  expect(presenterActions({ ...state, runId: crypto.randomUUID() }, "sam", 69_999)).toEqual({});
  for (const change of [
    { pressureBar: null },
    { pressureBar: 6 },
    { mode: "unattended" },
    { service: "cancelled" },
    { drill: "cooling" },
  ] as const) {
    expect(
      presenterActions({ ...state, session: { ...proposal, ...change } }, "sam", 69_999).approve,
    ).toBeUndefined();
  }
});
