#!/usr/bin/env bun
/**
 * Add publish-ready metadata (manifest + README + LICENSE/NOTICE/third-party notices + console-dist)
 * to dist/<target>/, alongside the binary already produced by build-standalone.ts.
 *
 * Usage: bun run scripts/pack-platform-package.ts <target> <version>
 */
import { cpSync, existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { buildNotices } from "./build-notices.ts";
import { validateNativeArtifact } from "./build-s7-native.ts";

const TARGETS = {
  "linux-x64": { os: ["linux"], cpu: ["x64"], libc: ["glibc"], bin: "miravo" },
  "linux-arm64": { os: ["linux"], cpu: ["arm64"], libc: ["glibc"], bin: "miravo" },
  "linux-x64-musl": { os: ["linux"], cpu: ["x64"], libc: ["musl"], bin: "miravo" },
  "linux-arm64-musl": { os: ["linux"], cpu: ["arm64"], libc: ["musl"], bin: "miravo" },
  "darwin-x64": { os: ["darwin"], cpu: ["x64"], bin: "miravo" },
  "darwin-arm64": { os: ["darwin"], cpu: ["arm64"], bin: "miravo" },
  "windows-x64": { os: ["win32"], cpu: ["x64"], bin: "miravo.exe" },
} as const;

type Target = keyof typeof TARGETS;

const repoRoot = resolve(import.meta.dir, "..");
const LEGAL_FILES = [
  "LICENSE",
  "NOTICE",
  "THIRD_PARTY_NOTICES.md",
  "THIRD_PARTY_LICENSES.txt",
] as const;
const STANDARD_NODESET_FILE = "Opc.Ua.NodeSet2.xml";

function resolveNodeOpcuaNodesetsDir(): string {
  const direct = resolve(repoRoot, "node_modules", "node-opcua-nodesets", "nodesets");
  if (existsSync(resolve(direct, STANDARD_NODESET_FILE))) {
    return direct;
  }

  const bunStoreDir = resolve(repoRoot, "node_modules", ".bun");
  if (existsSync(bunStoreDir)) {
    const fallbackMatches = [
      ...new Bun.Glob(
        `node-opcua-nodesets@*/node_modules/node-opcua-nodesets/nodesets/${STANDARD_NODESET_FILE}`,
      ).scanSync({
        cwd: bunStoreDir,
        absolute: true,
      }),
    ].sort();
    const firstMatch = fallbackMatches[0];
    if (firstMatch !== undefined) {
      return dirname(firstMatch);
    }
  }

  throw new Error(
    `Cannot find node-opcua nodesets (${STANDARD_NODESET_FILE}). Run "bun install" and retry.`,
  );
}

async function main(): Promise<void> {
  const target = process.argv[2] as Target | undefined;
  const version = process.argv[3];
  if (!target || !version || !(target in TARGETS)) {
    console.error("Usage: bun run scripts/pack-platform-package.ts <target> <version>");
    console.error(`Targets: ${Object.keys(TARGETS).join(", ")}`);
    process.exit(1);
  }

  const spec = TARGETS[target];
  const dir = resolve(repoRoot, "dist", target);
  const nativeLibrary = "miravo-s7.node";
  if (!existsSync(resolve(dir, "native", nativeLibrary))) {
    throw new Error(
      `Missing S7 native library for ${target}. Run bun run build:standalone -- --target ${target} before packing.`,
    );
  }
  await validateNativeArtifact(target, resolve(dir, "native", nativeLibrary));
  const consoleDistDir = resolve(dir, "console-dist");
  const nodesetsDir = resolve(dir, "nodesets");

  rmSync(consoleDistDir, { recursive: true, force: true });
  cpSync(resolve(repoRoot, "packages", "console", "dist"), consoleDistDir, {
    recursive: true,
  });

  // Replace entire nodesets directory so OPC UA startup resolves NodeSet XML from package payload.
  rmSync(nodesetsDir, { recursive: true, force: true });
  cpSync(resolveNodeOpcuaNodesetsDir(), nodesetsDir, {
    recursive: true,
  });
  for (const file of ["LICENSE", "NOTICE"]) {
    await Bun.write(resolve(dir, file), Bun.file(resolve(repoRoot, file)));
  }
  buildNotices(dir);
  rmSync(resolve(dir, "licenses"), { recursive: true, force: true });
  cpSync(resolve(repoRoot, "licenses"), resolve(dir, "licenses"), { recursive: true });
  await Bun.write(
    resolve(dir, "README.md"),
    `# @litmusio/miravo-cli-${target}\n\nPre-built miravo binary for ${target}. Consumed by the launcher; install \`@litmusio/miravo\` instead.\n\nMiravo is AGPL-3.0-only licensed. The bundled Snap7 native library is LGPL-3.0-or-later; see native/S7-NOTICES.txt and native/s7-source/ for notices, license texts and corresponding source.\n\nDocs: https://miravo.litmus.io\n`,
  );

  const manifest = {
    name: `@litmusio/miravo-cli-${target}`,
    version,
    description: `Miravo platform binary for ${target}.`,
    license: "AGPL-3.0-only AND LGPL-3.0-or-later",
    repository: {
      type: "git",
      url: "git+https://github.com/litmusautomation/miravo.git",
      directory: `packages/cli-platform/${target}`,
    },
    os: spec.os,
    cpu: spec.cpu,
    ...("libc" in spec ? { libc: spec.libc } : {}),
    engines: { node: ">=18" },
    preferUnplugged: true,
    files: [
      spec.bin,
      "console-dist/",
      "nodesets/",
      "native/",
      "README.md",
      ...LEGAL_FILES,
      "licenses/",
    ],
    publishConfig: { access: "public" },
  };

  await Bun.write(resolve(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`packed dist/${target}`);
}

if (import.meta.path === Bun.main) {
  await main();
}
