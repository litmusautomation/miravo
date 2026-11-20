import { describe, expect, test } from "bun:test";
import {
  assertRuntimeLinkAllowsEngineCommand,
  CommandBlockedByRuntimeLink,
  commandBlockedReason,
} from "../src/lib/runtime-link.ts";
import type { RuntimeConnectionState } from "../src/stores/engine-store.ts";

describe("runtime-link", () => {
  test("commandBlockedReason: live is open; others block with stable messages", () => {
    const states: RuntimeConnectionState[] = [
      "booting",
      "live",
      "reconnecting",
      "resyncing",
      "unauthenticated",
      "fatal",
    ];
    for (const s of states) {
      const r = commandBlockedReason(s);
      if (s === "live") {
        expect(r).toBeNull();
      } else {
        expect(r).toBeTruthy();
      }
    }
    expect(commandBlockedReason("fatal")).toContain("error screen");
    expect(commandBlockedReason("unauthenticated")).toContain("Session");
  });

  test("assertRuntimeLinkAllowsEngineCommand", () => {
    expect(() => assertRuntimeLinkAllowsEngineCommand("reconnecting")).toThrow(
      CommandBlockedByRuntimeLink,
    );
    assertRuntimeLinkAllowsEngineCommand("live");
  });
});
