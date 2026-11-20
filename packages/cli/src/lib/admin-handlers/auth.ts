import type { ChangePasswordRequest, LoginRequest, LoginResponse } from "@miravo/shared";
import { type AuthStatusResponse, ChangePasswordResponseSchema, MiravoError } from "@miravo/shared";
import { ADMIN_USERNAME } from "@miravo/shared/admin";
import { errorResponse } from "../admin-responses.ts";
import type { AdminRouteContext, RouteInput } from "../admin-router.ts";
import { buildClearCookie, buildSessionCookie } from "../session-store.ts";

const LOGIN_WINDOW_MS = 60_000;
const MAX_FAILED_LOGINS = 8;
const MAX_LOGIN_FAILURE_KEYS = 1000;
const loginFailures = new Map<string, { count: number; resetAt: number }>();

function authFailureKey(peerAddress: string | undefined, username: string): string {
  const normalizedUsername = username.toLowerCase();
  return peerAddress ? `${peerAddress}:${normalizedUsername}` : normalizedUsername;
}

function loginKey(ctx: AdminRouteContext, username: string): string {
  return authFailureKey(ctx.server.requestIP(ctx.request)?.address, username);
}

function isAuthRateLimited(key: string): boolean {
  const entry = loginFailures.get(key);
  if (!entry) return false;
  if (Date.now() > entry.resetAt) {
    loginFailures.delete(key);
    return false;
  }
  return entry.count >= MAX_FAILED_LOGINS;
}

function recordAuthFailure(key: string): void {
  const now = Date.now();
  for (const [entryKey, entry] of loginFailures) {
    if (now > entry.resetAt) loginFailures.delete(entryKey);
  }

  const existing = loginFailures.get(key);
  if (!existing) {
    if (loginFailures.size >= MAX_LOGIN_FAILURE_KEYS) {
      const oldest = loginFailures.keys().next().value;
      if (oldest) loginFailures.delete(oldest);
    }
    loginFailures.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return;
  }
  loginFailures.set(key, { count: existing.count + 1, resetAt: existing.resetAt });
}

function clearAuthFailures(key: string): void {
  loginFailures.delete(key);
}

function resetAuthFailuresForTest(): void {
  loginFailures.clear();
}

async function handleAuthStatus(
  _input: RouteInput,
  ctx: AdminRouteContext,
): Promise<AuthStatusResponse> {
  if (ctx.auth.anonymousMode) {
    return { authenticated: true, username: "anonymous" };
  }
  if (ctx.session) {
    return { authenticated: true, username: ctx.session.username };
  }
  if (ctx.basicAuthUsername) {
    return { authenticated: true, username: ctx.basicAuthUsername };
  }
  const basicAuth = await ctx.resolveBasicAuth();
  if (basicAuth.status === "ok") {
    return { authenticated: true, username: basicAuth.username };
  }
  return { authenticated: false };
}

async function handleLogin(input: RouteInput, ctx: AdminRouteContext): Promise<Response> {
  if (ctx.auth.anonymousMode) {
    const session = ctx.auth.sessionStore.create("anonymous");
    return new Response(
      JSON.stringify({ ok: true, changePassword: false } satisfies LoginResponse),
      {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "set-cookie": buildSessionCookie(session.id, ctx.request),
          "cache-control": "no-store",
        },
      },
    );
  }

  const body = input.body as LoginRequest;
  const key = loginKey(ctx, body.username);
  if (isAuthRateLimited(key)) {
    return errorResponse(
      "UNAUTHORIZED",
      "Too many login attempts.",
      "Wait before trying again.",
      undefined,
      429,
    );
  }
  if (body.username !== ADMIN_USERNAME) {
    recordAuthFailure(key);
    return errorResponse("UNAUTHORIZED", "Invalid credentials.", "Check username and password.");
  }

  const passwordValid = await ctx.auth.verifyPassword(body.password);
  if (!passwordValid) {
    recordAuthFailure(key);
    return errorResponse("UNAUTHORIZED", "Invalid credentials.", "Check username and password.");
  }

  clearAuthFailures(key);
  const session = ctx.auth.sessionStore.create(ADMIN_USERNAME);
  return new Response(JSON.stringify({ ok: true, changePassword: ctx.auth.isDefaultPassword }), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "set-cookie": buildSessionCookie(session.id, ctx.request),
      "cache-control": "no-store",
    },
  });
}

function handleLogout(_input: RouteInput, ctx: AdminRouteContext): Response {
  if (ctx.sessionId) {
    ctx.auth.sessionStore.destroy(ctx.sessionId);
    ctx.wsHub?.closeSession(ctx.sessionId);
  }

  return new Response(JSON.stringify(ChangePasswordResponseSchema.parse({ ok: true })), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "set-cookie": buildClearCookie(ctx.request),
      "cache-control": "no-store",
    },
  });
}

async function handlePasswordChange(input: RouteInput, ctx: AdminRouteContext): Promise<Response> {
  const body = input.body as ChangePasswordRequest;

  try {
    await ctx.auth.changePassword(body.oldPassword, body.newPassword);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Password change failed";
    const hint = error instanceof MiravoError ? error.fix : "Check old password.";
    return errorResponse("INVALID_REQUEST", message, hint);
  }

  ctx.auth.sessionStore.clear();
  ctx.wsHub?.closeAuthenticatedSessions();
  const session = ctx.auth.sessionStore.create(ADMIN_USERNAME);
  return new Response(JSON.stringify(ChangePasswordResponseSchema.parse({ ok: true })), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "set-cookie": buildSessionCookie(session.id, ctx.request),
      "cache-control": "no-store",
    },
  });
}

export {
  authFailureKey,
  clearAuthFailures,
  handleAuthStatus,
  handleLogin,
  handleLogout,
  handlePasswordChange,
  isAuthRateLimited,
  recordAuthFailure,
  resetAuthFailuresForTest,
};
