import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import {
  buildUpdateCheckContext,
  maybeHandleBackgroundUpdateCheck,
  maybeNotifyAboutUpdate,
  refreshUpdateCheckCache,
  resetUpdateCheckForTests,
} from "./update-check.ts";

let testHome: string;

function asFetch(
  fn: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
  return fn as unknown as typeof fetch;
}

function buildContext(commandPath: readonly string[], commandJsonOutput = false) {
  return {
    commandPath,
    rootInvokedWithoutArgs: commandPath.length === 0,
    commandJsonOutput,
  };
}

beforeEach(async () => {
  testHome = await mkdtemp(join(tmpdir(), "miravo-update-check-test-"));
  Bun.env["MIRAVO_HOME"] = testHome;
  await mkdir(join(testHome, "state"), { recursive: true });
  delete Bun.env["CI"];
  delete Bun.env["MIRAVO_NO_UPDATE_CHECK"];
  delete Bun.env["MIRAVO_INTERNAL_UPDATE_CHECK"];
  unlockLogger();
  configureLogger({ plain: true });
  resetUpdateCheckForTests();
});

afterEach(async () => {
  delete Bun.env["MIRAVO_HOME"];
  delete Bun.env["CI"];
  delete Bun.env["MIRAVO_NO_UPDATE_CHECK"];
  delete Bun.env["MIRAVO_INTERNAL_UPDATE_CHECK"];
  unlockLogger();
  configureLogger({ quiet: true });
  lockLogger();
  resetUpdateCheckForTests();
  await rm(testHome, { recursive: true, force: true });
});

describe("maybeNotifyAboutUpdate", () => {
  test("prints notice from fresh cache without network", async () => {
    await Bun.write(
      join(testHome, "state", "update-check.json"),
      `${JSON.stringify(
        {
          version: 1,
          lastCheckedAt: "2026-04-27T00:00:00.000Z",
          latestVersion: "0.6.6",
        },
        null,
        2,
      )}\n`,
    );

    const notices: string[] = [];
    let fetchCalls = 0;
    await maybeNotifyAboutUpdate(buildContext(["status"]), {
      now: () => Date.parse("2026-04-27T12:00:00.000Z"),
      writeNotice: (message) => notices.push(message),
      currentVersion: "0.6.5",
      fetchImpl: asFetch(async () => {
        fetchCalls += 1;
        throw new Error("unexpected fetch");
      }),
    });

    expect(fetchCalls).toBe(0);
    expect(notices).toEqual([
      "New Miravo version available: 0.6.5 -> 0.6.6. Run: miravo upgrade (https://miravo.litmus.io/docs#install-miravo-yourself)",
    ]);
  });

  test("notifies when neither stream is a terminal, so agent runs see a stale version", async () => {
    await Bun.write(
      join(testHome, "state", "update-check.json"),
      `${JSON.stringify(
        { version: 1, lastCheckedAt: "2026-04-27T00:00:00.000Z", latestVersion: "0.19.0" },
        null,
        2,
      )}\n`,
    );

    const stdoutTTY = process.stdout.isTTY;
    const stderrTTY = process.stderr.isTTY;
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });
    Object.defineProperty(process.stderr, "isTTY", { value: false, configurable: true });

    const notices: string[] = [];
    try {
      await maybeNotifyAboutUpdate(buildContext(["status"]), {
        now: () => Date.parse("2026-04-27T12:00:00.000Z"),
        writeNotice: (message) => notices.push(message),
        currentVersion: "0.18.2",
        fetchImpl: asFetch(async () => {
          throw new Error("unexpected fetch");
        }),
      });
    } finally {
      Object.defineProperty(process.stdout, "isTTY", { value: stdoutTTY, configurable: true });
      Object.defineProperty(process.stderr, "isTTY", { value: stderrTTY, configurable: true });
    }

    expect(notices).toEqual([
      "New Miravo version available: 0.18.2 -> 0.19.0. Run: miravo upgrade (https://miravo.litmus.io/docs#install-miravo-yourself)",
    ]);
  });

  test("stale cache triggers background refresh without blocking command start", async () => {
    const notices: string[] = [];
    let backgroundRefreshCalls = 0;
    let fetchCalls = 0;
    await maybeNotifyAboutUpdate(buildContext(["status"]), {
      now: () => Date.parse("2026-04-28T12:00:00.000Z"),
      writeNotice: (message) => notices.push(message),
      currentVersion: "0.6.5",
      runBackgroundRefresh: () => {
        backgroundRefreshCalls += 1;
      },
      fetchImpl: asFetch(async () => {
        fetchCalls += 1;
        return Response.json({ latest: "0.6.7" });
      }),
    });

    expect(backgroundRefreshCalls).toBe(1);
    expect(fetchCalls).toBe(0);
    expect(notices).toEqual([]);
  });

  test("stale cached newer version still prints notice and triggers background refresh", async () => {
    await Bun.write(
      join(testHome, "state", "update-check.json"),
      `${JSON.stringify(
        {
          version: 1,
          lastCheckedAt: "2026-04-25T00:00:00.000Z",
          latestVersion: "0.6.6",
        },
        null,
        2,
      )}\n`,
    );

    const notices: string[] = [];
    let backgroundRefreshCalls = 0;
    let fetchCalls = 0;
    await maybeNotifyAboutUpdate(buildContext(["status"]), {
      now: () => Date.parse("2026-04-28T12:00:00.000Z"),
      writeNotice: (message) => notices.push(message),
      currentVersion: "0.6.5",
      runBackgroundRefresh: () => {
        backgroundRefreshCalls += 1;
      },
      fetchImpl: asFetch(async () => {
        fetchCalls += 1;
        throw new Error("offline");
      }),
    });

    expect(backgroundRefreshCalls).toBe(1);
    expect(fetchCalls).toBe(0);
    expect(notices).toEqual([
      "New Miravo version available: 0.6.5 -> 0.6.6. Run: miravo upgrade (https://miravo.litmus.io/docs#install-miravo-yourself)",
    ]);
  });

  test("refreshUpdateCheckCache reads the latest npm dist-tag for the scoped launcher", async () => {
    const notices: string[] = [];
    const requests: (string | URL | Request)[] = [];
    await refreshUpdateCheckCache({
      now: () => Date.parse("2026-04-28T12:00:00.000Z"),
      writeNotice: (message) => notices.push(message),
      currentVersion: "0.6.5",
      fetchImpl: asFetch(async (input) => {
        requests.push(input);
        return Response.json({ latest: "0.6.7" });
      }),
    });

    expect(requests).toEqual(["https://registry.npmjs.org/-/package/@litmusio%2fmiravo/dist-tags"]);

    const cache = (await Bun.file(join(testHome, "state", "update-check.json")).json()) as {
      latestVersion?: string;
      lastCheckedAt: string;
    };
    expect(cache.latestVersion).toBe("0.6.7");
    expect(cache.lastCheckedAt).toBe("2026-04-28T12:00:00.000Z");
    expect(notices).toEqual([
      "New Miravo version available: 0.6.5 -> 0.6.7. Run: miravo upgrade (https://miravo.litmus.io/docs#install-miravo-yourself)",
    ]);
  });

  test("refreshUpdateCheckCache keeps cached newer version when fetch fails", async () => {
    await Bun.write(
      join(testHome, "state", "update-check.json"),
      `${JSON.stringify(
        {
          version: 1,
          lastCheckedAt: "2026-04-25T00:00:00.000Z",
          latestVersion: "0.6.6",
        },
        null,
        2,
      )}\n`,
    );

    const notices: string[] = [];
    await refreshUpdateCheckCache({
      now: () => Date.parse("2026-04-28T12:00:00.000Z"),
      writeNotice: (message) => notices.push(message),
      currentVersion: "0.6.5",
      fetchImpl: asFetch(async () => {
        throw new Error("offline");
      }),
    });

    const cache = (await Bun.file(join(testHome, "state", "update-check.json")).json()) as {
      latestVersion?: string;
      lastCheckedAt: string;
    };
    expect(cache.latestVersion).toBe("0.6.6");
    expect(cache.lastCheckedAt).toBe("2026-04-28T12:00:00.000Z");
    expect(notices).toEqual([
      "New Miravo version available: 0.6.5 -> 0.6.6. Run: miravo upgrade (https://miravo.litmus.io/docs#install-miravo-yourself)",
    ]);
  });

  test("refreshUpdateCheckCache cache write failure stays best-effort", async () => {
    await mkdir(join(testHome, "state", "update-check.json"), { recursive: true });

    const notices: string[] = [];
    await expect(
      refreshUpdateCheckCache({
        now: () => Date.parse("2026-04-28T12:00:00.000Z"),
        writeNotice: (message) => notices.push(message),
        currentVersion: "0.6.5",
        fetchImpl: asFetch(async () => Response.json({ latest: "0.6.7" })),
      }),
    ).resolves.toBeUndefined();

    expect(notices).toEqual([
      "New Miravo version available: 0.6.5 -> 0.6.7. Run: miravo upgrade (https://miravo.litmus.io/docs#install-miravo-yourself)",
    ]);
  });

  test("invalid cache is ignored and stale lookup schedules background refresh silently", async () => {
    await Bun.write(join(testHome, "state", "update-check.json"), "{bad json");

    const notices: string[] = [];
    let backgroundRefreshCalls = 0;
    await maybeNotifyAboutUpdate(buildContext(["status"]), {
      now: () => Date.parse("2026-04-28T12:00:00.000Z"),
      writeNotice: (message) => notices.push(message),
      runBackgroundRefresh: () => {
        backgroundRefreshCalls += 1;
      },
      fetchImpl: asFetch(async () => Response.json({ nope: true })),
    });

    expect(backgroundRefreshCalls).toBe(1);
    expect(notices).toEqual([]);
  });

  test("stable release outranks prerelease for same triplet", async () => {
    await Bun.write(
      join(testHome, "state", "update-check.json"),
      `${JSON.stringify(
        {
          version: 1,
          lastCheckedAt: "2026-04-27T00:00:00.000Z",
          latestVersion: "0.6.5-rc.1",
        },
        null,
        2,
      )}\n`,
    );

    const notices: string[] = [];
    await maybeNotifyAboutUpdate(buildContext(["status"]), {
      now: () => Date.parse("2026-04-27T12:00:00.000Z"),
      writeNotice: (message) => notices.push(message),
      currentVersion: "0.6.5",
    });

    expect(notices).toEqual([]);
  });

  test("prerelease numeric identifiers follow semver ordering", async () => {
    await Bun.write(
      join(testHome, "state", "update-check.json"),
      `${JSON.stringify(
        {
          version: 1,
          lastCheckedAt: "2026-04-28T11:00:00.000Z",
          latestVersion: "0.6.5-rc.10",
        },
        null,
        2,
      )}\n`,
    );

    const notices: string[] = [];
    await maybeNotifyAboutUpdate(buildContext(["status"]), {
      now: () => Date.parse("2026-04-28T12:00:00.000Z"),
      writeNotice: (message) => notices.push(message),
      currentVersion: "0.6.5-rc.2",
    });

    expect(notices).toEqual([
      "New Miravo version available: 0.6.5-rc.2 -> 0.6.5-rc.10. Run: miravo upgrade (https://miravo.litmus.io/docs#install-miravo-yourself)",
    ]);
  });

  test("background helper refreshes cache only when internal env is set", async () => {
    let fetchCalls = 0;
    expect(
      await maybeHandleBackgroundUpdateCheck({
        fetchImpl: asFetch(async () => {
          fetchCalls += 1;
          return Response.json({ latest: "0.6.7" });
        }),
      }),
    ).toBe(false);
    expect(fetchCalls).toBe(0);

    Bun.env["MIRAVO_INTERNAL_UPDATE_CHECK"] = "1";
    expect(
      await maybeHandleBackgroundUpdateCheck({
        now: () => Date.parse("2026-04-28T12:00:00.000Z"),
        fetchImpl: asFetch(async () => {
          fetchCalls += 1;
          return Response.json({ latest: "0.6.7" });
        }),
      }),
    ).toBe(true);
    expect(fetchCalls).toBe(1);
  });

  test("skip rules suppress the background refresh", async () => {
    const originalStdoutTTY = process.stdout.isTTY;
    const originalStderrTTY = process.stderr.isTTY;

    function setTTY(stdout: boolean, stderr: boolean): void {
      Object.defineProperty(process.stdout, "isTTY", { value: stdout, configurable: true });
      Object.defineProperty(process.stderr, "isTTY", { value: stderr, configurable: true });
    }

    const scenarios = [
      {
        args: ["completion", "bash"],
        setup: () => {
          delete Bun.env["CI"];
          delete Bun.env["MIRAVO_NO_UPDATE_CHECK"];
          unlockLogger();
          configureLogger({ plain: true });
          setTTY(true, true);
        },
      },
      {
        args: [],
        setup: () => {
          delete Bun.env["CI"];
          delete Bun.env["MIRAVO_NO_UPDATE_CHECK"];
          unlockLogger();
          configureLogger({ plain: true });
          setTTY(true, true);
        },
      },
      {
        args: ["status"],
        setup: () => {
          Bun.env["CI"] = "1";
          delete Bun.env["MIRAVO_NO_UPDATE_CHECK"];
          unlockLogger();
          configureLogger({ plain: true });
          setTTY(true, true);
        },
      },
      {
        args: ["status"],
        setup: () => {
          delete Bun.env["CI"];
          Bun.env["MIRAVO_NO_UPDATE_CHECK"] = "1";
          unlockLogger();
          configureLogger({ plain: true });
          setTTY(true, true);
        },
      },
      {
        args: ["status", "--json"],
        setup: () => {
          delete Bun.env["CI"];
          delete Bun.env["MIRAVO_NO_UPDATE_CHECK"];
          unlockLogger();
          configureLogger({ plain: true });
          setTTY(true, true);
        },
      },
      {
        args: ["status"],
        setup: () => {
          delete Bun.env["CI"];
          delete Bun.env["MIRAVO_NO_UPDATE_CHECK"];
          unlockLogger();
          configureLogger({ quiet: true });
          setTTY(true, true);
        },
      },
      {
        args: ["status", "--log-format", "json"],
        setup: () => {
          delete Bun.env["CI"];
          delete Bun.env["MIRAVO_NO_UPDATE_CHECK"];
          unlockLogger();
          configureLogger({ logFormat: "json" });
          setTTY(true, true);
        },
      },
    ];

    try {
      for (const scenario of scenarios) {
        resetUpdateCheckForTests();
        scenario.setup();
        let backgroundRefreshCalls = 0;
        await maybeNotifyAboutUpdate(
          buildContext(scenario.args, scenario.args.includes("--json")),
          {
            runBackgroundRefresh: () => {
              backgroundRefreshCalls += 1;
            },
          },
        );
        expect({ args: scenario.args, backgroundRefreshCalls }).toEqual({
          args: scenario.args,
          backgroundRefreshCalls: 0,
        });
      }
    } finally {
      Object.defineProperty(process.stdout, "isTTY", {
        value: originalStdoutTTY,
        configurable: true,
      });
      Object.defineProperty(process.stderr, "isTTY", {
        value: originalStderrTTY,
        configurable: true,
      });
    }
  });
});

describe("buildUpdateCheckContext", () => {
  test("uses program.rawArgs when available", () => {
    const program = new Command();
    const actionCommand = program;
    const programWithRawArgs = program as Command & { rawArgs?: string[] };
    programWithRawArgs.rawArgs = ["node", "miravo"];

    const context = buildUpdateCheckContext(program, actionCommand);
    expect(context.rootInvokedWithoutArgs).toBe(true);

    programWithRawArgs.rawArgs = ["node", "miravo", "--plain"];
    const contextWithArgs = buildUpdateCheckContext(program, actionCommand);
    expect(contextWithArgs.rootInvokedWithoutArgs).toBe(false);
  });
});
