import { afterEach, beforeEach, expect, test } from "bun:test";
import { resetExitCode } from "./cli-test-setup.ts";

beforeEach(resetExitCode);
afterEach(resetExitCode);

test("-n is --name on start and appears on no other command", async () => {
  const { createProgram } = await import("../index.ts");
  const owners: string[] = [];
  const walk = (cmd: import("commander").Command, path: string[]): void => {
    for (const option of cmd.options)
      if (option.short === "-n") owners.push(`${path.join(" ")}:${option.long}`);
    for (const sub of cmd.commands) walk(sub, [...path, sub.name()]);
  };
  walk(createProgram(), []);

  expect(owners).toEqual(["start:--name"]);
});
