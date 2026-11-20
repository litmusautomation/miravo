import { toast } from "sonner";
import type { TestLeConnectionResult } from "@/lib/integration-api";

function humanizeConnectionTestError(raw: string): { message: string; description?: string } {
  const t = raw.trim();
  if (t.length === 0) {
    return { message: "Connection test failed with no details from the server." };
  }

  const lower = t.toLowerCase();

  if (t.includes("timed out")) {
    return {
      message: "Litmus Edge did not respond in time.",
      description: "Check the hostname, VPN or firewall, and that the device is online.",
    };
  }

  if (/\b401\b/.test(t) || /\b403\b/.test(t) || lower.includes("unauthorized")) {
    return {
      message: "The API token was rejected.",
      description:
        "Create or copy a valid token in Litmus Edge and paste it into the API token field.",
    };
  }

  if (/\b404\b/.test(t) && (lower.includes("sysinfo") || lower.includes("/sysinfo/"))) {
    return {
      message: "This Litmus Edge host or version does not expose the system info API.",
      description:
        "Confirm the hostname and that Litmus Edge is running a build with GET /sysinfo/devinfo.",
    };
  }

  if (
    lower.includes("econnrefused") ||
    lower.includes("connection refused") ||
    lower.includes("enotfound") ||
    lower.includes("getaddrinfo") ||
    (lower.includes("failed") && lower.includes("fetch"))
  ) {
    return {
      message: "Could not reach the Litmus Edge host.",
      description:
        "Check the hostname or IP, TLS, and that this computer can reach the edge network.",
    };
  }

  if (t.includes("Session expired")) {
    return { message: "Your session expired. Sign in again, then retry the connection test." };
  }

  if (lower.includes("factory not found")) {
    return { message: "That target was removed. Close the dialog and refresh the list." };
  }

  if (lower.includes("unsupported integration") && lower.includes("connection")) {
    return {
      message: "This integration type does not support connection tests yet.",
      description: "Use Litmus Edge for remote apply and connection testing.",
    };
  }

  if (lower.includes("invalid request body") || lower.includes("api token is required")) {
    return {
      message: "Some required fields are missing or invalid.",
      description: "Fill in hostname, source host (Miravo), and API token (for new targets).",
    };
  }

  const stripped = t.replace(/^LE\s+\S+\s+/i, "").trim();
  const shortDetail = stripped.length > 0 && stripped.length <= 220 ? stripped : truncate(t, 200);

  return {
    message: "Could not verify the connection to Litmus Edge.",
    description: shortDetail,
  };
}

function truncate(s: string, max: number): string {
  const oneLine = s.replace(/\s+/g, " ").trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}

export function toastLeConnectionTestResult(result: TestLeConnectionResult): void {
  if (result.connected) {
    const version = result.litmusEdgeVersion ? ` Litmus Edge v${result.litmusEdgeVersion}.` : "";
    if (result.warning) {
      toast.warning(`Connected to ${result.hostname}.${version}`, { description: result.warning });
      return;
    }
    toast.success(`Connected to ${result.hostname}.${version}`);
    return;
  }
  const { message, description } = humanizeConnectionTestError(result.error);
  toast.error(message, description ? { description } : undefined);
}

export function toastLeConnectionTestFailure(err: unknown): void {
  const raw = err instanceof Error ? err.message : String(err);
  const { message, description } = humanizeConnectionTestError(raw);
  toast.error(message, description ? { description } : undefined);
}
