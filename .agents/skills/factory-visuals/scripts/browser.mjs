/**
 * Thin driver over the agent-browser CLI pinned in the root package.json. One instance is one isolated
 * browser session; `close()` ends it.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const CLI = join(ROOT, "node_modules/.bin/agent-browser");
const CONFIG = join(ROOT, "packages/console/e2e/agent-browser.json");

function cliEnv(timeoutMs) {
  const env = { ...process.env, AGENT_BROWSER_DEFAULT_TIMEOUT: String(timeoutMs) };
  for (const name of Object.keys(env)) {
    if (/^AGENT_BROWSER_(?!DEFAULT_TIMEOUT$)|^(?:https?|all|no)_proxy$/i.test(name))
      delete env[name];
  }
  return env;
}

export class Browser {
  constructor({ width = 1280, height = 720, scale = 1, dark = false } = {}) {
    this.name = `factory-visuals-${process.pid}-${randomBytes(3).toString("hex")}`;
    this.size = { width, height, scale };
    this.dark = dark;
    this.started = false;
    this.tmp = mkdtempSync(join(tmpdir(), "factory-visuals-"));
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () => this.close().finally(() => process.exit(130)));
  }

  run(args, { timeout = 30_000, stdin } = {}) {
    return new Promise((resolveRun, reject) => {
      const child = execFile(
        CLI,
        ["--config", CONFIG, "--session", this.name, "--idle-timeout", "10m", "--json", ...args],
        { env: cliEnv(timeout), timeout: timeout + 30_000, maxBuffer: 256 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error?.killed) return reject(new Error(`agent-browser ${args[0]} timed out`));
          const line = stdout
            .trim()
            .split("\n")
            .reverse()
            .find((text) => text.startsWith("{"));
          let reply;
          try {
            reply = line ? JSON.parse(line) : undefined;
          } catch {
            return reject(new Error(`agent-browser ${args[0]} printed malformed JSON`));
          }
          if (reply?.success) return resolveRun(reply.data);
          reject(
            new Error(reply?.error ?? (stderr.trim() || error?.message || "agent-browser failed")),
          );
        },
      );
      if (stdin !== undefined) child.stdin.end(stdin);
    });
  }

  async start() {
    if (this.started) return;
    this.started = true;
    const { width, height, scale } = this.size;
    await this.run(["set", "viewport", String(width), String(height), String(scale)]);
    if (this.dark) await this.run(["set", "media", "dark"]);
  }

  async goto(url) {
    await this.start();
    await this.run(["open", url], { timeout: 60_000 });
  }

  /**
   * Runs `fn(arg)` in the page and polls for its result, so a probe may run longer than one CDP command allows.
   * Throws when the page reloads mid-run or `timeout` ms pass, so the caller's cleanup still runs.
   */
  async evaluate(fn, arg, timeout = 600_000) {
    const id = randomBytes(4).toString("hex");
    const start = `(() => {
      const jobs = (window.__fvJobs ??= {});
      jobs["${id}"] = null;
      (async () => (${fn.toString()})(${JSON.stringify(arg ?? null)}))().then(
        (value) => { jobs["${id}"] = { value }; },
        (error) => { jobs["${id}"] = { error: String((error && error.stack) || error) }; },
      );
      return true;
    })()`;
    await this.run(["eval", "--stdin"], { stdin: start });
    const deadline = Date.now() + timeout;
    for (;;) {
      const job = (
        await this.run(["eval", "--stdin"], {
          stdin: `(() => { const jobs = window.__fvJobs; const j = jobs?.["${id}"]; if (j) delete jobs["${id}"]; return j === undefined ? { lost: true } : j; })()`,
        })
      ).result;
      if (job?.lost) throw new Error("page reloaded while a probe was running");
      if (job) {
        if (job.error !== undefined) throw new Error(job.error);
        return job.value;
      }
      if (Date.now() > deadline) throw new Error(`probe did not finish within ${timeout}ms`);
      await this.sleep(300);
    }
  }

  async waitForSelector(selector, timeout = 20_000) {
    await this.run(["wait", selector], { timeout });
  }

  sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async mouseMove(x, y) {
    await this.run(["mouse", "move", String(x), String(y)]);
  }

  async screenshot(path, selector) {
    await this.run(["screenshot", ...(selector ? [selector] : []), path], { timeout: 60_000 });
  }

  async screenshotBase64(selector) {
    const file = join(this.tmp, `${randomBytes(4).toString("hex")}.png`);
    await this.screenshot(file, selector);
    const png = readFileSync(file);
    rmSync(file);
    return png.toString("base64");
  }

  async addStyle(css) {
    const id = `fv-${randomBytes(4).toString("hex")}`;
    await this.evaluate(
      ({ id, css }) => {
        const style = document.createElement("style");
        style.id = id;
        style.textContent = css;
        document.head.append(style);
      },
      { id, css },
    );
    return () => this.evaluate((id) => document.getElementById(id)?.remove(), id);
  }

  async pageErrors() {
    const errors = (await this.run(["errors"])).errors ?? [];
    const messages = (await this.run(["console"])).messages ?? [];
    return [
      ...errors.map((e) => String(e.text ?? e.message ?? e)),
      ...messages.filter((m) => m.type === "error").map((m) => String(m.text)),
    ];
  }

  async close() {
    await this.run(["close"], { timeout: 10_000 }).catch(() => undefined);
    rmSync(this.tmp, { recursive: true, force: true });
  }
}
