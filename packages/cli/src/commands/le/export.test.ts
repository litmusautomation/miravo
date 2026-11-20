import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureStderr, findCliCommand, resetExitCode, runCliCommand } from "../cli-test-setup.ts";

async function findExport(name: string) {
  resetExitCode();
  const { cmd: le } = await findCliCommand("le");
  const exportCmd = le?.commands.find((c) => c.name() === "export");
  return exportCmd?.commands.find((c) => c.name() === name);
}

describe("miravo le export", () => {
  test("tags requires --device and --protocol, which are labels and a selector, not filters", async () => {
    const tags = await findExport("tags");
    const required = tags?.options.filter((o) => o.required && o.mandatory).map((o) => o.long);

    expect(required).toEqual(["--device", "--protocol"]);
  });

  test.each([
    ["template", "-t", "smart-factory"],
    ["tags", "--device", "plant"],
  ])(
    "%s refuses an unknown --protocol and lists every supported one",
    async (name, flag, value) => {
      resetExitCode();
      const stderr = await captureStderr(() =>
        runCliCommand(["le", "export", name, flag, value, "--protocol", "profinet"]),
      );

      expect(process.exitCode).toBe(1);
      expect(stderr).toContain('unknown protocol "profinet"');
      expect(stderr).toContain("opcua, modbus, mqtt, s7");
    },
  );

  describe("--force on file-writing subcommands", () => {
    let dir = "";
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "miravo-le-export-"));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    const cases: [string, (out: string) => string[], (out: string) => string][] = [
      ["dt", (out) => ["dt", "centrifugal-pump", "-o", out], (out) => out],
      [
        "template",
        (out) => ["template", "-t", "smart-factory", "-o", out],
        (out) => `${out}.le-template.json`,
      ],
    ];

    test.each(cases)(
      "%s refuses an existing file, and overwrites it with --force",
      async (_, args, target) => {
        const out = join(dir, "out");
        await Bun.write(target(out), "keep");

        resetExitCode();
        const stderr = await captureStderr(() => runCliCommand(["le", "export", ...args(out)]));
        expect(process.exitCode).toBe(1);
        expect(stderr).toContain("refusing to overwrite");
        expect(await Bun.file(target(out)).text()).toBe("keep");

        resetExitCode();
        await runCliCommand(["le", "export", ...args(out), "--force"]);
        expect(process.exitCode).toBe(0);
        expect(await Bun.file(target(out)).json()).toBeTruthy();
      },
    );
  });
});
