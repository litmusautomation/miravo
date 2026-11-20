import { confirm, isCancel } from "@clack/prompts";
import { MiravoError } from "@miravo/shared";
import { isNoInput, writeStatus } from "../logger.ts";

interface ConfirmDestructiveActionOptions {
  readonly message: string;
  readonly yes?: boolean | undefined;
  readonly command: string;
}

export async function confirmDestructiveAction(
  options: ConfirmDestructiveActionOptions,
): Promise<boolean> {
  if (options.yes) return true;

  if (isNoInput() || !process.stdout.isTTY || !process.stdin.isTTY) {
    throw new MiravoError(
      `Confirmation required for '${options.command}'.`,
      `Run '${options.command} --yes' after verifying the target.`,
    );
  }

  const confirmed = await confirm({ message: options.message });
  if (isCancel(confirmed) || confirmed !== true) {
    writeStatus("Canceled.");
    return false;
  }

  return true;
}
