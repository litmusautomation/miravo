import { randomUUID } from "node:crypto";
import { link, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveMiravoHome } from "@miravo/core";
import { MiravoError } from "@miravo/shared";

const MIRAVO_ID_FILE = "miravo-id";
const MIRAVO_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const idByHome = new Map<string, Promise<string>>();

export function resolveMiravoId(home: string = resolveMiravoHome()): Promise<string> {
  let id = idByHome.get(home);
  if (!id) {
    id = readOrCreateMiravoId(home);
    id.catch(() => idByHome.delete(home));
    idByHome.set(home, id);
  }
  return id;
}

async function readOrCreateMiravoId(home: string): Promise<string> {
  const path = join(home, MIRAVO_ID_FILE);
  const file = Bun.file(path);
  if (await file.exists()) {
    const saved = (await file.text()).trim();
    if (MIRAVO_ID_PATTERN.test(saved)) return saved;
    throw new MiravoError(
      `Invalid Miravo id "${saved}" in ${path}.`,
      `Delete ${path} to generate a new one. Resources stamped with the old id are then only removed by a cleanup across all instances.`,
    );
  }
  const generated = randomUUID();
  const draft = `${path}.${process.pid}.tmp`;
  try {
    await mkdir(home, { recursive: true });
    await writeFile(draft, `${generated}\n`);
    await link(draft, path);
    return generated;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return readOrCreateMiravoId(home);
    throw new MiravoError(
      `Cannot save the Miravo id to ${path}: ${(error as Error).message}.`,
      `Check that ${home} is writable, or set MIRAVO_HOME to a writable directory.`,
    );
  } finally {
    await rm(draft, { force: true });
  }
}
