#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const PLATFORM_PACKAGES = new Map([
  ["linux/x64", "@litmusio/miravo-cli-linux-x64"],
  ["linux/arm64", "@litmusio/miravo-cli-linux-arm64"],
  ["linux/x64/musl", "@litmusio/miravo-cli-linux-x64-musl"],
  ["linux/arm64/musl", "@litmusio/miravo-cli-linux-arm64-musl"],
  ["darwin/x64", "@litmusio/miravo-cli-darwin-x64"],
  ["darwin/arm64", "@litmusio/miravo-cli-darwin-arm64"],
  ["win32/x64", "@litmusio/miravo-cli-windows-x64"],
]);

function resolveBinaryName(platform) {
  return platform === "win32" ? "miravo.exe" : "miravo";
}

function detectMuslLibc(options = {}) {
  const fsModule = options.fsModule || fs;
  const spawnSyncFn = options.spawnSyncFn || spawnSync;
  try {
    if (fsModule.existsSync("/etc/alpine-release")) return true;
  } catch {}
  try {
    // Avoid /lib scanning: glibc hosts can also have musl loaders installed.
    const result = spawnSyncFn("ldd", ["--version"], { encoding: "utf8" });
    const combinedOutput = `${result?.stdout || ""}\n${result?.stderr || ""}`;
    if (/\bmusl\b/i.test(combinedOutput)) return true;
  } catch {}
  return false;
}

function resolvePackageName(platform, arch, options = {}) {
  const libc = platform === "linux" && detectMuslLibc(options) ? "/musl" : "";
  return PLATFORM_PACKAGES.get(`${platform}/${arch}${libc}`);
}

function fail(message) {
  process.stderr.write(`miravo: ${message}\n`);
  process.exit(1);
}

function main() {
  const platform = process.platform;
  const arch = process.arch;
  const packageName = resolvePackageName(platform, arch);

  if (!packageName) {
    fail(
      `unsupported platform ${platform}/${arch}. Supported: linux/x64, linux/arm64, darwin/x64, darwin/arm64, win32/x64. Use the install script, Docker, or a standalone archive.`,
    );
  }

  let pkgJsonPath;
  try {
    pkgJsonPath = require.resolve(`${packageName}/package.json`, { paths: [__dirname] });
  } catch {
    fail(
      `${packageName} is not installed. Reinstall with optional dependencies enabled (example: npm install @litmusio/miravo --include=optional). If you use a corporate proxy, allow @litmusio/miravo and @litmusio/miravo-cli-* packages.`,
    );
  }

  const bin = path.join(path.dirname(pkgJsonPath), resolveBinaryName(platform));
  if (!fs.existsSync(bin)) {
    fail(`${packageName} is incomplete: missing binary at ${bin}. Reinstall @litmusio/miravo.`);
  }

  const result = spawnSync(bin, process.argv.slice(2), {
    stdio: "inherit",
    windowsHide: false,
  });
  if (result.error) {
    fail(`failed to spawn ${bin}: ${result.error.message}`);
  }
  process.exit(typeof result.status === "number" ? result.status : 1);
}

if (require.main === module) {
  main();
}

module.exports = { main, resolveBinaryName, resolvePackageName };
