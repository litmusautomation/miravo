import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ProtocolAdapterError } from "@miravo/shared";

const STANDARD_NODESET_FILE = "Opc.Ua.NodeSet2.xml";

function isCompiledStandalone(entrypoint: string): boolean {
  const normalized = entrypoint.replace(/\\/g, "/");
  return (
    normalized.startsWith("/$bunfs/") ||
    normalized.startsWith("/~BUN/root/") ||
    /^[A-Za-z]:\/~BUN\/root\//.test(normalized)
  );
}

/**
 * Compiled standalone binary: node-opcua cannot find its nodesets inside the bundle, so the release
 * archive ships `nodesets/` next to the executable. Returns that path, or fails fast when it is missing.
 * Dev / `bun run`: returns undefined so node-opcua resolves the nodeset from node_modules.
 */
export function resolveBundledStandardNodesetPath(
  executablePath: string,
  entrypoint: string = Bun.main,
): string | undefined {
  const candidate = resolve(dirname(executablePath), "nodesets", STANDARD_NODESET_FILE);
  if (existsSync(candidate)) return candidate;
  if (!isCompiledStandalone(entrypoint)) return undefined;
  throw new ProtocolAdapterError(
    "opcua",
    `OPC UA standard nodeset not found at ${candidate}.`,
    "Reinstall Miravo (the release archive, npm package and Docker image ship nodesets/ next to the binary). If you passed --opcua, drop it; a template that declares OPC UA needs the nodesets.",
  );
}
