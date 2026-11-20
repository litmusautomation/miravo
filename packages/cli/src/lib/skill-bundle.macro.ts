import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

/** Bun macro: runs at bundle time and inlines `skills/miravo` so compiled binaries need no disk access. */
export function readSkillFiles(): Array<{ path: string; content: string }> {
  const root = resolve(import.meta.dir, "..", "..", "..", "..", "skills", "miravo");
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = join(entry.parentPath, entry.name);
      return {
        path: relative(root, file).split("\\").join("/"),
        content: readFileSync(file, "utf8"),
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}
