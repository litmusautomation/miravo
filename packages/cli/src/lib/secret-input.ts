import { isCancel, password } from "@clack/prompts";
import { isNoInput } from "../logger.ts";
import { UsageError } from "./cli-errors.ts";

interface ReadSecretOptions {
  readonly stdinFlag: string;
  readonly prompt: string;
  readonly stdin: boolean | undefined;
}

/**
 * Read a secret without ever taking it from argv: piped stdin when the stdin flag is
 * set, a hidden prompt on a terminal, otherwise a usage error that names the flag.
 */
export async function readSecret(options: ReadSecretOptions): Promise<string> {
  if (options.stdin) {
    const value = (await Bun.stdin.text()).trim();
    if (value.length === 0) {
      throw new UsageError(
        "no secret received on stdin",
        `Pipe the value in, for example: printf %s "$TOKEN" | miravo ... ${options.stdinFlag}`,
      );
    }
    return value;
  }

  if (isNoInput() || !process.stdout.isTTY || !process.stdin.isTTY) {
    throw new UsageError(
      "missing secret and no terminal to prompt on",
      `Pipe the value in with ${options.stdinFlag}.`,
    );
  }

  const value = await password({ message: options.prompt });
  if (isCancel(value) || value.trim().length === 0) {
    throw new UsageError(
      "no secret entered",
      `Re-run and enter a value, or use ${options.stdinFlag}.`,
    );
  }
  return value.trim();
}
