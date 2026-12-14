import { createHash } from "node:crypto";
import { ADMIN_USERNAME } from "@miravo/shared/admin";
import { errorResponse } from "../admin-responses.ts";
import type { AdminRouteContext, RouteInput } from "../admin-router.ts";
import { PresenterConflict } from "../detroit-presenter/conflict.ts";
import { disabledPresenter } from "../detroit-presenter/runtime.ts";

export function handleDetroitPresenter(input: RouteInput, ctx: AdminRouteContext) {
  if (ctx.auth.anonymousMode && ctx.request.method === "GET") return disabledPresenter();
  const login = ctx.session && ctx.auth.sessionStore.validate(ctx.session.id);
  const reader = ctx.request.method === "GET" && ctx.basicAuthUsername === ADMIN_USERNAME;
  if (ctx.auth.anonymousMode || (!reader && login?.username !== ADMIN_USERNAME))
    return errorResponse("UNAUTHORIZED", "Sign in as admin to use the Detroit presenter.");
  if (!ctx.presenter) return disabledPresenter();
  const operator = login
    ? `${login.username}:${createHash("sha256").update(login.id).digest("hex").slice(0, 24)}`
    : "";
  try {
    return ctx.presenter.state(operator, input.body);
  } catch (error) {
    if (error instanceof PresenterConflict)
      return errorResponse("INVALID_REQUEST", error.message, undefined, undefined, 409);
    return errorResponse(
      "INTERNAL_ERROR",
      "Presenter action or recording failed. Check the simulation and audit storage before restarting.",
    );
  }
}
