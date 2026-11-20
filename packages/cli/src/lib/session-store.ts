import { SESSION_COOKIE_NAME } from "@miravo/shared/admin";

// ---------------------------------------------------------------------------
// Session types
// ---------------------------------------------------------------------------

export interface Session {
  readonly id: string;
  readonly username: string;
  readonly createdAt: number;
}

export interface SessionStore {
  create(username: string): Session;
  validate(sessionId: string): Session | null;
  destroy(sessionId: string): void;
  clear(): void;
  readonly size: number;
}

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_TTL_SECONDS = 24 * 60 * 60;
const SWEEP_THRESHOLD = 50;
const VALIDATE_SWEEP_LIMIT = 5;
const MAX_SESSIONS = 100;

// ---------------------------------------------------------------------------
// Session store
// ---------------------------------------------------------------------------

export function createSessionStore(): SessionStore {
  const sessions = new Map<string, Session>();

  function sweepExpired(limit = Number.POSITIVE_INFINITY, skipId?: string): void {
    const now = Date.now();
    let inspected = 0;
    for (const [id, s] of sessions) {
      if (id === skipId) continue;
      if (now - s.createdAt > SESSION_TTL_MS) sessions.delete(id);
      inspected++;
      if (inspected >= limit) break;
    }
  }

  return {
    create(username: string): Session {
      if (sessions.size >= SWEEP_THRESHOLD) sweepExpired();
      if (sessions.size >= MAX_SESSIONS) {
        let oldest: Session | undefined;
        for (const session of sessions.values()) {
          if (!oldest || session.createdAt < oldest.createdAt) oldest = session;
        }
        if (oldest) sessions.delete(oldest.id);
      }
      const session: Session = {
        id: crypto.randomUUID(),
        username,
        createdAt: Date.now(),
      };
      sessions.set(session.id, session);
      return session;
    },

    validate(sessionId: string): Session | null {
      const session = sessions.get(sessionId);
      if (!session) return null;
      if (Date.now() - session.createdAt > SESSION_TTL_MS) {
        sessions.delete(sessionId);
        return null;
      }
      sweepExpired(VALIDATE_SWEEP_LIMIT, sessionId);
      return session;
    },

    destroy(sessionId: string): void {
      sessions.delete(sessionId);
    },

    clear(): void {
      sessions.clear();
    },

    get size(): number {
      return sessions.size;
    },
  };
}

/** Build a Set-Cookie header value for a new session. */
export function buildSessionCookie(sessionId: string, request?: Request | undefined): string {
  return `${SESSION_COOKIE_NAME}=${sessionId}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_SECONDS}${secureCookieSuffix(request)}`;
}

/** Build a Set-Cookie header value that clears the session cookie. */
export function buildClearCookie(request?: Request | undefined): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secureCookieSuffix(request)}`;
}

/** Extract the session ID from the Cookie header of a request. Returns null if absent. */
export function extractSessionId(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.split("=");
    if (key?.trim() === SESSION_COOKIE_NAME) {
      const value = rest.join("=").trim();
      if (value.length > 0) return value;
    }
  }
  return null;
}

function secureCookieSuffix(request: Request | undefined): string {
  if (!request) return "";
  const proto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  if (proto === "https") return "; Secure";
  try {
    return new URL(request.url).protocol === "https:" ? "; Secure" : "";
  } catch {
    return "";
  }
}
