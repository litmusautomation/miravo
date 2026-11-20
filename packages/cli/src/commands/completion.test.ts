import { afterEach, beforeEach, expect, test } from "bun:test";
import { captureStderr, resetExitCode, runCliCommand } from "./cli-test-setup.ts";

beforeEach(resetExitCode);
afterEach(resetExitCode);

async function captureStdout(fn: () => Promise<void>): Promise<string> {
  const originalWrite = process.stdout.write.bind(process.stdout);
  const chunks: string[] = [];
  process.stdout.write = ((chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    await fn();
  } finally {
    process.stdout.write = originalWrite;
  }
  return chunks.join("");
}

test("completion bash emits static command and option completions", async () => {
  const output = await captureStdout(() => runCliCommand(["completion", "bash"]));

  expect(output).toContain("complete -F _miravo_completion miravo");
  expect(output).toContain("start stop status logs");
  expect(output).toContain("completion help -V");
  expect(output).toContain('"miravo le:export") path="miravo le export"');
  expect(output).toContain("--log-format");
  expect(output).toContain("bash zsh fish");
  expect(output).toContain('"miravo:probe") path="miravo probe"');
  expect(output).toContain("mqtt modbus opcua s7 sparkplug");
  expect(output).toContain("--timeout-ms");
  expect(output).toContain("__miravo_template_ids");
  expect(output).toContain("miravo templates list --json");
  expect(output).toContain("node -e");
  expect(output).not.toContain("bun -e");
  expect(output).toContain('"miravo le export dt") dynamic_suggestions="$(__miravo_model_ids)"');
  expect(output).toContain('--template) COMPREPLY=( $(compgen -W "$(__miravo_template_ids)"');
});

test("completion fish emits static command and option completions", async () => {
  const output = await captureStdout(() => runCliCommand(["completion", "fish"]));

  expect(output).toContain("complete -c miravo");
  expect(output).toContain("__miravo_completion_path");
  expect(output).toContain('test "$(__miravo_completion_path)" = "miravo completion"');
  expect(output).toContain("bash zsh fish");
  expect(output).toContain("-f -n");
  expect(output).toContain("-l log-format -x -a 'pretty json'");
  expect(output).toContain("__miravo_model_ids");
  expect(output).toContain("miravo models list --json");
  expect(output).toContain("node -e");
  expect(output).not.toContain("bun -e");
  expect(output).toContain("-l template -x -a '(__miravo_template_ids)'");
  expect(output).toContain("-l admin-url -x");
  expect(output).not.toContain(" -r");
});

test("completion rejects unsupported shells", async () => {
  await runCliCommand(["completion", "powershell"]);

  expect(process.exitCode).toBe(1);
});

test("completion does not emit update notices on stderr", async () => {
  const stderr = await captureStderr(async () => {
    await captureStdout(() => runCliCommand(["completion", "bash"]));
  });

  expect(stderr).toBe("");
});
