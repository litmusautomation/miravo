import { closestMatch } from "@miravo/shared";
import { Command, type ErrorOptions, Help, type Option, type ParseOptionsResult } from "commander";
import { argvWantsJson, reportUsageError } from "./cli-errors.ts";

const DOCS_URL = "https://miravo.litmus.dev/docs/cli/reference";
const HELP_WIDTH = 100;
const EXAMPLE_ALIGN_LIMIT = 56;

type HelpExample = readonly [command: string, description?: string];

function commandPath(cmd: Command): string[] {
  const names: string[] = [];
  for (let current: Command | null = cmd; current; current = current.parent) {
    names.unshift(current.name());
  }
  return names;
}

function argumentTerm(cmd: Command): string {
  return cmd.registeredArguments
    .map((arg) => {
      const name = `${arg.name()}${arg.variadic ? "..." : ""}`;
      return arg.required ? `<${name}>` : `[${name}]`;
    })
    .join(" ");
}

function formatExamples(examples: readonly HelpExample[]): string[] {
  const width = Math.max(
    0,
    ...examples
      .map(([command]) => command.length)
      .filter((length) => length <= EXAMPLE_ALIGN_LIMIT),
  );
  return examples.map(([command, description]) =>
    description ? `  $ ${command.padEnd(width)}  ${description}` : `  $ ${command}`,
  );
}

class MiravoHelp extends Help {
  override commandUsage(cmd: Command): string {
    if (cmd.commands.length === 0) return super.commandUsage(cmd);
    return `${commandPath(cmd).join(" ")} <command> [options]`;
  }

  override subcommandTerm(cmd: Command): string {
    return [cmd.name(), argumentTerm(cmd)].filter((part) => part.length > 0).join(" ");
  }

  override optionDescription(option: Option): string {
    const parts = [option.description];
    if (option.argChoices) parts.push(`[choices: ${option.argChoices.join(", ")}]`);
    const takesValue = option.required || option.optional;
    if (takesValue && option.defaultValue !== undefined) {
      parts.push(`[default: ${option.defaultValueDescription ?? String(option.defaultValue)}]`);
    }
    if (option.envVar) parts.push(`[env: ${option.envVar}]`);
    if (option.mandatory) parts.push("[required]");
    return parts.join(" ");
  }

  override formatHelp(cmd: Command, helper: Help): string {
    const miravo = cmd instanceof MiravoCommand ? cmd : undefined;
    const isRoot = cmd.parent === null;
    const termWidth = helper.padWidth(cmd, helper);
    const item = (term: string, description: string): string =>
      helper.formatItem(term, termWidth, description, helper);

    const output: string[] = [];
    const description = helper.commandDescription(cmd);
    if (isRoot && description.length > 0) output.push(description, "");
    output.push(`Usage: ${helper.commandUsage(cmd)}`, "");
    if (!isRoot && description.length > 0) output.push(description, "");

    const examples = miravo?.getExamples() ?? [];
    if (examples.length > 0) output.push("Examples:", ...formatExamples(examples), "");

    const args = helper
      .visibleArguments(cmd)
      .map((arg) => item(helper.argumentTerm(arg), helper.argumentDescription(arg)));
    output.push(...helper.formatItemList("Arguments:", args, helper));

    const commandGroups = helper.groupItems(
      [...cmd.commands],
      helper.visibleCommands(cmd),
      (sub) => sub.helpGroup() || "Commands:",
    );
    for (const [group, commands] of commandGroups) {
      const rows = commands.map((sub) =>
        item(helper.subcommandTerm(sub), helper.subcommandDescription(sub)),
      );
      output.push(...helper.formatItemList(group, rows, helper));
    }

    const optionGroups = helper.groupItems(
      [...cmd.options],
      helper.visibleOptions(cmd),
      (option) => option.helpGroupHeading ?? (isRoot ? "Global options:" : "Options:"),
    );
    for (const [group, options] of optionGroups) {
      const rows = options.map((option) =>
        item(helper.optionTerm(option), helper.optionDescription(option)),
      );
      output.push(...helper.formatItemList(group, rows, helper));
    }

    const notes = miravo?.getNotes();
    if (notes) output.push("Notes:", ...notes.split("\n").map((line) => `  ${line}`), "");

    if (isRoot) {
      output.push(`Run 'miravo <command> --help' for details.`, `Docs: ${DOCS_URL}`);
    } else {
      output.push(`Docs: ${miravo?.docsUrl() ?? DOCS_URL}`);
    }
    output.push("");
    return output.join("\n");
  }
}

const DID_YOU_MEAN = /\n\(Did you mean (one of )?(.+?)\?\)$/;

function rewriteParseError(text: string): string {
  return text
    .replace(
      /^(too many arguments(?: for '[^']+')?)\. Expected (\d+) arguments? but got (\d+)\.$/,
      "$1 (expected $2, got $3)",
    )
    .replace(
      /^option '(?:-\w, )?(--[\w-]+)[^']*' argument '[^']*' is invalid\. /,
      "invalid value for $1: ",
    )
    .replace(
      /^command-argument value '[^']*' is invalid for argument '([^']+)'\. /,
      "invalid argument '$1': ",
    )
    .replace(
      /^required option '(?:-\w, )?(--[\w-]+)[^']*' not specified$/,
      "missing required option '$1'",
    )
    .replace(/^option '(?:-\w, )?(--[\w-]+)[^']*' argument missing$/, "missing value for $1")
    .replace(
      /^(invalid [^:]+: )([A-Z])/,
      (_match, head: string, first: string) => `${head}${first.toLowerCase()}`,
    );
}

/**
 * Commander command with structured help (examples, notes, docs link) and the
 * Miravo error contract: parse errors print `error: ...` and exit 1, groups without
 * a subcommand print their help and exit 0, `-h` on an unknown command is an error.
 */
export class MiravoCommand extends Command {
  private readonly helpExamples: HelpExample[] = [];
  private helpNotes: string | undefined;
  private helpDocsUrl: string | undefined;

  constructor(name?: string) {
    super(name);
    this.configureOutput({
      outputError: () => {},
      getOutHelpWidth: () => process.stdout.columns ?? HELP_WIDTH,
    });
  }

  override createCommand(name?: string): MiravoCommand {
    const cmd = new MiravoCommand(name);
    cmd.helpCommand(false);
    return cmd;
  }

  override createHelp(): Help {
    return Object.assign(new MiravoHelp(), this.configureHelp());
  }

  examples(list: readonly HelpExample[]): this {
    this.helpExamples.push(...list);
    return this;
  }

  notes(text: string): this {
    this.helpNotes = text;
    return this;
  }

  docs(url: string): this {
    this.helpDocsUrl = url;
    return this;
  }

  getExamples(): readonly HelpExample[] {
    return this.helpExamples;
  }

  getNotes(): string | undefined {
    return this.helpNotes;
  }

  docsUrl(): string {
    return this.helpDocsUrl ?? `${DOCS_URL}#${commandPath(this).join("-")}`;
  }

  private hasSubcommand(name: string): boolean {
    return this.commands.some((cmd) => cmd.name() === name || cmd.aliases().includes(name));
  }

  override help(): never {
    super.help();
  }

  override parseOptions(argv: string[]): ParseOptionsResult {
    const parsed = super.parseOptions(argv);
    if (this.parent !== null) return parsed;
    const [first, second] = parsed.operands;
    if (first === "help") {
      if (second !== undefined && !this.hasSubcommand(second)) {
        const guess = closestMatch(
          second,
          this.commands.map((cmd) => cmd.name()),
        );
        this.error(
          `error: unknown command '${second}'${guess ? `\n(Did you mean ${guess}?)` : ""}`,
          { code: "commander.unknownCommand" },
        );
      }
      return parsed;
    }
    let group: Command | undefined = this;
    for (const operand of parsed.operands) {
      if (group === undefined || group.commands.length === 0) break;
      const next: Command | undefined = group.commands.find(
        (cmd) => cmd.name() === operand || cmd.aliases().includes(operand),
      );
      if (next === undefined) {
        return {
          operands: parsed.operands,
          unknown: parsed.unknown.filter((arg) => arg !== "-h" && arg !== "--help"),
        };
      }
      group = next;
    }
    return parsed;
  }

  override error(message: string, errorOptions?: ErrorOptions): never {
    let text = message.replace(/^error: /, "");
    const names = commandPath(this);
    const suggestion = DID_YOU_MEAN.exec(text);
    if (suggestion) text = text.slice(0, suggestion.index);
    text = rewriteParseError(text);
    if (errorOptions?.code === "commander.unknownCommand" && this.parent !== null) {
      text = `${text} for '${names.join(" ")}'`;
    }

    const lines: string[] = [];
    if (suggestion) {
      const candidates = (suggestion[2] ?? "").split(", ").map((name) => `'${name}'`);
      lines.push(`Did you mean ${suggestion[1] ? "one of " : ""}${candidates.join(", ")}?`);
    }
    if (errorOptions?.code === "commander.missingArgument") {
      lines.push(`Usage: ${this.createHelp().commandUsage(this)}`);
    }
    const target = names.join(" ");
    lines.push(
      this.commands.length > 0
        ? `Run '${target} --help' for ${this.parent === null ? "the command list" : "available subcommands"}.`
        : `Run '${target} --help' for usage.`,
    );
    reportUsageError(text, argvWantsJson(), lines);
    return super.error(message, errorOptions);
  }
}
