import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEngine, loadAssetModel, loadTemplate } from "@miravo/core";
import { stringify } from "yaml";
import { captureStderr, runCliCommand } from "./cli-test-setup.ts";

let root: string;
let previousHome: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "miravo-model-kind-"));
  previousHome = Bun.env["MIRAVO_HOME"];
  Bun.env["MIRAVO_HOME"] = root;
  process.exitCode = 0;
  await runCliCommand(["init", "kind-test"]);
});

afterEach(async () => {
  if (previousHome === undefined) delete Bun.env["MIRAVO_HOME"];
  else Bun.env["MIRAVO_HOME"] = previousHome;
  process.exitCode = 0;
  await rm(root, { recursive: true, force: true });
});

describe("miravo models add --kind", () => {
  test.each(["rotating", "thermal", "packaging"])(
    "%s validates, lints clean and runs as a healthy, maintainable line station",
    async (kind) => {
      await runCliCommand(["models", "add", "machine", "--in", "kind-test", "--kind", kind]);
      expect(process.exitCode).toBe(0);
      const bundle = join(root, "templates", "kind-test");
      const model = await loadAssetModel(join(bundle, "machine.asset.yaml"));
      const entry = join(bundle, "kind-test.miravo.yaml");
      await Bun.write(
        entry,
        stringify({
          kind: "MiravoTemplate",
          version: "1",
          name: "kind-test",
          areas: [
            {
              name: "a",
              lines: [
                {
                  name: "l",
                  assets: [{ model: "machine", id: "machine-001", starting_hours: 100 }],
                  flow: {
                    source: "unlimited",
                    stations: [{ asset: "machine-001", ideal_cycle_s: 4, cycle_cv: 0 }],
                  },
                },
              ],
            },
          ],
          settings: { seed: 42, random_faults: false },
        }),
      );
      for (const command of ["validate", "lint"]) {
        const stdout = await captureStdout(() => runCliCommand([command, "kind-test", "--json"]));
        expect(JSON.parse(stdout)).toMatchObject({ valid: true, diagnostics: [] });
        expect(process.exitCode).toBe(0);
      }

      const template = await loadTemplate(entry);
      const engine = createEngine({
        factoryName: "kind-test",
        seed: 42,
        tickIntervalMs: 1000,
        timeMultiplier: 1,
        persistence: { enabled: false },
      });
      const errors: string[] = [];
      engine.bus.on("engine:error", ({ error }) => errors.push(error.message));
      engine.runtime.registerModel(model);
      engine.runtime.lines.configure(template);
      engine.runtime.setTemplateRandomFaults(template.name, false);
      engine.runtime.spawn("machine", 1, {
        assetName: "machine-001",
        templateId: template.name,
        startingHours: 100,
      });
      engine.runtime.lines.step(0, 0, []);
      for (let i = 0; i < 200; i++) engine.scheduler.tick();
      const asset = engine.runtime.getAsset("machine-001");
      expect(asset?.lifecycleStage).toBe("healthy");
      expect(asset?.members.get("good_count")?.value).toBe(50);
      expect(Object.keys(model.members).length).toBeGreaterThanOrEqual(5);
      expect(Object.keys(model.members).length).toBeLessThanOrEqual(6);
      const fault = model.faults?.[0];
      expect(fault?.precursor?.duration_s).toBeGreaterThanOrEqual(600);
      expect(
        await engine.execute({
          type: "triggerFault",
          assetId: "machine-001",
          fault: fault?.name ?? "",
        }),
      ).toMatchObject({ success: true });
      engine.scheduler.tick();
      expect(asset?.members.get("state_label")?.value).toBe("down_unplanned");
      expect(asset?.members.get(kind === "thermal" ? "fuel_flow" : "speed")?.value).toBe(0);
      if (kind === "thermal") expect(asset?.members.get("temperature")?.value).toBeLessThan(180);
      expect(engine.invokeMethod("machine-001", "Maintain")).toMatchObject({ success: true });
      for (let i = 0; i < 10; i++) engine.scheduler.tick();
      expect(asset?.members.get("state_label")?.value).toBe("running");
      expect(asset?.members.get("good_count")?.value).toBeGreaterThan(50);
      expect(asset?.lifecycleStage).toBe("healthy");
      expect(errors).toEqual([]);
      expect(engine.getMetrics().core.engineErrorsCount).toBe(0);
      expect(engine.getMetrics().core.quarantinedAssetCount).toBe(0);
    },
  );

  test.each([
    { options: ["--kind", "hydraulic"], message: 'Unknown model kind "hydraulic".' },
    {
      options: ["--kind", "rotating", "--from", "centrifugal-pump"],
      message: "Cannot combine --kind with --from.",
    },
  ])("refuses $message without changing the bundle", async ({ options, message }) => {
    const bundle = join(root, "templates", "kind-test");
    const entry = Bun.file(join(bundle, "kind-test.miravo.yaml"));
    const before = await entry.text();
    const stderr = await captureStderr(() =>
      runCliCommand(["models", "add", "machine", "--in", "kind-test", ...options, "--json"]),
    );
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(stderr)).toMatchObject({
      error: { message, hint: expect.any(String) },
    });
    expect(await Bun.file(join(bundle, "machine.asset.yaml")).exists()).toBe(false);
    expect(await entry.text()).toBe(before);
  });

  test("forking a model whose integrator omits its bounds reloads with them unbounded", async () => {
    const source = join(root, "totalizer.asset.yaml");
    await Bun.write(
      source,
      stringify({
        schema_version: "2",
        model: { name: "totalizer" },
        members: {
          flow: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            generator: { type: "sine", center: 5, amplitude: 1, period: 10 },
          },
          total: {
            kind: "variable",
            data_type: "Double",
            access: "read",
            generator: { type: "integrator", input: { member: "flow" } },
          },
        },
      }),
    );

    await runCliCommand(["models", "add", "copy", "--in", "kind-test", "--from", source]);
    expect(process.exitCode).toBe(0);

    const copy = await loadAssetModel(join(root, "templates", "kind-test", "copy.asset.yaml"));
    const total = copy.members["total"];
    expect(total && "generator" in total ? total.generator : undefined).toMatchObject({
      type: "integrator",
      min: -Infinity,
      max: Infinity,
    });
  });
});

async function captureStdout(fn: () => Promise<void>): Promise<string> {
  const originalWrite = process.stdout.write;
  let output = "";
  process.stdout.write = ((chunk: unknown) => {
    output += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    await fn();
    return output;
  } finally {
    process.stdout.write = originalWrite;
  }
}
