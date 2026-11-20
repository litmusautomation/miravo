import { mkdir, readdir, readlink, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { join } from "node:path";

export function check(condition: unknown, message: string): asserts condition {
  if (!condition)
    throw new Error(
      `${message}. Inspect the retained smoke logs and repair the candidate; do not substitute source execution.`,
    );
}

export function object(value: unknown): Record<string, unknown> {
  check(
    value !== null && typeof value === "object" && !Array.isArray(value),
    "Expected a JSON object",
  );
  return value as Record<string, unknown>;
}

export async function until(
  label: string,
  predicate: () => Promise<boolean>,
  ms = 8000,
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await predicate())) {
    check(Date.now() < end, `Timed out waiting for ${label}`);
    await Bun.sleep(50);
  }
}

export interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface Ready {
  readonly schemaVersion: 1;
  readonly status: "ready";
  readonly pid: number;
  readonly processId: string;
  readonly adminUrl: string;
  readonly protocols: Record<string, string>;
  readonly console: { readonly url: string | null; readonly warning: string | null };
  readonly templateIds: string[];
  readonly seed: number;
  readonly speed: number;
}

export function jsonDocument(text: string): Record<string, unknown> {
  return object(JSON.parse(text));
}

export function jsonOnly(text: string): Record<string, unknown> {
  check(text.trim().split(/\r?\n/).length === 1, "CLI stdout must contain exactly one JSON object");
  return jsonDocument(text);
}

export function endpointPort(endpoint: string): number {
  const url = new URL(endpoint);
  const port = Number(url.port);
  check(
    Number.isInteger(port) && port > 0 && port <= 65535,
    `Endpoint has no positive actual port: ${endpoint}`,
  );
  check(
    url.hostname === "127.0.0.1" || url.hostname === "localhost",
    "Fixture endpoint escaped loopback",
  );
  check(!url.username && !url.password, "Endpoint contains credentials");
  return port;
}

export async function blockPort(port: number): Promise<Server> {
  const server = createServer((socket) => socket.end());
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port, exclusive: true }, resolve);
  });
  return server;
}

export async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

export class Candidate {
  readonly homes = new Set<string>();
  readonly children = new Set<ReturnType<typeof Bun.spawn>>();
  readonly env: Record<string, string> = {};
  readonly password = crypto.randomUUID();
  private sequence = 0;
  private interrupted = false;
  private readonly secrets: string[];

  constructor(
    readonly executable: string,
    readonly cwd: string,
    readonly logs: string,
  ) {
    this.secrets = Object.entries(process.env)
      .filter(
        ([key, value]) =>
          /PASSWORD|TOKEN|SECRET|CREDENTIAL/i.test(key) && value && value.length > 3,
      )
      .map(([, value]) => value as string);
    this.secrets.push(this.password);
    for (const [key, value] of Object.entries(process.env)) {
      if (
        value === undefined ||
        /^(MIRAVO_|NODE_|BUN_|LD_|DYLD_|SNAP7|S7_)/i.test(key) ||
        /PASSWORD|TOKEN|SECRET|CREDENTIAL/i.test(key)
      )
        continue;
      this.env[key] = value;
    }
    Object.assign(this.env, {
      HOME: cwd,
      USERPROFILE: cwd,
      APPDATA: join(cwd, "appdata"),
      LOCALAPPDATA: join(cwd, "localappdata"),
      XDG_CONFIG_HOME: join(cwd, "config"),
      XDG_CACHE_HOME: join(cwd, "cache"),
      XDG_DATA_HOME: join(cwd, "data"),
      MIRAVO_ADMIN_PASSWORD: this.password,
    });
  }

  redact(text: string): string {
    let safe = text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]*@/gi, "$1[redacted]@");
    for (const secret of this.secrets) safe = safe.replaceAll(secret, "[redacted]");
    return safe;
  }

  async run(home: string, args: string[], timeoutMs = 40000): Promise<RunResult> {
    return this.exec([this.executable, ...args], home, timeoutMs);
  }

  interrupt(): void {
    this.interrupted = true;
    for (const child of this.children) child.kill("SIGTERM");
  }

  async exec(
    cmd: string[],
    home: string,
    timeoutMs = 15000,
    inventory = false,
  ): Promise<RunResult> {
    check(!this.interrupted, "Smoke was interrupted or exceeded its wall budget");
    this.homes.add(home);
    await mkdir(home, { recursive: true });
    const child = Bun.spawn(cmd, {
      cwd: this.cwd,
      env: { ...this.env, MIRAVO_HOME: home },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.children.add(child);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);
    const force = setTimeout(() => child.kill("SIGKILL"), timeoutMs + 2000);
    const drain = async (stream: ReadableStream<Uint8Array>): Promise<string> => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return text + decoder.decode();
        text = (text + decoder.decode(value, { stream: true })).slice(-131072);
      }
    };
    try {
      const [stdout, stderr, code] = await Promise.all([
        drain(child.stdout),
        drain(child.stderr),
        child.exited,
      ]);
      if (!inventory)
        await Bun.write(
          join(this.logs, `${++this.sequence}.log`),
          this.redact(JSON.stringify({ cmd, code, timedOut, stdout, stderr }, null, 2)),
        );
      check(!timedOut, `Command ${argsLabel(cmd)} exceeded ${timeoutMs}ms`);
      return { stdout, stderr, code };
    } finally {
      clearTimeout(timer);
      clearTimeout(force);
      this.children.delete(child);
    }
  }

  async api(ready: Ready, path: string, command?: unknown): Promise<Record<string, unknown>> {
    const response = await fetch(`${ready.adminUrl}/api${path}`, {
      headers: {
        authorization: `Basic ${Buffer.from(`admin:${this.password}`).toString("base64")}`,
        "content-type": "application/json",
      },
      ...(command === undefined ? {} : { method: "POST", body: JSON.stringify(command) }),
      signal: AbortSignal.timeout(5000),
    });
    check(response.ok, `Admin ${path} returned ${response.status}`);
    return object(await response.json());
  }

  async noHandshake(home: string): Promise<void> {
    check(
      !(await readdir(home)).some((file) => /^startup-.*\.json/.test(file)),
      "Startup handshake leaked",
    );
  }

  async ownedPids(): Promise<number[]> {
    if (process.platform === "linux") {
      const owned: number[] = [];
      for (const entry of await readdir("/proc")) {
        if (!/^\d+$/.test(entry)) continue;
        try {
          if ((await readlink(`/proc/${entry}/exe`)) === this.executable) owned.push(Number(entry));
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "ENOENT" && code !== "EACCES" && code !== "EPERM") throw error;
        }
      }
      return owned;
    }
    if (process.platform === "win32") {
      const result = await this.exec(
        [
          "powershell.exe",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `Get-CimInstance Win32_Process -Filter "Name = 'miravo.exe'" | Where-Object { $_.ExecutablePath -eq '${this.executable.replaceAll("'", "''")}' } | Select-Object ProcessId,ExecutablePath | ConvertTo-Json -Compress`,
        ],
        this.cwd,
        10000,
        true,
      );
      check(result.code === 0, "Cannot inventory owned Windows processes");
      if (!result.stdout.trim()) return [];
      const parsed: unknown = JSON.parse(result.stdout);
      return (Array.isArray(parsed) ? parsed : [parsed])
        .map(object)
        .filter(
          (entry) =>
            typeof entry["ExecutablePath"] === "string" &&
            entry["ExecutablePath"].toLowerCase() === this.executable.toLowerCase(),
        )
        .map((entry) => Number(entry["ProcessId"]));
    }
    // macOS pgrep filters in the OS tool: unrelated long command lines cannot
    // truncate the owned PID inventory or enter retained diagnostics.
    const escaped = this.executable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const result = await this.exec(
      ["/usr/bin/pgrep", "-f", `^${escaped}( |$)`],
      this.cwd,
      5000,
      true,
    );
    check(result.code === 0 || result.code === 1, "Cannot inventory owned macOS processes");
    return result.stdout
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((pid) => {
        check(/^\d+$/.test(pid), "Process inventory returned an invalid PID");
        return Number(pid);
      });
  }

  async stop(home: string, ready: Ready): Promise<void> {
    const result = await this.run(home, ["stop", "--json", "--timeout", "10"], 15000);
    check(result.code === 0, "Installed stop failed");
    await until("owned daemon exit", async () => !(await this.ownedPids()).includes(ready.pid));
    check(!(await Bun.file(join(home, "detached.json")).exists()), "Stop left a runtime pointer");
  }

  async cleanup(): Promise<void> {
    this.interrupted = false;
    for (const child of this.children) child.kill("SIGTERM");
    const force = setTimeout(() => {
      for (const child of this.children) child.kill("SIGKILL");
    }, 2000);
    try {
      await Promise.allSettled([...this.children].map((child) => child.exited));
    } finally {
      clearTimeout(force);
    }
    for (const home of this.homes) {
      if (await Bun.file(join(home, "detached.json")).exists()) {
        await this.run(home, ["stop", "--json", "--timeout", "3"], 8000).catch(() => {});
      }
      const log = Bun.file(join(home, "detached.log"));
      if (await log.exists()) {
        const size = log.size;
        await Bun.write(
          join(this.logs, `daemon-${++this.sequence}.log`),
          this.redact(await log.slice(Math.max(0, size - 131072)).text()),
        );
      }
    }
    for (const pid of await this.ownedPids()) {
      if ((await this.ownedPids()).includes(pid)) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {}
      }
    }
    await until(
      "cleanup of installation-owned processes",
      async () => (await this.ownedPids()).length === 0,
    );
  }
}

function argsLabel(cmd: readonly string[]): string {
  return cmd.slice(0, 2).join(" ");
}

export async function removeWork(path: string): Promise<void> {
  // Windows can briefly hold a terminated executable open.
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
