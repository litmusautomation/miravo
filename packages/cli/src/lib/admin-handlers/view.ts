import { parseViewCommandRequest } from "../admin-responses.ts";
import type { AdminRouteContext, RouteInput } from "../admin-router.ts";
import { viewControlCorsHeaders } from "../view-control.ts";

function handleViewPreflight(_input: RouteInput, ctx: AdminRouteContext): Response {
  return new Response(null, {
    status: 204,
    headers: {
      ...viewControlCorsHeaders(ctx.request),
      "access-control-allow-methods": "POST",
      "access-control-allow-headers": "Authorization, Content-Type",
      "cache-control": "no-store",
    },
  });
}

async function handleViewCommand(_input: RouteInput, ctx: AdminRouteContext): Promise<unknown> {
  const parsed = await parseViewCommandRequest(ctx.request, viewControlCorsHeaders(ctx.request));
  if (parsed instanceof Response) return parsed;
  return ctx.engine.execute(parsed);
}

export { handleViewCommand, handleViewPreflight };
