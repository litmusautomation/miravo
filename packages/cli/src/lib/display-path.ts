import { isAbsolute, relative } from "node:path";

/** Path relative to cwd when it stays inside it; otherwise the absolute path (never `../../..`). */
export function displayPath(path: string): string {
  const rel = relative(process.cwd(), path);
  return rel.startsWith("..") || isAbsolute(rel) ? path : rel;
}
