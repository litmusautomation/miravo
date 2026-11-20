const LOG_TAIL_LINES = 8;
const FIX_TEXT = /^fix:\s*(.+)$/i;

const PORT_FLAGS: ReadonlyArray<{ readonly pattern: RegExp; readonly label: string }> = [
  { pattern: /mqtt/i, label: "MQTT, -p/--mqtt-port" },
  { pattern: /opc\s*-?ua/i, label: "OPC UA, --opcua-port" },
  { pattern: /modbus/i, label: "Modbus, --modbus-port" },
  { pattern: /admin/i, label: "Admin, --admin-port" },
];

interface StartupFailure {
  readonly cause: string | undefined;
  readonly fix: string | undefined;
  /** Brief mention of other distinct errors, e.g. "MQTT port 41883 in use". */
  readonly also: string | undefined;
  readonly tail: string;
}

interface ErrorEntry {
  readonly text: string;
  readonly fix: string | undefined;
}

function cleanLogLine(line: string): string {
  const trimmed = line.trim();
  let text = /^error:/i.test(trimmed)
    ? trimmed.replace(/^error:\s*/i, "")
    : trimmed.replace(/^(?:error|warn|info|start)\b:?\s*(?:[A-Za-z][\w ]*:\s+)?/, "");
  const contextAt = text.search(/\s\{"context":/);
  if (contextAt >= 0) text = text.slice(0, contextAt);
  return text.trim();
}

function isErrorLine(line: string): boolean {
  return /^error\b/i.test(line.trim());
}

function contextFix(line: string): string | undefined {
  const at = line.search(/\s\{"context":/);
  if (at < 0) return undefined;
  try {
    const parsed = JSON.parse(line.slice(at).trim()) as { fix?: unknown };
    return typeof parsed.fix === "string" ? parsed.fix : undefined;
  } catch {
    return undefined;
  }
}

function portConflictPort(text: string): string | undefined {
  const match = /port (\d+) is already in use|EADDRINUSE\D+(\d+)/i.exec(text);
  return match?.[1] ?? match?.[2];
}

function portConflictFix(text: string): string | undefined {
  const port = portConflictPort(text);
  if (port === undefined) return undefined;
  const label = PORT_FLAGS.find((flag) => flag.pattern.test(text))?.label;
  const name = label ? `Port ${port} (${label})` : `Port ${port}`;
  return `${name} is in use. Pick another port or stop the process using it.`;
}

function briefError(text: string): string {
  const port = portConflictPort(text);
  if (port !== undefined) {
    const name = PORT_FLAGS.find((flag) => flag.pattern.test(text))?.label.split(",")[0];
    return `${name ? `${name} port` : "port"} ${port} in use`;
  }
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

/** Condense a detached child's log into a root cause, the fix for that cause, and a short tail. */
export function summarizeStartupFailure(logText: string): StartupFailure {
  const lines = logText.split("\n").filter((line) => line.trim().length > 0);
  const entries: ErrorEntry[] = [];
  lines.forEach((line, index) => {
    if (!isErrorLine(line) || FIX_TEXT.test(cleanLogLine(line))) return;
    const nextFix = FIX_TEXT.exec(cleanLogLine(lines[index + 1] ?? ""))?.[1];
    entries.push({ text: cleanLogLine(line), fix: contextFix(line) ?? nextFix });
  });
  const first = entries[0];
  const cause = first?.text;

  const kept: string[] = [];
  for (const line of lines) {
    const text = cleanLogLine(line);
    if (text.length === 0 || (cause !== undefined && text.includes(cause)) || /^fix:/i.test(text))
      continue;
    if (kept.some((seen) => text.includes(seen))) continue;
    kept.push(text);
  }

  const wrapsCause = (entry: ErrorEntry): boolean =>
    cause !== undefined && entry !== first && entry.text.includes(cause);
  const others = entries.filter(
    (entry) =>
      entry !== first &&
      !wrapsCause(entry) &&
      !entries.some(
        (inner) => inner !== entry && inner !== first && entry.text.includes(inner.text),
      ),
  );
  const causeBrief = cause === undefined ? undefined : briefError(cause);
  const also = [...new Set(others.map((entry) => briefError(entry.text)))]
    .filter((brief) => brief !== causeBrief)
    .join("; ");
  return {
    cause,
    fix:
      (cause ? portConflictFix(cause) : undefined) ?? first?.fix ?? entries.find(wrapsCause)?.fix,
    also: also.length > 0 ? also : undefined,
    tail: kept.slice(-LOG_TAIL_LINES).join("\n"),
  };
}
