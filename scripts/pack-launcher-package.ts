#!/usr/bin/env bun
import { chmodSync, cpSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { buildNotices } from "./build-notices.ts";

const PLATFORMS = [
  "@litmusio/miravo-cli-linux-x64",
  "@litmusio/miravo-cli-linux-arm64",
  "@litmusio/miravo-cli-linux-x64-musl",
  "@litmusio/miravo-cli-linux-arm64-musl",
  "@litmusio/miravo-cli-darwin-x64",
  "@litmusio/miravo-cli-darwin-arm64",
  "@litmusio/miravo-cli-windows-x64",
] as const;

const repoRoot = resolve(import.meta.dir, "..");

async function main(): Promise<void> {
  const version = process.argv[2];
  if (!version) {
    console.error("Usage: bun run scripts/pack-launcher-package.ts <version>");
    process.exit(1);
  }

  const templateDir = resolve(repoRoot, "packages", "cli-launcher");
  const outputDir = resolve(repoRoot, "dist", "launcher");

  rmSync(outputDir, { recursive: true, force: true });
  mkdirSync(resolve(outputDir, "bin"), { recursive: true });

  const launcherBin = resolve(outputDir, "bin", "miravo.js");
  await Bun.write(launcherBin, Bun.file(resolve(templateDir, "bin", "miravo.js")));
  chmodSync(launcherBin, 0o755);
  for (const script of ["install.sh", "install.ps1"]) {
    await Bun.write(resolve(outputDir, script), Bun.file(resolve(templateDir, script)));
  }
  await Bun.write(resolve(outputDir, "README.md"), Bun.file(resolve(repoRoot, "README.md")));
  await Bun.write(resolve(outputDir, "LICENSE"), Bun.file(resolve(templateDir, "LICENSE")));
  await Bun.write(resolve(outputDir, "NOTICE"), Bun.file(resolve(repoRoot, "NOTICE")));
  buildNotices(outputDir);
  cpSync(resolve(repoRoot, "licenses"), resolve(outputDir, "licenses"), { recursive: true });

  const manifest = {
    name: "@litmusio/miravo",
    version,
    description:
      "Open-source factory simulator. Describe a plant and your agent builds it: machines that wear and fail on demand, live over OPC UA, Modbus TCP, S7, MQTT and Sparkplug B.",
    keywords: [
      "factory simulator",
      "industrial simulator",
      "plant simulator",
      "opc ua",
      "opcua",
      "modbus",
      "modbus tcp",
      "siemens s7",
      "s7",
      "mqtt",
      "sparkplug",
      "sparkplug b",
      "unified namespace",
      "uns",
      "iiot",
      "industrial data",
      "test data",
      "agent skills",
      "claude code",
      "codex",
    ],
    homepage: "https://miravo.litmus.io",
    license: "AGPL-3.0-only",
    repository: {
      type: "git",
      url: "git+https://github.com/litmusautomation/miravo.git",
      directory: "packages/cli-launcher",
    },
    bin: { miravo: "bin/miravo.js" },
    files: [
      "bin/",
      "install.sh",
      "install.ps1",
      "README.md",
      "LICENSE",
      "NOTICE",
      "THIRD_PARTY_NOTICES.md",
      "THIRD_PARTY_LICENSES.txt",
      "licenses/",
    ],
    engines: { node: ">=18" },
    optionalDependencies: Object.fromEntries(PLATFORMS.map((name) => [name, version])),
    exports: { "./package.json": "./package.json" },
    publishConfig: { access: "public" },
  };

  await Bun.write(resolve(outputDir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log("packed dist/launcher");
}

if (import.meta.path === Bun.main) {
  await main();
}
