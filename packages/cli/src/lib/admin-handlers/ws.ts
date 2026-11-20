import { plainResponse } from "../admin-responses.ts";
import type { AdminRouteContext, RouteInput } from "../admin-router.ts";
import { ALL_CHANNELS, type WSClientData } from "../ws-hub.ts";

function handleWebSocketUpgrade(_input: RouteInput, ctx: AdminRouteContext): Response | undefined {
  if (!ctx.wsHub) {
    return plainResponse("WebSocket not available", 503);
  }

  const upgraded = ctx.server.upgrade(ctx.request, {
    data: {
      channels: new Set(ALL_CHANNELS),
      ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      ...(ctx.basicAuthUsername ? { basicAuth: true } : {}),
      ...(ctx.viewTokenAuthorized ? { viewToken: true } : {}),
    } satisfies WSClientData,
  });
  if (!upgraded) {
    return plainResponse("WebSocket upgrade failed", 400);
  }

  return undefined;
}

export { handleWebSocketUpgrade };
