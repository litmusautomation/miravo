import type { RestoreSummary } from "./types.ts";

const RESTORED_PREFIX = "Restored saved state:";
const DISCARDED_PREFIX = "Saved state discarded for template";

/** One-line notice printed when `miravo start` restores a saved snapshot. */
export function restoredNotice(summary: RestoreSummary): string {
  return `${RESTORED_PREFIX} ${summary.assetCount} assets (from ${summary.stateFilePath}). Start fresh with --fresh.`;
}

/** One-line notice naming a saved template whose state was not restored, and why. */
export function discardedNotice(info: {
  readonly templateId: string;
  readonly templatePath: string;
  readonly reason: "changed" | "not-found";
  readonly loadedAs?: string | undefined;
}): string {
  const changed =
    info.loadedAs === undefined
      ? "template file changed since it was saved. Loaded fresh."
      : `template id changed to '${info.loadedAs}' since it was saved. Loaded fresh.`;
  const why =
    info.reason === "changed" ? changed : `template file not found at ${info.templatePath}.`;
  return `${DISCARDED_PREFIX} '${info.templateId}': ${why}`;
}

const NOTICE_PATTERN = new RegExp(`(?:${RESTORED_PREFIX}|${DISCARDED_PREFIX})[^"\\n]*`);

/** Persistence notices a detached child wrote to its log, for the `start -d` summary. */
export function extractPersistenceNotices(logText: string): string[] {
  return logText
    .split("\n")
    .map((line) => NOTICE_PATTERN.exec(line)?.[0])
    .filter((notice): notice is string => notice !== undefined);
}
