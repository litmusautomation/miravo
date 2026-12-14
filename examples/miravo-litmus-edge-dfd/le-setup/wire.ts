import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WireObservation } from "./wire-client.ts";
import type { WireRoute } from "./wire-routes.ts";

/** A child bounds client SDK operations that cannot be cancelled, including OPC UA PKI initialization. */
export async function observeWire(
  routes: WireRoute[],
  timeout = 10000,
): Promise<WireObservation[]> {
  if (!routes.length || !Number.isInteger(timeout) || timeout < 1 || timeout > 30000)
    throw new Error("Specify Detroit routes and a timeout of 1–30000 ms.");
  const dir = await mkdtemp(join(tmpdir(), "detroit-wire-"));
  try {
    let reply: { samples?: WireObservation[]; error?: string } | undefined;
    const worker = Bun.spawn(
      [process.execPath, "--no-install", join(import.meta.dir, "wire-client.ts")],
      {
        cwd: dir,
        env: {
          HOME: dir,
          XDG_CONFIG_HOME: dir,
          PATH: Bun.env.PATH,
          NODE_PATH: join(import.meta.dir, "../../../packages/cli/node_modules"),
        },
        stdin: Buffer.from(JSON.stringify({ routes, timeout })),
        stdout: "ignore",
        stderr: "pipe",
        ipc(message) {
          reply = message;
        },
      },
    );
    const timer = setTimeout(() => worker.kill("SIGKILL"), timeout + 2500);
    try {
      const [status, stderr] = await Promise.all([
        worker.exited,
        new Response(worker.stderr).text(),
      ]);
      if (reply?.error) throw new Error(reply.error);
      if (status !== 0 || !reply?.samples || reply.samples.length !== routes.length) {
        const cause = stderr.includes("Cannot find")
          ? "Missing client dependencies. Install the CLI workspace or rebuild le-setup."
          : "Client deadline or startup failure. Check the simulated endpoints and rebuild le-setup.";
        throw new Error(
          `Detroit ${routes.map((r) => r.protocol).join("/")} verification failed. ${cause}`,
        );
      }
      return reply.samples;
    } finally {
      clearTimeout(timer);
      if (worker.exitCode === null) worker.kill("SIGKILL");
      await worker.exited;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
