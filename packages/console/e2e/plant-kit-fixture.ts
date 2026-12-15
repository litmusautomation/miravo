import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ServerWebSocket } from "bun";
import { expect } from "./expect";
import { onRelease } from "./fixtures";
import type { Page } from "./page";
import { type FixtureOptions, snapshot } from "./plant-kit-data";

export { event, flowMember, snapshot, tick } from "./plant-kit-data";

const kitDir = fileURLToPath(new URL("../../../skills/miravo/kit/", import.meta.url));

export const FAKE = "fake" as const;
type PortSetting = number | typeof FAKE | undefined;

interface Reply {
  readonly status: number;
  readonly body: unknown;
}

export interface CommandRequest {
  readonly headers: Record<string, string>;
  readonly body: unknown;
}

const cors = { "access-control-allow-origin": "null" };

export class FakePlant {
  readonly requests: CommandRequest[] = [];
  readonly urls: string[] = [];
  connections = 0;
  private reply: Reply = { status: 200, body: { success: true, message: "Speed set to 75." } };
  private socket: ServerWebSocket<{ url: string }> | undefined;
  private resyncSnapshot: ReturnType<typeof snapshot> | undefined;
  private readonly servers: Bun.Server<{ url: string }>[] = [];

  constructor(
    private readonly options: FixtureOptions,
    private readonly reconnect: "snapshot" | "ignore",
  ) {}

  listen(): number {
    const server: Bun.Server<{ url: string }> = Bun.serve<{ url: string }>({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request, srv) => {
        const url = new URL(request.url);
        if (url.pathname === "/api/ws") {
          const wsUrl: string = `ws://127.0.0.1:${server.port}${url.pathname}${url.search}`;
          return srv.upgrade(request, { data: { url: wsUrl } })
            ? undefined
            : new Response("upgrade failed", { status: 400 });
        }
        if (url.pathname !== "/api/view/commands")
          return new Response("not found", { status: 404 });
        if (request.method === "OPTIONS") {
          return new Response(null, {
            status: 204,
            headers: {
              ...cors,
              "access-control-allow-methods": "POST",
              "access-control-allow-headers": "Authorization, Content-Type",
            },
          });
        }
        this.requests.push({
          headers: Object.fromEntries(request.headers),
          body: await request.json(),
        });
        return Response.json(this.reply.body, { status: this.reply.status, headers: cors });
      },
      websocket: {
        open: (ws) => {
          this.socket = ws;
          this.urls.push(ws.data.url);
          this.connections++;
          if (this.connections === 1 || this.reconnect === "snapshot") {
            ws.send(
              JSON.stringify(
                this.resyncSnapshot ??
                  snapshot(
                    this.connections > 1
                      ? { ...this.options, simTime: this.options.reconnectSimTime }
                      : this.options,
                  ),
              ),
            );
          } else ws.close();
        },
        message: () => undefined,
      },
    });
    this.servers.push(server);
    return server.port as number;
  }

  get port(): number {
    return this.servers[0]?.port as number;
  }

  answer(next: Reply): void {
    this.reply = next;
  }

  send(message: unknown): void {
    this.socket?.send(JSON.stringify(message));
  }

  resync(next: ReturnType<typeof snapshot>): void {
    this.resyncSnapshot = next;
    this.socket?.send(JSON.stringify({ type: "runtime:resync-required", revision: 1 }));
  }

  drop(): void {
    this.socket?.close();
  }

  stop(): void {
    for (const server of this.servers) server.stop(true);
  }
}

const dirs: string[] = [];
const fakes: FakePlant[] = [];

function cleanupPlants(): void {
  for (const fake of fakes.splice(0)) fake.stop();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

// The kit reads the admin port from ?port=, its config, or falls back to 8080. Those ports have no server here, so the
// requested socket URL is recorded in the page and the socket itself is pointed at the fake.
const redirectSockets = (target: number) => `(() => {
  const Native = window.WebSocket;
  window.__requestedSockets = [];
  window.WebSocket = new Proxy(Native, {
    construct(Type, args) {
      window.__requestedSockets.push(String(args[0]));
      const url = new URL(String(args[0]));
      url.port = "${target}";
      return new Type(url.toString(), ...args.slice(1));
    },
  });
})();`;

export async function openPlant(
  page: Page,
  port: PortSetting,
  config: Record<string, unknown> = {},
  options: FixtureOptions = {},
  reconnect: "snapshot" | "ignore" = "snapshot",
) {
  const fake = new FakePlant(options, reconnect);
  fakes.push(fake);
  onRelease(cleanupPlants);
  fake.listen();
  const dir = mkdtempSync(join(tmpdir(), "plant-kit-"));
  dirs.push(dir);
  for (const file of ["plant-kit.js", "plant-kit.css"])
    copyFileSync(join(kitDir, file), join(dir, file));
  const real = port === FAKE || config.port === FAKE;
  const mount = {
    template: "demo",
    labels: {},
    ...config,
    ...(config.port === FAKE ? { port: fake.port } : {}),
  };
  writeFileSync(
    join(dir, "view.html"),
    `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="plant-kit.css"><style>body{margin:0}</style></head>
<body><div id="plant"></div><script src="plant-kit.js"></script>
<script>MiravoPlant.mount(document.getElementById("plant"), ${JSON.stringify(mount)});</script>
</body></html>`,
  );
  if (!real) {
    const script = join(dir, "redirect-sockets.js");
    writeFileSync(script, redirectSockets(fake.port));
    page.addInitScriptFile(script);
  }
  const queryPort = port === FAKE ? fake.port : port;
  const query = queryPort === undefined ? "" : `?port=${queryPort}`;
  await page.goto(`${pathToFileURL(join(dir, "view.html")).href}${query}`);
  await expect(page.locator("g.mp-node")).toHaveCount(5);
  return {
    fake,
    port: fake.port,
    send: (message: unknown) => fake.send(message),
    resync: (next: ReturnType<typeof snapshot>) => fake.resync(next),
    drop: () => fake.drop(),
    connections: () => fake.connections,
    requestedSockets: () =>
      real
        ? fake.urls
        : page.evaluate(
            () => (window as Window & { __requestedSockets: string[] }).__requestedSockets,
          ),
  };
}
