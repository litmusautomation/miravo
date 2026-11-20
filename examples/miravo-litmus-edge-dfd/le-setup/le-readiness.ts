/**
 * Phase 1: LE readiness gate.
 *
 * Polls GET /boot until {"status":"ready"} is returned.
 * This is the boot-router gate only. Setup still probes auth, analytics, and
 * stats afterwards because `/boot` flips ready before every business API is
 * consistently usable.
 */

import type { LEClient } from "./http.js";
import { log, poll } from "./retry.js";

export async function waitForLE(client: LEClient): Promise<void> {
  log("readiness", "phase 1: waiting for Litmus Edge boot signal");

  await poll(
    async () => {
      try {
        const { status, data } = await client.get<{ status?: string }>("/boot");
        return status === 200 && data?.status === "ready";
      } catch {
        return false;
      }
    },
    { intervalMs: 2_000, timeoutMs: 5 * 60 * 1_000, label: "readiness/boot" },
  );

  log("readiness", "LE boot signal ready");
}
