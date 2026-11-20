import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import type { Command } from "commander";
import { createProgram } from "./index.ts";

const ENTRY = join(import.meta.dir, "index.ts");
const DEAD_ADMIN_URL = "http://127.0.0.1:1";

let home: string;
let badTemplate: string;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "miravo-contract-"));
  badTemplate = join(home, "bad.miravo.yaml");
  writeFileSync(badTemplate, "not: valid: yaml: [");
});

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});

interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface RunOptions {
  readonly stdin?: string;
  readonly home?: string;
  readonly env?: Record<string, string>;
}

async function run(args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(Bun.env)) {
    if (value !== undefined && !key.startsWith("MIRAVO_") && !key.startsWith("LITMUS_EDGE_")) {
      env[key] = value;
    }
  }
  env["MIRAVO_HOME"] = options.home ?? home;
  env["MIRAVO_NO_UPDATE_CHECK"] = "1";
  env["NO_COLOR"] = "1";
  Object.assign(env, options.env);
  const proc = Bun.spawn(["bun", ENTRY, ...args], {
    env,
    stdin: options.stdin === undefined ? "ignore" : new Response(options.stdin),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
}

interface FailureCase {
  readonly name: string;
  readonly args: readonly string[];
  readonly exitCode: number;
  readonly stderr: readonly string[];
}

const failureCases: readonly FailureCase[] = [
  {
    name: "a Litmus Edge token is refused as a flag value on le apply",
    args: ["le", "apply", "-t", "smart-factory", "--le-api-token", "secret"],
    exitCode: 1,
    stderr: ["unknown option '--le-api-token'"],
  },
  {
    name: "a Litmus Edge token is refused as a flag value on le target add",
    args: [
      "le",
      "target",
      "add",
      "--label",
      "a",
      "--hostname",
      "h",
      "--source-hostname",
      "s",
      "--api-token",
      "secret",
    ],
    exitCode: 1,
    stderr: ["unknown option '--api-token'"],
  },
  {
    name: "the MQTT password is refused as a flag value on start",
    args: ["start", "--mqtt-password", "secret"],
    exitCode: 1,
    stderr: ["unknown option '--mqtt-password'"],
  },
  {
    name: "unload against an unreachable factory is a transport error",
    args: ["unload", "smart-factory", "--yes", "--admin-url", DEAD_ADMIN_URL],
    exitCode: 2,
    stderr: [`cannot reach Miravo at ${DEAD_ADMIN_URL}`],
  },
  {
    name: "target add without stdin or a terminal names the stdin flag",
    args: [
      "le",
      "target",
      "add",
      "--label",
      "a",
      "--hostname",
      "h",
      "--source-hostname",
      "s",
      "--no-input",
    ],
    exitCode: 1,
    stderr: ["missing secret", "--api-token-stdin"],
  },
  {
    name: "spawn takes --id, not --name",
    args: ["spawn", "centrifugal-pump", "--name", "x"],
    exitCode: 1,
    stderr: ["unknown option '--name'"],
  },
  {
    name: "load takes -t, not a positional template",
    args: ["load", "smart-factory"],
    exitCode: 1,
    stderr: ["too many arguments for 'load' (expected 0, got 1)"],
  },
  {
    name: "an unknown --source lists the valid sources",
    args: ["templates", "list", "--source", "bogus"],
    exitCode: 1,
    stderr: ["--source", "builtin"],
  },
  {
    name: "unknown command suggests the closest command",
    args: ["sttart"],
    exitCode: 1,
    stderr: ["unknown command 'sttart'", "Did you mean 'start'?", "miravo --help"],
  },
  {
    name: "unknown subcommand names its group",
    args: ["models", "show", "x"],
    exitCode: 1,
    stderr: ["unknown command 'show' for 'miravo models'", "miravo models --help"],
  },
  {
    name: "-h on an unknown command is still an unknown command",
    args: ["foo", "-h"],
    exitCode: 1,
    stderr: ["unknown command 'foo'"],
  },
  {
    name: "-h on an unknown nested subcommand is still an unknown command",
    args: ["adapter", "ls", "-h"],
    exitCode: 1,
    stderr: ["unknown command 'ls' for 'miravo adapter'"],
  },
  {
    name: "help for an unknown command is an unknown command",
    args: ["help", "foo"],
    exitCode: 1,
    stderr: ["unknown command 'foo'"],
  },
  {
    name: "unknown flag suggests the closest flag",
    args: ["start", "--modbuss"],
    exitCode: 1,
    stderr: ["unknown option '--modbuss'", "--modbus", "miravo start --help"],
  },
  {
    name: "missing argument shows usage",
    args: ["spawn"],
    exitCode: 1,
    stderr: ["missing required argument 'model'", "Usage: miravo spawn"],
  },
  {
    name: "excess arguments are rejected",
    args: ["status", "extra"],
    exitCode: 1,
    stderr: ["too many arguments for 'status' (expected 0, got 1)"],
  },
  {
    name: "bad value is a usage error, not an internal error",
    args: ["speed", "abc"],
    exitCode: 1,
    stderr: ["invalid argument 'multiplier': expected a positive number", "miravo speed --help"],
  },
  {
    name: "set rejects a non-numeric value before contacting the factory",
    args: ["set", "pump-001", "running", "true"],
    exitCode: 1,
    stderr: ["invalid argument 'value': expected a finite number", "miravo set --help"],
  },
  {
    name: "start --tick below the scheduler minimum is rejected while parsing",
    args: ["start", "-d", "--tick", "5"],
    exitCode: 1,
    stderr: ["expected at least 10 ms", "Use --tick 10 or higher"],
  },
  {
    name: "missing Litmus Edge hostname is a usage error with a fix",
    args: ["le", "apply", "-t", "smart-factory"],
    exitCode: 1,
    stderr: ["missing Litmus Edge hostname", "fix: provide --target, --le-hostname"],
  },
  {
    name: "unreachable factory is a transport error without Bun internals",
    args: ["pause", "--admin-url", DEAD_ADMIN_URL],
    exitCode: 2,
    stderr: [
      `cannot reach Miravo at ${DEAD_ADMIN_URL}`,
      "fix: start one with 'miravo start', or pass --admin-url <url>",
    ],
  },
  {
    name: "status against an unreachable admin URL is a transport error",
    args: ["status", "--admin-url", DEAD_ADMIN_URL],
    exitCode: 2,
    stderr: [`cannot reach Miravo at ${DEAD_ADMIN_URL}`],
  },
  {
    name: "logs against an unreachable admin URL is a transport error",
    args: ["logs", "--admin-url", DEAD_ADMIN_URL],
    exitCode: 2,
    stderr: [`cannot reach Miravo at ${DEAD_ADMIN_URL}`],
  },
  {
    name: "a bad flag value names the flag and what was expected",
    args: ["status", "--timeout", "abc"],
    exitCode: 1,
    stderr: ["invalid value for --timeout: expected a positive number", "miravo status --help"],
  },
  {
    name: "a missing required flag is named without Commander's wording",
    args: ["le", "apply"],
    exitCode: 1,
    stderr: ["missing required option '--template'", "miravo le apply --help"],
  },
  {
    name: "an unknown nested subcommand names its group and suggests the closest one",
    args: ["le", "export", "tmplate"],
    exitCode: 1,
    stderr: ["unknown command 'tmplate' for 'miravo le export'", "Did you mean 'template'?"],
  },
  {
    name: "stop without a background factory is an error line, not bare prose",
    args: ["stop"],
    exitCode: 1,
    stderr: [
      "no Miravo factory found for MIRAVO_HOME=",
      "fix: start one with 'miravo start', or pass --admin-url / set MIRAVO_ADMIN_URL",
    ],
  },
  {
    name: "a destructive command without --yes under --no-input names the flag",
    args: ["reset", "--no-input"],
    exitCode: 1,
    stderr: ["confirmation required for 'miravo reset'", "--yes"],
  },
  {
    name: "start with an invalid template is a validation error like validate",
    args: ["start", "--dry-run", "--no-input", "-t", "BAD_TEMPLATE"],
    exitCode: 3,
    stderr: ["invalid template"],
  },
];

describe("miravo error contract", () => {
  for (const failure of failureCases) {
    test(failure.name, async () => {
      const args = failure.args.map((arg) => (arg === "BAD_TEMPLATE" ? badTemplate : arg));
      const result = await run(args);

      expect(result.exitCode).toBe(failure.exitCode);
      expect(result.stdout).toBe("");
      expect(result.stderr).toMatch(/^error: /m);
      for (const expected of failure.stderr) expect(result.stderr).toContain(expected);
      expect(result.stderr).not.toMatch(/^Error:/m);
      expect(result.stderr).not.toMatch(/^(error|fix): (?!Miravo|Litmus)[A-Z][a-z]/m);
      expect(result.stderr).not.toMatch(/^(error|fix): .*[^.]\.$/m);
      expect(result.stderr).not.toContain("`");
      expect(result.stderr).not.toMatch(/error (Config|Engine|Fault|Control):/);
      expect(result.stderr).not.toContain("Examples:");
      expect(result.stderr).not.toContain("Is the computer able");
    });
  }

  test("--json reports a usage error as one envelope on stderr and nothing on stdout", async () => {
    const result = await run(["foo", "--json"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    const envelope = JSON.parse(result.stderr.trim()) as { error: Record<string, unknown> };
    expect(envelope.error["code"]).toBe("USAGE");
    expect(envelope.error["exitCode"]).toBe(1);
    expect(envelope.error["message"]).toBe("unknown command 'foo'");
  });

  test("--json reports a transport error with the exit code the shell sees", async () => {
    const result = await run(["pause", "--json", "--admin-url", DEAD_ADMIN_URL]);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    const envelope = JSON.parse(result.stderr.trim()) as { error: Record<string, unknown> };
    expect(envelope.error["code"]).toBe("TRANSPORT_ERROR");
    expect(envelope.error["exitCode"]).toBe(2);
    expect(String(envelope.error["hint"])).toContain("--admin-url");
  });
});

describe("miravo help routing", () => {
  test("bare miravo prints the root help on stdout and exits 0", async () => {
    const result = await run([]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: miravo <command> [options]");
  });

  test("a group without a subcommand prints that group's help, not a listing", async () => {
    const result = await run(["models"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: miravo models <command> [options]");
    expect(result.stdout).not.toContain("Members");
  });

  test("-h on a nested command shows that command's help", async () => {
    const result = await run(["adapter", "enable", "-h"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Usage: miravo adapter enable");
  });
});

function commandPaths(cmd: Command, prefix: readonly string[] = []): string[][] {
  return cmd.commands.flatMap((sub) => {
    const path = [...prefix, sub.name()];
    return [path, ...commandPaths(sub, path)];
  });
}

describe("miravo --help on every command", () => {
  const paths = commandPaths(createProgram());

  test.each(paths.map((path) => [path.join(" "), path] as const))(
    "%s --help prints usage once on stdout and exits 0",
    async (_name, path) => {
      const result = await run([...path, "--help"]);

      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain("Usage:");
      expect(result.stdout.endsWith("\n")).toBe(true);
    },
  );

  test("help <command> prints that command's help on stdout and exits 0", async () => {
    const result = await run(["help", "status"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain("Usage: miravo status");
    expect(result.stdout.endsWith("\n")).toBe(true);
  });
});

describe("miravo le target add", () => {
  test("reads the API token from stdin and never echoes it", async () => {
    const targetHome = mkdtempSync(join(tmpdir(), "miravo-contract-target-"));
    try {
      const add = await run(
        [
          "le",
          "target",
          "add",
          "--label",
          "demo",
          "--hostname",
          "le.example.local",
          "--source-hostname",
          "miravo.local",
          "--api-token-stdin",
          "--json",
        ],
        { stdin: "token-from-stdin\n", home: targetHome },
      );
      const inspect = await run(["le", "target", "inspect", "demo", "--show-token", "--json"], {
        home: targetHome,
      });

      expect(add.exitCode).toBe(0);
      expect(add.stdout).not.toContain("token-from-stdin");
      expect((JSON.parse(inspect.stdout) as { apiToken: string }).apiToken).toBe(
        "token-from-stdin",
      );
    } finally {
      rmSync(targetHome, { recursive: true, force: true });
    }
  });
});

describe("runtime verbs find the detached factory", () => {
  const received: string[] = [];
  let admin: ReturnType<typeof Bun.serve>;
  let pointerHome: string;

  beforeAll(() => {
    admin = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: async (request) => {
        const { pathname } = new URL(request.url);
        if (pathname === "/api/readyz") return Response.json({ processId: "run-contract" });
        if (pathname === "/api/commands") {
          const command = (await request.json()) as { type: string };
          received.push(command.type);
          return Response.json({ success: true, command: command.type, message: "ok" });
        }
        return new Response("not found", { status: 404 });
      },
    });
    pointerHome = mkdtempSync(join(tmpdir(), "miravo-contract-pointer-"));
    writeFileSync(
      join(pointerHome, "detached.json"),
      JSON.stringify({
        pid: process.pid,
        adminPort: admin.port,
        adminHost: "127.0.0.1",
        processId: "run-contract",
        hostname: hostname(),
        startedAt: new Date().toISOString(),
        name: "contract",
        templatePath: "/tmp/none.miravo.yaml",
      }),
    );
  });

  afterAll(() => {
    admin.stop(true);
    rmSync(pointerHome, { recursive: true, force: true });
  });

  const verbs: readonly (readonly [string[], string])[] = [
    [["pause"], "pause"],
    [["resume"], "resume"],
    [["speed", "1"], "setSpeed"],
    [["set", "pump-001", "rated_rpm", "1"], "setParameter"],
  ];

  for (const [args, commandType] of verbs) {
    test(`${args.join(" ")} reaches the pointer's factory without --admin-url`, async () => {
      received.length = 0;

      const result = await run(args, { home: pointerHome });

      expect(result.exitCode).toBe(0);
      expect(received).toEqual([commandType]);
    });
  }

  test("MIRAVO_ADMIN_URL still wins over the pointer", async () => {
    received.length = 0;
    const result = await run(["pause"], {
      home: pointerHome,
      env: { MIRAVO_ADMIN_URL: DEAD_ADMIN_URL },
    });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(`cannot reach Miravo at ${DEAD_ADMIN_URL}`);
    expect(received).toEqual([]);
  });
});

describe("one factory per MIRAVO_HOME", () => {
  test("foreground start refuses before binding when a live pointer exists", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: () => Response.json({ processId: "run-live" }),
    });
    const liveHome = mkdtempSync(join(tmpdir(), "miravo-contract-live-"));
    try {
      writeFileSync(
        join(liveHome, "detached.json"),
        JSON.stringify({
          pid: process.pid,
          adminPort: server.port,
          adminHost: "127.0.0.1",
          processId: "run-live",
          hostname: hostname(),
          startedAt: new Date().toISOString(),
        }),
      );

      const result = await run(["start", "--template", "none", "--no-input"], { home: liveHome });

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `error: A Miravo factory is already running for MIRAVO_HOME=${liveHome} (PID ${process.pid} at http://127.0.0.1:${server.port})`,
      );
      expect(result.stderr).toContain("fix: stop it with 'miravo stop'");
    } finally {
      server.stop(true);
      rmSync(liveHome, { recursive: true, force: true });
    }
  });

  test("foreground start refuses while another startup holds the home lock", async () => {
    const lockedHome = mkdtempSync(join(tmpdir(), "miravo-contract-lock-"));
    try {
      writeFileSync(
        join(lockedHome, "detached.lock.1"),
        JSON.stringify({
          token: "other-owner",
          pid: 4242,
          hostname: "other-host",
          createdAt: new Date().toISOString(),
        }),
      );

      const result = await run(["start", "--template", "none", "--no-input"], { home: lockedHome });

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        "error: Miravo startup already in progress on host 'other-host' (PID 4242)",
      );
    } finally {
      rmSync(lockedHome, { recursive: true, force: true });
    }
  });

  test("foreground start writes the pointer once serving and removes it on graceful stop", async () => {
    const factoryHome = mkdtempSync(join(tmpdir(), "miravo-contract-fg-"));
    const pointerPath = join(factoryHome, "detached.json");
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(Bun.env)) {
      if (value !== undefined && !key.startsWith("MIRAVO_")) env[key] = value;
    }
    env["MIRAVO_HOME"] = factoryHome;
    env["MIRAVO_NO_UPDATE_CHECK"] = "1";
    const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
    env["MIRAVO_ADMIN_PORT"] = String(probe.port);
    probe.stop(true);
    const proc = Bun.spawn(
      ["bun", ENTRY, "start", "--template", "none", "--no-input", "--no-mqtt", "--no-ui"],
      { env, stdin: "ignore", stdout: "ignore", stderr: "ignore" },
    );
    try {
      const deadline = Date.now() + 30_000;
      while (!(await Bun.file(pointerPath).exists())) {
        if (Date.now() > deadline) throw new Error("pointer was never written");
        await Bun.sleep(100);
      }
      const pointer = (await Bun.file(pointerPath).json()) as { pid: number; adminPort: number };
      expect(pointer.pid).toBe(proc.pid);
      expect(pointer.adminPort).toBe(Number(env["MIRAVO_ADMIN_PORT"]));

      proc.kill("SIGINT");
      await proc.exited;

      expect(await Bun.file(pointerPath).exists()).toBe(false);
    } finally {
      proc.kill("SIGKILL");
      rmSync(factoryHome, { recursive: true, force: true });
    }
  }, 45_000);

  test("a detached child whose parent is already gone shuts down and exits 1", async () => {
    const childHome = mkdtempSync(join(tmpdir(), "miravo-contract-orphan-"));
    try {
      const gone = Bun.spawn(["true"]);
      await gone.exited;
      const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") });
      const adminPort = String(probe.port);
      probe.stop(true);

      const result = await run(
        ["start", "--template", "none", "--no-input", "--no-mqtt", "--no-ui"],
        {
          home: childHome,
          env: {
            MIRAVO_ADMIN_PORT: adminPort,
            MIRAVO_DAEMON_PROCESS_ID: "orphan-run",
            MIRAVO_DAEMON_PARENT_PID: String(gone.pid),
          },
        },
      );

      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`parent 'miravo start -d' (PID ${gone.pid}) exited`);
    } finally {
      rmSync(childHome, { recursive: true, force: true });
    }
  }, 45_000);
});
