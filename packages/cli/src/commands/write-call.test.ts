import { afterEach, expect, test } from "bun:test";
import { createEngine } from "@miravo/core";
import { EngineCommandSchema } from "@miravo/shared";
import { ADMIN_API_PREFIX } from "@miravo/shared/admin";
import { resetAdminClientStateForTest } from "../lib/admin-client.ts";
import { captureStderr, resetExitCode, runCliCommand, withEnvVar } from "./cli-test-setup.ts";

afterEach(() => {
  resetExitCode();
  resetAdminClientStateForTest();
});

test("write/call discover declared types and apply real commands, reporting usage and domain failures honestly", async () => {
  const engine = createEngine({
    factoryName: "cli-controls",
    seed: 1,
    persistence: { enabled: false },
  });
  engine.runtime.registerModel({
    schema_version: "2",
    model: { name: "pump" },
    members: {
      label: { kind: "variable", data_type: "String", access: "readwrite", default: "initial" },
      running: { kind: "variable", data_type: "Boolean", access: "readwrite", default: true },
      target: {
        kind: "variable",
        data_type: "UInt16",
        access: "readwrite",
        default: 5,
        eu_range: [0, 10],
      },
    },
    methods: {
      SetTarget: {
        input_arguments: { value: { data_type: "UInt16" } },
        runtime: { type: "set-members", writes: [{ member: "target", argument: "value" }] },
        output_arguments: { accepted: { data_type: "Boolean" } },
      },
      Descriptive: { description: "Not implemented" },
    },
  });
  engine.runtime.spawn("pump", 1);
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (
        request.headers.get("authorization") !==
        `Basic ${Buffer.from("admin:controls-test").toString("base64")}`
      )
        return new Response(null, { status: 401 });
      const path = new URL(request.url).pathname;
      if (path === `${ADMIN_API_PREFIX}/assets/pump-001`)
        return Response.json(engine.getAssetDetail("pump-001"));
      if (path === `${ADMIN_API_PREFIX}/commands`)
        return Response.json(await engine.execute(EngineCommandSchema.parse(await request.json())));
      return new Response(null, { status: 404 });
    },
  });
  const output: string[] = [];
  const originalWrite = process.stdout.write;
  process.stdout.write = ((chunk: unknown) => {
    output.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  async function run(args: string[]) {
    output.length = 0;
    resetExitCode();
    return withEnvVar("MIRAVO_ADMIN_PASSWORD", "controls-test", () =>
      captureStderr(() =>
        runCliCommand([...args, "--json", "--admin-url", `http://127.0.0.1:${server.port}`]),
      ),
    );
  }
  try {
    for (const [member, raw, expected] of [
      ["label", "42", "42"],
      ["running", "false", false],
      ["target", "10", 10],
    ] as const) {
      await run(["write", "pump-001", member, raw]);
      expect(process.exitCode).toBe(0);
      expect(JSON.parse(output.join(""))).toMatchObject({ success: true, command: "setMember" });
      expect(engine.runtime.getAsset("pump-001")?.members.get(member)?.value).toBe(expected);
    }
    const badType = await run(["write", "pump-001", "running", "0"]);
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(badType).error.code).toBe("USAGE");
    expect(engine.runtime.getAsset("pump-001")?.members.get("running")?.value).toBe(false);
    const range = await run(["write", "pump-001", "target", "11"]);
    expect(process.exitCode).toBe(3);
    expect(JSON.parse(range).error.hint).toContain("between 0 and 10");
    expect(engine.runtime.getAsset("pump-001")?.members.get("target")?.value).toBe(10);

    await run(["call", "pump-001", "SetTarget", "--arguments", '{"value":4}']);
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(output.join(""))).toMatchObject({
      success: true,
      command: "invokeMethod",
      data: { outputs: { accepted: true } },
    });
    expect(engine.runtime.getAsset("pump-001")?.members.get("target")?.value).toBe(4);
    for (const invalid of ['{"value":"4"}', '{"value":4,"extra":true}', "[]", "bad-json"]) {
      const stderr = await run(["call", "pump-001", "SetTarget", "--arguments", invalid]);
      expect(process.exitCode).toBe(1);
      expect(JSON.parse(stderr).error.code).toBe("USAGE");
      expect(engine.runtime.getAsset("pump-001")?.members.get("target")?.value).toBe(4);
    }
    const rejection = await run(["call", "pump-001", "SetTarget", "--arguments", '{"value":11}']);
    expect(process.exitCode).toBe(3);
    expect(JSON.parse(rejection).error.message).toContain("outside eu_range");
    const descriptive = await run(["call", "pump-001", "Descriptive"]);
    expect(process.exitCode).toBe(3);
    expect(JSON.parse(descriptive).error.message).toContain("not executable");
    expect(engine.getMetrics().core.engineErrorsCount).toBe(0);
  } finally {
    process.stdout.write = originalWrite;
    server.stop(true);
    await engine.stop();
  }
});
