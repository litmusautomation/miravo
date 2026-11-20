import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const sourceLauncherPath = require.resolve("../bin/miravo.js");
type DetectMuslDeps = {
  fsModule?: {
    existsSync: (path: string) => boolean;
  };
  spawnSyncFn?: (
    command: string,
    args: string[],
    options: {
      encoding: string;
    },
  ) => {
    stdout?: string;
    stderr?: string;
  };
};

const launcherModule = require(sourceLauncherPath) as {
  resolveBinaryName: (platform: string) => string;
  resolvePackageName: (
    platform: string,
    arch: string,
    options?: DetectMuslDeps,
  ) => string | undefined;
};
const decoder = new TextDecoder();
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function hostPackageName(): string {
  const host = `${process.platform}/${process.arch}`;
  switch (host) {
    case "linux/x64":
      return "@litmusio/miravo-cli-linux-x64";
    case "linux/arm64":
      return "@litmusio/miravo-cli-linux-arm64";
    case "darwin/x64":
      return "@litmusio/miravo-cli-darwin-x64";
    case "darwin/arm64":
      return "@litmusio/miravo-cli-darwin-arm64";
    case "win32/x64":
      return "@litmusio/miravo-cli-windows-x64";
    default:
      throw new Error(`Unsupported launcher test host: ${host}`);
  }
}

async function makeFixture(opts: { withPackage: boolean }): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), "miravo-launcher-"));
  tempDirs.push(root);

  const binDir = join(root, "bin");
  mkdirSync(binDir, { recursive: true });
  const launcherPath = join(binDir, "miravo.js");
  copyFileSync(sourceLauncherPath, launcherPath);

  if (opts.withPackage) {
    const pkgName = hostPackageName();
    const pkgDir = join(root, "node_modules", ...pkgName.split("/"));
    mkdirSync(pkgDir, { recursive: true });
    await Bun.write(
      join(pkgDir, "package.json"),
      `${JSON.stringify({ name: pkgName, version: "0.0.0" })}\n`,
    );
    const binPath = join(pkgDir, process.platform === "win32" ? "miravo.exe" : "miravo");
    await Bun.write(binPath, '#!/usr/bin/env node\nprocess.stdout.write("OK\\n");\n');
    chmodSync(binPath, 0o755);
  }

  return launcherPath;
}

function run(launcherPath: string): { exitCode: number | null; stdout: string; stderr: string } {
  const result = Bun.spawnSync(["node", launcherPath], { stdout: "pipe", stderr: "pipe" });
  return {
    exitCode: result.exitCode,
    stdout: decoder.decode(result.stdout),
    stderr: decoder.decode(result.stderr),
  };
}

describe("miravo launcher", () => {
  test("delegates to the platform binary", async () => {
    const launcherPath = await makeFixture({ withPackage: true });
    const result = run(launcherPath);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("OK\n");
  });

  test("reports a missing platform package", async () => {
    const launcherPath = await makeFixture({ withPackage: false });
    const result = run(launcherPath);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(hostPackageName());
    expect(result.stderr).toContain("--include=optional");
  });

  test("resolves the Windows binary basename", () => {
    expect(launcherModule.resolveBinaryName("win32")).toBe("miravo.exe");
    expect(launcherModule.resolveBinaryName("linux")).toBe("miravo");
    expect(launcherModule.resolveBinaryName("darwin")).toBe("miravo");
  });

  test("selects glibc Linux platform packages", () => {
    const deps = {
      fsModule: { existsSync: () => false },
      spawnSyncFn: () => ({ stdout: "ldd (GNU libc) 2.39", stderr: "" }),
    };

    expect(launcherModule.resolvePackageName("linux", "x64", deps)).toBe(
      "@litmusio/miravo-cli-linux-x64",
    );
    expect(launcherModule.resolvePackageName("linux", "arm64", deps)).toBe(
      "@litmusio/miravo-cli-linux-arm64",
    );
  });

  test("selects musl Linux platform packages", () => {
    const deps = {
      fsModule: { existsSync: () => false },
      spawnSyncFn: () => ({ stdout: "musl libc (x86_64)\nVersion 1.2.5", stderr: "" }),
    };

    expect(launcherModule.resolvePackageName("linux", "x64", deps)).toBe(
      "@litmusio/miravo-cli-linux-x64-musl",
    );
    expect(launcherModule.resolvePackageName("linux", "arm64", deps)).toBe(
      "@litmusio/miravo-cli-linux-arm64-musl",
    );
  });

  test("selects the glibc package for Ubuntu ldd output", () => {
    const deps = {
      fsModule: { existsSync: () => false },
      spawnSyncFn: () => ({ stdout: "ldd (Ubuntu GLIBC 2.39-0ubuntu8.5) 2.39", stderr: "" }),
    };

    expect(launcherModule.resolvePackageName("linux", "x64", deps)).toBe(
      "@litmusio/miravo-cli-linux-x64",
    );
  });
});
