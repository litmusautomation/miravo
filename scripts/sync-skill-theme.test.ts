import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

let root: string | undefined;
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

test("theme check catches stale kit tokens and repairs them", async () => {
  root = await mkdtemp(join(tmpdir(), "miravo-theme-"));
  const script = join(root, "scripts/sync-skill-theme.ts");
  const kit = join(root, "skills/miravo/kit/plant-kit.css");
  await Bun.write(script, Bun.file(new URL("./sync-skill-theme.ts", import.meta.url)));
  await Bun.write(join(root, "packages/shared/src/brand.css"), ":root {--miravo-primary: blue;}");
  await Bun.write(kit, ".mp{--miravo-primary: red;}\n.mp { color: var(--miravo-primary); }");
  const run = (check: boolean) =>
    Bun.spawn([process.execPath, script, ...(check ? ["--check"] : [])], {
      stdout: "pipe",
      stderr: "pipe",
    });
  const before = run(true);
  expect(await before.exited).toBe(1);
  expect(await new Response(before.stderr).text()).toContain("theme is stale");
  expect(await run(false).exited).toBe(0);
  expect(await Bun.file(kit).text()).toContain("--miravo-primary: blue;");
  expect(await run(true).exited).toBe(0);
});
