import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("the demo launcher leaves an existing manual installation alone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "detroit-manual-"));
  try {
    const script = join(dir, "demo.sh");
    await Bun.write(script, Bun.file(join(import.meta.dir, "demo.sh")));
    const settings = join(dir, ".env");
    const manual = "COMPOSE_PROJECT_NAME=my-site\nLE_ADMIN_PASSWORD=manual-only\n";
    await Bun.write(settings, manual);
    for (const args of [[], ["credentials"]]) {
      const result = Bun.spawnSync(["sh", script, ...args]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("Existing .env");
      expect(result.stdout.toString()).toBe("");
      expect(await Bun.file(settings).text()).toBe(manual);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
