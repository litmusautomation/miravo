import { basename } from "node:path";
import {
  ConfigNotFoundError,
  ConfigValidationError,
  ExpressionSyntaxError,
  GeneratorConfigError,
  MiravoError,
  ModelNotFoundError,
  ParameterReferenceError,
  TemplateBundleLayoutError,
  TemplateBundleNotFoundError,
  TemplateNotFoundError,
} from "@miravo/shared";
import { ApiError } from "@miravo/shared/admin";
import { CommanderError } from "commander";
import { colors, stripAnsi } from "consola/utils";
import { isDebugMode, shouldStripForStream, writeOutput, writeStatus } from "../logger.ts";

const EXIT_CODE_USAGE = 1;
const EXIT_CODE_TRANSPORT = 2;
const EXIT_CODE_DOMAIN = 3;
const EXIT_CODE_INTERNAL = 4;
/** Ctrl+C during a long-running command (`logs`, `status --watch`): 128 + SIGINT. */
export const EXIT_CODE_INTERRUPTED = 130;

const ISSUES_URL = "https://github.com/litmusautomation/miravo/issues";

/** Bad input from the caller: unknown flag, missing argument, bad value, missing credentials. */
export class UsageError extends MiravoError {
  constructor(message: string, fix: string) {
    super(message, fix, "USAGE");
    this.name = "UsageError";
  }
}

/** Miravo, Litmus Edge, or a broker could not be reached, timed out, or refused auth. */
export class TransportError extends MiravoError {
  constructor(message: string, fix: string, code = "TRANSPORT_ERROR") {
    super(message, fix, code);
    this.name = "TransportError";
  }
}

interface ErrorClass {
  readonly exitCode: number;
  readonly code: string;
}

const TRANSPORT_MESSAGE = /authentication failed|timed out|unreachable/;

function classifyError(error: MiravoError): ErrorClass {
  const cause = (error as { cause?: unknown }).cause;
  if (ApiError.is(cause)) {
    const domain = cause.status === 400 || cause.status === 404 || cause.status === 409;
    return { exitCode: domain ? EXIT_CODE_DOMAIN : EXIT_CODE_TRANSPORT, code: cause.code };
  }
  if (error instanceof UsageError) return { exitCode: EXIT_CODE_USAGE, code: "USAGE" };
  if (error instanceof TransportError || TRANSPORT_MESSAGE.test(error.message)) {
    return {
      exitCode: EXIT_CODE_TRANSPORT,
      code:
        error instanceof TransportError ? (error.context ?? "TRANSPORT_ERROR") : "TRANSPORT_ERROR",
    };
  }
  if (
    error instanceof ModelNotFoundError ||
    error instanceof TemplateNotFoundError ||
    error instanceof TemplateBundleNotFoundError ||
    error instanceof ConfigNotFoundError
  ) {
    return { exitCode: EXIT_CODE_USAGE, code: "NOT_FOUND" };
  }
  if (
    (error instanceof ConfigValidationError &&
      (error.filePath !== undefined || error.diagnostics.length > 0)) ||
    error instanceof TemplateBundleLayoutError ||
    error instanceof ParameterReferenceError ||
    error instanceof GeneratorConfigError ||
    error instanceof ExpressionSyntaxError
  ) {
    return { exitCode: EXIT_CODE_DOMAIN, code: "VALIDATION_ERROR" };
  }
  if (typeof error.context === "string" && /^[A-Z0-9_]+$/.test(error.context)) {
    return { exitCode: EXIT_CODE_USAGE, code: error.context };
  }
  return { exitCode: EXIT_CODE_USAGE, code: "USAGE" };
}

interface CliErrorReport {
  readonly message: string;
  readonly fix?: string | undefined;
  readonly code: string;
  readonly exitCode: number;
  readonly diagnostics?: readonly object[] | undefined;
}

function style(text: string): string {
  return shouldStripForStream(process.stderr.isTTY) ? stripAnsi(text) : text;
}

const PROPER_NOUNS = new Set(["Miravo", "Litmus", "Modbus", "Docker", "Bun", "Node", "Zod"]);

function tidyErrorText(text: string): string {
  const quoted = text.replace(/`([^`\n]+)`/g, "'$1'");
  const first = /^[A-Z][a-z]+/.exec(quoted)?.[0];
  const lowered =
    first && !PROPER_NOUNS.has(first)
      ? `${first.charAt(0).toLowerCase()}${quoted.slice(1)}`
      : quoted;
  return lowered.replace(/([^.])\.$/, "$1");
}

function indentContinuation(text: string): string {
  return text.replace(/\n(?=[^\n])/g, "\n  ");
}

function writeCliError(report: CliErrorReport, json: boolean, extraLines: readonly string[] = []) {
  if (json) {
    const hint = report.fix ?? (extraLines.length > 0 ? extraLines.join(" ") : undefined);
    const envelope = {
      error: {
        code: report.code,
        message: report.message,
        ...(hint ? { hint } : {}),
        exitCode: report.exitCode,
        ...(report.diagnostics && report.diagnostics.length > 0
          ? { diagnostics: report.diagnostics }
          : {}),
      },
    };
    process.stderr.write(`${JSON.stringify(envelope)}\n`);
  } else {
    const label = colors.bold(colors.red("error:"));
    const lines = [`${label} ${indentContinuation(tidyErrorText(report.message))}`, ...extraLines];
    if (report.fix) lines.push(`fix: ${indentContinuation(tidyErrorText(report.fix))}`);
    process.stderr.write(`${style(lines.join("\n"))}\n`);
  }
  process.exitCode = report.exitCode;
}

/**
 * Report a usage error raised while parsing argv (unknown command or flag, missing
 * argument). Exit code 1. `extraLines` carries the "Did you mean" and `--help` pointer.
 */
export function reportUsageError(
  message: string,
  json: boolean,
  extraLines: readonly string[] = [],
): void {
  writeCliError({ message, code: "USAGE", exitCode: EXIT_CODE_USAGE }, json, extraLines);
}

/** True when argv asks for JSON output; parse errors happen before options are available. */
export function argvWantsJson(argv: readonly string[] = process.argv): boolean {
  return argv.includes("--json");
}

/**
 * Handle a caught error in a CLI command action. `MiravoError`s and Commander parse
 * errors are reported in the shared `error:`/`fix:` format and set the exit code.
 * Anything else is re-thrown so `handleFatalCliError` reports it as an internal error.
 */
export function handleCommandError(error: unknown, json = false): void {
  if (error instanceof MiravoError) {
    const { exitCode, code } = classifyError(error);
    writeCliError(
      {
        message: error.message,
        fix: error.fix,
        code,
        exitCode,
        diagnostics:
          error instanceof ConfigValidationError
            ? error.diagnostics.map((d) => ({
                file: error.filePath ? basename(error.filePath) : undefined,
                ...d,
              }))
            : undefined,
      },
      json,
    );
    return;
  }
  if (error instanceof CommanderError) {
    reportUsageError(error.message.replace(/^error: /, ""), json);
    return;
  }
  throw error;
}

interface CommandResultLike {
  readonly success: boolean;
  readonly message: string;
  readonly error?: string | undefined;
}

/**
 * Handle the result of an admin command. Success goes to stdout (suppressed by
 * `--quiet`, or the result object under `--json`). A rejected command is a domain
 * error: exit 3, reported like any other error.
 */
export function handleCommandResult(result: CommandResultLike, json?: boolean): void {
  if (result.success) {
    if (json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    else writeOutput(result.message);
    return;
  }
  writeCliError(
    {
      message: result.message,
      fix: result.error,
      code: "REJECTED",
      exitCode: EXIT_CODE_DOMAIN,
    },
    json ?? false,
  );
}

/** Report a non-fatal problem on stderr as `warning: ...` with an optional `fix:` line. */
export function writeCliWarning(message: string, fix?: string): void {
  const lines = [`${colors.yellow("warning:")} ${indentContinuation(tidyErrorText(message))}`];
  if (fix) lines.push(`fix: ${indentContinuation(tidyErrorText(fix))}`);
  writeStatus(lines.join("\n"));
}

/** Top-level handler for anything that escaped a command action. Exit 4 for non-Miravo errors. */
export function handleFatalCliError(error: unknown): void {
  const json = argvWantsJson();
  if (error instanceof MiravoError || error instanceof CommanderError) {
    handleCommandError(error, json);
    return;
  }
  const unexpected = error instanceof Error ? error : new Error(String(error));
  writeCliError(
    {
      message: `internal error: ${unexpected.message}`,
      fix: `re-run with --debug for the stack trace and report it at ${ISSUES_URL}`,
      code: "INTERNAL_ERROR",
      exitCode: EXIT_CODE_INTERNAL,
    },
    json,
  );
  if (isDebugMode() && !json) {
    process.stderr.write(`${unexpected.stack ?? unexpected.message}\n`);
  }
}
