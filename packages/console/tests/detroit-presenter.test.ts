import { expect, test } from "bun:test";
import { presenterActions } from "../src/floor/layouts/acme-detroit/presenter-actions";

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
const state = { enabled: true, runId: proposal.runId, mqtt: true, session: proposal };

test("no start is offered without an enabled run and authenticated login", () => {
  const idle = { ...state, session: null };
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
  expect(presenterActions(state, "other", 69_999)).toEqual({});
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
