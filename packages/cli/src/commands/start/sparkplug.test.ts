import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MiravoTemplateSchema } from "@miravo/shared";
import { buildSparkplugDefaultConfig, sparkplugEndpoint } from "./sparkplug.ts";

test("parsed Sparkplug template derives node identity from the running factory", () => {
  const template = MiravoTemplateSchema.parse({
    kind: "MiravoTemplate",
    version: "1",
    name: "shared-template",
    areas: [{ name: "area", lines: [{ name: "line", assets: [{ model: "pump" }] }] }],
    protocols: { sparkplug: {} },
  });
  const options = { sparkplugGroup: "test-group", sparkplugPort: 1884 };
  expect(buildSparkplugDefaultConfig(template, options, "factory-alpha")["edgeNodeId"]).toBe(
    "factory-alpha",
  );
  expect(buildSparkplugDefaultConfig(template, options, "factory-beta")["edgeNodeId"]).toBe(
    "factory-beta",
  );
  expect(
    buildSparkplugDefaultConfig(
      template,
      { ...options, sparkplugNode: "explicit-node" },
      "factory-alpha",
    )["edgeNodeId"],
  ).toBe("explicit-node");
});

test("embedded Sparkplug endpoint maps wildcard hosts to loopback", () => {
  expect(sparkplugEndpoint({ host: "0.0.0.0", port: 1884 })).toBe("mqtt://127.0.0.1:1884");
  expect(sparkplugEndpoint({ host: "::", port: 1884 })).toBe("mqtt://127.0.0.1:1884");
  expect(sparkplugEndpoint({ host: "192.168.1.50", port: 1884 })).toBe("mqtt://192.168.1.50:1884");
});

// Owner: CLI adapter factory wiring; adapter-package tests cannot detect instance
// replacement here, and the registry's no-op adapter tests have no MQTT session.
test("factory adapter toggles preserve Sparkplug connection counter", async () => {
  const home = await mkdtemp(join(tmpdir(), "miravo-sparkplug-toggle-"));
  try {
    const fixture = join(import.meta.dir, "../../__tests__/sparkplug-toggle-fixture.ts");
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `import { verifyToggleCounter } from ${JSON.stringify(fixture)}; await verifyToggleCounter();`,
      ],
      {
        env: { ...process.env, MIRAVO_HOME: home },
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    const errors = await new Response(child.stderr).text();
    expect({ exitCode: await child.exited, errors }).toEqual({ exitCode: 0, errors: "" });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
