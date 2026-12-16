import { describe, expect, test } from "bun:test";
import type { Command } from "commander";
import { createProgram } from "./index.ts";
import type { MiravoCommand } from "./lib/cli-help.ts";

const MAX_DESCRIPTION_LENGTH = 60;
const MAX_HELP_WIDTH = 100;

function walk(command: MiravoCommand, path: readonly string[] = []): [string, MiravoCommand][] {
  return command.commands.flatMap((sub) => {
    const subPath = [...path, sub.name()];
    return [[subPath.join(" "), sub as MiravoCommand], ...walk(sub as MiravoCommand, subPath)];
  });
}

function stripSuffixes(text: string): string {
  return text.replace(/(\s*\[[^\]]+\])+$/, "");
}

function renderHelp(command: Command): string {
  let output = "";
  command.configureOutput({
    writeOut: (text) => (output += text),
    writeErr: () => {},
    getOutHelpWidth: () => MAX_HELP_WIDTH,
  });
  command.outputHelp();
  return output;
}

describe("CLI command tree", () => {
  const entries = walk(createProgram());

  test("every description is one line, short, and has no trailing period", () => {
    for (const [path, command] of entries) {
      const description = command.description();
      expect({ path, ok: description.length > 0 }).toEqual({ path, ok: true });
      expect({ path, multiline: description.includes("\n") }).toEqual({ path, multiline: false });
      expect({ path, endsWithPeriod: description.endsWith(".") }).toEqual({
        path,
        endsWithPeriod: false,
      });
      expect({ path, tooLong: description.length > MAX_DESCRIPTION_LENGTH }).toEqual({
        path,
        tooLong: false,
      });
    }
  });

  test("every description starts with a capitalized imperative verb", () => {
    for (const [path, command] of entries) {
      const verb = command.description().split(" ")[0] ?? "";
      expect({ path, verb, ok: /^[A-Z][a-z]+$/.test(verb) && !/(s|ing|ed)$/.test(verb) }).toEqual({
        path,
        verb,
        ok: true,
      });
    }
  });

  test("every flag description is one short line without parenthetical defaults", () => {
    const program = createProgram();
    const commands: [string, MiravoCommand][] = [["miravo", program], ...entries];
    for (const [path, command] of commands) {
      for (const option of command.options) {
        const text = option.description;
        const flag = `${path} ${option.long ?? option.short}`;
        const body = stripSuffixes(text);
        expect({ flag, multiline: text.includes("\n") }).toEqual({ flag, multiline: false });
        expect({ flag, tooLong: body.length > MAX_DESCRIPTION_LENGTH }).toEqual({
          flag,
          tooLong: false,
        });
        expect({ flag, trailingPeriod: body.endsWith(".") }).toEqual({
          flag,
          trailingPeriod: false,
        });
        expect({ flag, parenthetical: /\((default|env):/.test(text) }).toEqual({
          flag,
          parenthetical: false,
        });
      }
    }
  });

  test("help never wraps past 100 columns and never says LE in prose", () => {
    const commands: [string, MiravoCommand][] = [["miravo", createProgram()], ...entries];
    for (const [path, command] of commands) {
      const help = renderHelp(command);
      const tooWide = help.split("\n").filter((line) => line.length > MAX_HELP_WIDTH);
      expect({ path, tooWide }).toEqual({ path, tooWide: [] });
      expect({ path, leJargon: /\bLE\b/.test(help) }).toEqual({ path, leJargon: false });
    }
  });

  test("the top-level command set is exactly the public tree, with no aliases", () => {
    expect(createProgram().commands.map((command) => command.name())).toEqual([
      "start",
      "stop",
      "status",
      "logs",
      "pause",
      "resume",
      "speed",
      "set",
      "write",
      "call",
      "inject",
      "spawn",
      "remove",
      "load",
      "unload",
      "reset",
      "adapter",
      "probe",
      "init",
      "validate",
      "lint",
      "templates",
      "models",
      "le",
      "skill",
      "upgrade",
      "completion",
    ]);
    for (const [path, command] of entries) {
      expect({ path, aliases: command.aliases() }).toEqual({ path, aliases: [] });
    }
  });

  test("no option takes a secret as its value", () => {
    const secretValueFlags = entries.flatMap(([path, command]) =>
      command.options
        .filter((option) => /token|password|secret/i.test(option.long ?? ""))
        .filter((option) => option.required || option.optional)
        .map((option) => `${path} ${option.long}`),
    );

    expect(secretValueFlags).toEqual([]);
  });

  test("every top-level command sits in a help group", () => {
    const ungrouped = createProgram()
      .commands.filter((command) => !command.helpGroup())
      .map((command) => command.name());

    expect(ungrouped).toEqual([]);
  });

  test("every leaf command has an example and a docs link in its help", () => {
    for (const [path, command] of entries) {
      if (command.commands.length > 0) continue;
      const help = renderHelp(command);
      expect({ path, examples: command.getExamples().length > 0 }).toEqual({
        path,
        examples: true,
      });
      expect(help).toContain("Examples:\n  $ miravo ");
      expect(help).toContain("\nDocs: https://miravo.litmus.io/docs/cli/reference#miravo-");
    }
  });

  test("a group without a subcommand prints its help instead of running an action", async () => {
    const groups = entries
      .filter(([, command]) => command.commands.length > 0)
      .map(([path]) => path);
    expect(groups.length).toBeGreaterThan(0);

    for (const path of groups) {
      const program = createProgram();
      for (const [, command] of walk(program)) {
        command.exitOverride();
        command.configureOutput({ writeOut: () => {}, writeErr: () => {} });
      }
      program.exitOverride();
      program.configureOutput({ writeOut: () => {}, writeErr: () => {} });

      const outcome = await program
        .parseAsync(["node", "miravo", ...path.split(" ")])
        .then(() => "ran an action")
        .catch((error: { code?: string }) => error.code);

      expect({ path, outcome }).toEqual({ path, outcome: "commander.help" });
    }
  });
});
