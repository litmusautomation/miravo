import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MiravoError } from "@miravo/shared";
import { resolveMiravoId } from "./miravo-id.ts";

describe("resolveMiravoId", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "miravo-id-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("generates one id per home, persists it, and returns it on every call", async () => {
    const first = await resolveMiravoId(home);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(await resolveMiravoId(home)).toBe(first);
    expect(await Bun.file(join(home, "miravo-id")).text()).toBe(`${first}\n`);

    const other = await mkdtemp(join(tmpdir(), "miravo-id-other-"));
    try {
      expect(await resolveMiravoId(other)).not.toBe(first);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  test("reads an id another process saved", async () => {
    const saved = "0b8f2c1e-7a4d-4e5f-9a1b-2c3d4e5f6a7b";
    await writeFile(join(home, "miravo-id"), `${saved}\n`);
    expect(await resolveMiravoId(home)).toBe(saved);
  });

  test("rejects a corrupt id file with a fix", async () => {
    await writeFile(join(home, "miravo-id"), "not-an-id\n");
    const error = await resolveMiravoId(home).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(MiravoError);
    expect((error as MiravoError).message).toContain('Invalid Miravo id "not-an-id"');
    expect((error as MiravoError).fix).toContain(`Delete ${join(home, "miravo-id")}`);
  });
});
