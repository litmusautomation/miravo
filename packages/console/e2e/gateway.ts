import type { ServerWebSocket } from "bun";

type Frame = string | Buffer;

export interface LoggedRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}

export type HttpHook = (
  request: Request,
  forward: () => Promise<Response>,
) => Promise<Response | undefined> | Response | undefined;

export class ServerLink {
  private socket: WebSocket | undefined;
  private handler: ((frame: Frame) => void) | undefined;
  private readonly backlog: Frame[] = [];

  constructor(route: SocketRoute, url: string, headers: Record<string, string>) {
    const socket = new WebSocket(url, { headers } as unknown as string[]);
    socket.binaryType = "nodebuffer" as BinaryType;
    this.socket = socket;
    socket.onopen = () => {
      for (const frame of this.backlog.splice(0)) socket.send(frame);
    };
    socket.onmessage = (event) => {
      const frame = event.data as Frame;
      if (this.handler) this.handler(frame);
      else route.send(frame);
    };
    socket.onclose = () => {
      if (this.socket === socket) route.close();
    };
  }

  onMessage(handler: (frame: Frame) => void): this {
    this.handler = handler;
    return this;
  }

  send(frame: Frame): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(frame);
    else this.backlog.push(frame);
  }

  close(): void {
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }
}

export class SocketRoute {
  server: ServerLink | undefined;
  private clientHandler: ((frame: Frame) => void) | undefined;

  constructor(
    readonly url: string,
    private readonly client: ServerWebSocket<SocketData>,
    private readonly upstream: { url: string; headers: Record<string, string> },
  ) {}

  send(frame: Frame): void {
    this.client.send(frame);
  }

  close(): void {
    this.server?.close();
    this.client.close();
  }

  connectToServer(): ServerLink {
    this.server ??= new ServerLink(this, this.upstream.url, this.upstream.headers);
    return this.server;
  }

  onMessage(handler: (frame: Frame) => void): void {
    this.clientHandler = handler;
  }

  fromClient(frame: Frame): void {
    if (this.clientHandler) this.clientHandler(frame);
    else this.server?.send(frame);
  }

  clientClosed(): void {
    this.server?.close();
  }
}

interface SocketData {
  readonly kind: "route" | "proxy";
  route?: SocketRoute;
  upstream?: WebSocket;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly protocols: string[];
  pending: Frame[];
}

export interface Gateway {
  url: string;
  readonly requests: LoggedRequest[];
  http: HttpHook | undefined;
  onSocket: ((route: SocketRoute) => void) | undefined;
  close(): void;
}

const STRIPPED = new Set([
  "host",
  "connection",
  "content-length",
  "accept-encoding",
  "transfer-encoding",
]);

export function startGateway(consoleUrl: string): Gateway {
  const upstream = new URL(consoleUrl);
  const requests: LoggedRequest[] = [];
  const state: Gateway = {
    url: "",
    requests,
    http: undefined,
    onSocket: undefined,
    close: () => server.stop(true),
  };

  const server = Bun.serve<SocketData>({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request, srv) {
      const url = new URL(request.url);
      if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
        const headers: Record<string, string> = {};
        const cookie = request.headers.get("cookie");
        if (cookie) headers.cookie = cookie;
        const origin = request.headers.get("origin");
        if (origin) headers.origin = origin;
        const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
        const kind = url.pathname === "/api/ws" ? "route" : "proxy";
        const data: SocketData = {
          kind,
          path: url.pathname + url.search,
          headers,
          protocols,
          pending: [],
        };
        const ok = srv.upgrade(request, {
          data,
          headers:
            protocols[0] && kind === "proxy"
              ? { "sec-websocket-protocol": protocols[0] }
              : undefined,
        });
        return ok ? undefined : new Response("upgrade failed", { status: 400 });
      }

      const body =
        request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
      requests.push({ method: request.method, path: url.pathname + url.search, body });
      const target = `${upstream.origin}${url.pathname}${url.search}`;
      const forward = async (): Promise<Response> => {
        const headers = new Headers();
        for (const [name, value] of request.headers)
          if (!STRIPPED.has(name)) headers.set(name, value);
        headers.set("accept-encoding", "identity");
        const response = await fetch(target, {
          method: request.method,
          headers,
          body: body === "" ? undefined : body,
          redirect: "manual",
        });
        const out = new Headers(response.headers);
        out.delete("content-length");
        out.delete("content-encoding");
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers: out,
        });
      };
      const hooked = state.http
        ? await state.http(
            new Request(request.url, {
              method: request.method,
              headers: request.headers,
              body: body === "" ? undefined : body,
            }),
            forward,
          )
        : undefined;
      return hooked ?? forward();
    },
    websocket: {
      open(ws) {
        const { data } = ws;
        const upstreamUrl = `ws://${upstream.host}${data.path}`;
        if (data.kind === "route") {
          const route = new SocketRoute(`ws://localhost:${server.port}${data.path}`, ws, {
            url: upstreamUrl,
            headers: data.headers,
          });
          data.route = route;
          if (state.onSocket) state.onSocket(route);
          else route.connectToServer();
          return;
        }
        const socket = new WebSocket(upstreamUrl, {
          headers: data.headers,
          protocols: data.protocols,
        } as unknown as string[]);
        data.upstream = socket;
        socket.onopen = () => {
          for (const frame of data.pending.splice(0)) socket.send(frame);
        };
        socket.onmessage = (event) => ws.send(event.data as Frame);
        socket.onclose = () => ws.close();
      },
      message(ws, frame) {
        const { data } = ws;
        if (data.kind === "route") data.route?.fromClient(frame);
        else if (data.upstream?.readyState === WebSocket.OPEN) data.upstream.send(frame);
        else data.pending.push(frame);
      },
      close(ws) {
        ws.data.route?.clientClosed();
        ws.data.upstream?.close();
      },
    },
  });
  state.url = `http://localhost:${server.port}`;
  return state;
}
