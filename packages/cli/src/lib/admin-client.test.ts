import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineCommand } from "@miravo/shared";
import { MiravoError } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { configureLogger, lockLogger, unlockLogger } from "../logger.ts";
import {
  adminResponseError,
  executeAdminCommand,
  resetAdminClientStateForTest,
} from "./admin-client.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  delete Bun.env["MIRAVO_ADMIN_PASSWORD"];
  delete Bun.env["MIRAVO_HOME"];
  resetAdminClientStateForTest();
});

describe("admin-client", () => {
  test("sends Basic Auth on command requests", async () => {
    let loginCalled = false;
    let commandAuthorization = "";
    Bun.env["MIRAVO_ADMIN_PASSWORD"] = "testpass";

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

      if (url.endsWith(`${ADMIN_API_PREFIX}/auth/login`)) {
        loginCalled = true;
        return new Response(JSON.stringify({ ok: true, changePassword: false }), {
          status: 200,
          headers: { "set-cookie": "miravo_session=test-session-id; HttpOnly; Path=/" },
        });
      }

      if (url.endsWith(`${ADMIN_API_PREFIX}/commands`)) {
        commandAuthorization = (init?.headers as Record<string, string>)?.["authorization"] ?? "";
        return Response.json({
          success: true,
          command: "pause",
          correlationId: "req-1",
          message: "paused",
        });
      }

      return Response.json({ message: "Not found" }, { status: 404 });
    }) as typeof fetch;

    const command: EngineCommand = { type: "pause", correlationId: "req-1" };
    const result = await executeAdminCommand("http://127.0.0.1:8080", command, 1_000);

    expect(loginCalled).toBe(false);
    expect(commandAuthorization).toBe("Basic YWRtaW46dGVzdHBhc3M=");
    expect(result.success).toBe(true);
    expect(result.command).toBe("pause");
  });

  test("uses stored credential when MIRAVO_ADMIN_PASSWORD is unset", async () => {
    const miravoHome = await mkdtemp(join(tmpdir(), "miravo-auth-test-"));
    Bun.env["MIRAVO_HOME"] = miravoHome;
    await Bun.write(join(miravoHome, "auth.json"), JSON.stringify({ password: "stored-pass" }));

    let commandAuthorization = "";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

      if (url.endsWith(`${ADMIN_API_PREFIX}/auth/login`)) {
        throw new Error("login should not be called");
      }

      if (url.endsWith(`${ADMIN_API_PREFIX}/commands`)) {
        commandAuthorization = (init?.headers as Record<string, string>)?.["authorization"] ?? "";
        return Response.json({
          success: true,
          command: "pause",
          correlationId: "req-1",
          message: "paused",
        });
      }

      return Response.json({ message: "Not found" }, { status: 404 });
    }) as typeof fetch;

    try {
      const command: EngineCommand = { type: "pause", correlationId: "req-1" };
      const result = await executeAdminCommand("http://127.0.0.1:8080", command, 1_000);

      expect(commandAuthorization).toBe("Basic YWRtaW46c3RvcmVkLXBhc3M=");
      expect(result.success).toBe(true);
      expect(result.command).toBe("pause");
    } finally {
      await rm(miravoHome, { recursive: true, force: true });
    }
  });

  test("fails closed when auth.json exists but cannot be parsed", async () => {
    const miravoHome = await mkdtemp(join(tmpdir(), "miravo-auth-invalid-"));
    Bun.env["MIRAVO_HOME"] = miravoHome;
    await Bun.write(join(miravoHome, "auth.json"), "{not valid json");

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      throw new Error("fetch should not be called");
    }) as unknown as typeof fetch;

    try {
      const command: EngineCommand = { type: "pause", correlationId: "req-1" };
      await executeAdminCommand("http://127.0.0.1:8080", command, 1_000);
      throw new Error("Expected executeAdminCommand to fail.");
    } catch (error) {
      expect(fetchCalled).toBe(false);
      expect(error).toBeInstanceOf(MiravoError);
      if (!(error instanceof MiravoError)) throw error;
      expect(error.message).toContain("Invalid admin credential file");
      expect(error.fix).toContain("replace it with");
      expect(error.context).toBe("AUTH_CONFIG_INVALID");
    } finally {
      await rm(miravoHome, { recursive: true, force: true });
    }
  });
});

describe("adminResponseError", () => {
  test("surfaces the server message and hint from an error envelope", async () => {
    const response = Response.json(
      {
        code: "INVALID_REQUEST",
        message: "Number must be less than or equal to 1000",
        hint: "Use limit 1 to 1000.",
      },
      { status: 400 },
    );

    const error = await adminResponseError("http://127.0.0.1:8080/api/events", response);

    expect(error.message).toContain("Number must be less than or equal to 1000");
    expect(error.fix).toBe("Use limit 1 to 1000.");
  });

  test("falls back to the status when the body is not an error envelope", async () => {
    const error = await adminResponseError(
      "http://127.0.0.1:8080/api/events",
      new Response("boom", { status: 502 }),
    );

    expect(error.message).toBe("Miravo at http://127.0.0.1:8080 returned HTTP 502");
  });
});

describe("admin-client default credential notice", () => {
  const withStderr = async (fn: () => Promise<void>): Promise<string> => {
    const original = process.stderr.write.bind(process.stderr);
    let captured = "";
    process.stderr.write = ((chunk: string | Uint8Array) => {
      captured += String(chunk);
      return true;
    }) as typeof process.stderr.write;
    try {
      await fn();
    } finally {
      process.stderr.write = original;
    }
    return captured;
  };

  const pause: EngineCommand = { type: "pause", correlationId: "req-1" };

  test("stays silent with default credentials when the server accepts them (--no-auth)", async () => {
    const miravoHome = await mkdtemp(join(tmpdir(), "miravo-noauth-test-"));
    Bun.env["MIRAVO_HOME"] = miravoHome;
    globalThis.fetch = (async () =>
      Response.json({
        success: true,
        command: "pause",
        correlationId: "req-1",
        message: "paused",
      })) as unknown as typeof fetch;

    const stderr = await withStderr(async () => {
      await executeAdminCommand("http://127.0.0.1:8080", pause, 1_000);
    });
    await rm(miravoHome, { recursive: true, force: true });

    expect(stderr).not.toContain("default admin credentials");
  });

  test("prints the notice to stderr once when the server rejects default credentials", async () => {
    unlockLogger();
    configureLogger({ quiet: false });
    lockLogger();
    const miravoHome = await mkdtemp(join(tmpdir(), "miravo-401-test-"));
    Bun.env["MIRAVO_HOME"] = miravoHome;
    globalThis.fetch = (async () =>
      Response.json(
        { code: "UNAUTHORIZED", message: "Authentication required." },
        { status: 401 },
      )) as unknown as typeof fetch;

    const stderr = await withStderr(async () => {
      await expect(executeAdminCommand("http://127.0.0.1:8080", pause, 1_000)).rejects.toThrow();
      await expect(executeAdminCommand("http://127.0.0.1:8080", pause, 1_000)).rejects.toThrow();
    });
    await rm(miravoHome, { recursive: true, force: true });

    expect(stderr.match(/default admin credentials were rejected/g)?.length).toBe(1);
  });
});
