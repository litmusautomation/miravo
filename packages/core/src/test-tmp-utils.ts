import { mkdir, rm } from "node:fs/promises";

/** Create a temporary file writer and cleanup function for tests that need tmp directories. */
export function createTmpFileUtils(tmpDir: string) {
  async function writeTmpFile(name: string, content: string): Promise<string> {
    await mkdir(tmpDir, { recursive: true });
    const path = `${tmpDir}/${name}`;
    await Bun.write(path, content);
    return path;
  }

  async function cleanupTmpDir(): Promise<void> {
    await rm(tmpDir, { recursive: true, force: true });
  }

  return { tmpDir, writeTmpFile, cleanupTmpDir };
}
