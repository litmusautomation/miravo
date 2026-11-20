import { timingSafeEqual } from "node:crypto";

function secretsEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  const match = header?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1] ?? null;
}

function stripHostPort(host: string): string {
  const trimmed = host.trim().toLowerCase();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end < 0 ? trimmed : trimmed.slice(1, end);
  }
  const colon = trimmed.lastIndexOf(":");
  if (colon >= 0 && trimmed.indexOf(":") === colon) return trimmed.slice(0, colon);
  return trimmed;
}

function isLoopbackIp(host: string): boolean {
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!v4) return false;
  return (
    v4[1] === "127" &&
    v4.slice(2).every((octet) => {
      const value = Number(octet);
      return Number.isInteger(value) && value >= 0 && value <= 255;
    })
  );
}

/**
 * True for a literal loopback host (`127/8`, `::1`) or exactly `localhost`,
 * with an optional port. Any other hostname fails, which blocks DNS-rebinding
 * access. Doubles as the admin-bind check: binds are plain loopback names.
 */
function isLoopbackHost(hostHeader: string | null): boolean {
  if (!hostHeader) return false;
  const host = stripHostPort(hostHeader);
  return host === "localhost" || isLoopbackIp(host);
}

function isLoopbackPeer(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = address.trim().toLowerCase();
  if (normalized === "::1" || normalized === "0:0:0:0:0:0:0:1") return true;
  const mapped = normalized.startsWith("::ffff:") ? normalized.slice("::ffff:".length) : normalized;
  return isLoopbackIp(mapped);
}

/**
 * True when a request may come from a page on this machine: no Origin (CLI,
 * curl), `null` (file:// pages) or an http(s) loopback origin. Gates tokenless
 * --no-auth control against plain cross-site requests. Not a hard boundary: a
 * sandboxed iframe on any site also sends `null`; acceptable for simulated state.
 */
function isLocalOrigin(origin: string | null): boolean {
  if (origin === null || origin === "null") return true;
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") && isLoopbackHost(url.host);
  } catch {
    return false;
  }
}

/**
 * CORS headers for the control route, on success and error alike: the request
 * Origin is reflected (including `null` for file:// pages) and responses vary
 * by it. The token, not the origin, is the credential. Ordinary admin routes
 * never receive these headers.
 */
function viewControlCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get("origin");
  return origin ? { "access-control-allow-origin": origin, vary: "Origin" } : { vary: "Origin" };
}

export {
  extractBearerToken,
  isLocalOrigin,
  isLoopbackHost,
  isLoopbackPeer,
  secretsEqual,
  viewControlCorsHeaders,
};
