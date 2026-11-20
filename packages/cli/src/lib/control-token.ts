import { randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { resolveMiravoHome } from "@miravo/core";
import { MiravoError } from "@miravo/shared";

/** One private control secret per home, independent of factory state and --fresh. */
export function resolveControlToken(): string {
  const home = resolveMiravoHome();
  const path = join(home, "control-token");
  const read = () => {
    if (!lstatSync(path).isFile()) throw new Error("Expected a regular secret file");
    const token = readFileSync(path, "utf8").trim();
    if (!/^[0-9a-f]{64}$/.test(token)) throw new Error("Expected a 256-bit hex secret");
    chmodSync(path, 0o600);
    return token;
  };
  try {
    try {
      return read();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    mkdirSync(home, { recursive: true });
    const draft = `${path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(draft, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
      try {
        linkSync(draft, path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      return read();
    } finally {
      rmSync(draft, { force: true });
    }
  } catch (error) {
    throw new MiravoError(
      `Cannot read or persist the control token at ${path}.`,
      `Check that ${home} is writable and ${path} is a regular 64-hex secret file. Delete only that file to rotate the token, then paste new Connection JSON in your views.`,
      error instanceof Error ? error.message : String(error),
    );
  }
}
