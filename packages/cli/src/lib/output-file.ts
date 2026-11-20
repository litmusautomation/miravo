import { MiravoError } from "@miravo/shared";

export async function assertOutputWritable(
  path: string,
  force: boolean | undefined,
): Promise<void> {
  if (force) return;
  if (!(await Bun.file(path).exists())) return;
  throw new MiravoError(
    "Refusing to overwrite existing output file.",
    `File already exists at ${path}. Pass --force to overwrite.`,
  );
}
