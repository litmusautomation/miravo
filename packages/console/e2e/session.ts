import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const cli = `${root}node_modules/.bin/agent-browser`;
const config = fileURLToPath(new URL("./agent-browser.json", import.meta.url));
export const engineScript = fileURLToPath(new URL("./engine.js", import.meta.url));

type Reply = { success: boolean; data?: Record<string, unknown>; error?: string | null };

function cliEnv(timeoutMs: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    AGENT_BROWSER_DEFAULT_TIMEOUT: String(timeoutMs),
  };
  for (const name of Object.keys(env)) {
    if (/^AGENT_BROWSER_(?!DEFAULT_TIMEOUT$)|^(?:https?|all|no)_proxy$/i.test(name))
      delete env[name];
  }
  return env;
}

const CLEANUP_MS = 5_000;
const open = new Set<string>();
let closesOnSignal = false;

function closeOnSignal(): void {
  if (closesOnSignal) return;
  closesOnSignal = true;
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.once(signal, () => {
      for (const name of open) {
        try {
          execFileSync(cli, ["--config", config, "--session", name, "close"], {
            env: cliEnv(10_000),
            stdio: "ignore",
            timeout: 20_000,
          });
        } catch {}
      }
      process.kill(process.pid, signal);
    });
  }
}

export interface SessionOptions {
  readonly state?: string;
  readonly initScripts?: string[];
}

export class Session {
  readonly name = `miravo-e2e-${process.pid}-${randomBytes(3).toString("hex")}`;
  private flags: string[] | undefined;

  constructor(private readonly options: SessionOptions = {}) {
    closeOnSignal();
    open.add(this.name);
  }

  private launchFlags(): string[] {
    const { options } = this;
    this.flags ??= [
      "--config",
      config,
      "--session",
      this.name,
      "--idle-timeout",
      "5m",
      "--json",
      "--init-script",
      engineScript,
      ...(options.initScripts ?? []).flatMap((script) => ["--init-script", script]),
      ...(options.state ? ["--state", options.state] : []),
    ];
    return this.flags;
  }

  run(
    args: readonly string[],
    timeoutMs = 10_000,
    stdin?: string,
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        cli,
        [...this.launchFlags(), ...args],
        {
          env: cliEnv(timeoutMs),
          timeout: timeoutMs,
          killSignal: "SIGKILL",
          maxBuffer: 64 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error?.killed)
            return reject(new Error(`agent-browser ${args[0]} timed out after ${timeoutMs}ms`));
          let reply: Reply | undefined;
          try {
            const line = stdout
              .trim()
              .split("\n")
              .reverse()
              .find((text) => text.startsWith("{"));
            reply = line ? (JSON.parse(line) as Reply) : undefined;
          } catch {
            return reject(
              new Error(`agent-browser ${args[0]} printed malformed JSON: ${stdout.slice(-200)}`),
            );
          }
          if (reply?.success) return resolve(reply.data ?? {});
          reject(
            new Error(reply?.error ?? (stderr.trim() || error?.message || "agent-browser failed")),
          );
        },
      );
      if (stdin !== undefined) child.stdin?.end(stdin);
    });
  }

  async evaluate<T>(script: string, timeoutMs = 10_000): Promise<T> {
    const data = await this.run(["eval", "--stdin"], timeoutMs, script);
    return data.result as T;
  }

  async close(): Promise<void> {
    open.delete(this.name);
    await this.run(["close"], CLEANUP_MS).catch(() => undefined);
  }
}
