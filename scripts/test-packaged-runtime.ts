#!/usr/bin/env bun
/**
 * Source-free installed-candidate qualification. Compile this harness per target:
 * bun build --compile --target bun-TARGET scripts/test-packaged-runtime.ts --outfile smoke
 * smoke platform.tgz TARGET [--logs DIRECTORY]
 * No candidate build, dependency installation or repository modules at runtime.
 */
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { opcuaDeadline } from "./packaged-runtime/opcua.ts";
import {
  ASSET,
  controls,
  controlToken,
  PROTOCOLS,
  probeAll,
  skill,
  sparkplug,
  start,
  startArgs,
  writeFixture,
} from "./packaged-runtime/scenarios.ts";
import {
  blockPort,
  Candidate,
  check,
  closeServer,
  endpointPort,
  jsonOnly,
  object,
  removeWork,
  until,
} from "./packaged-runtime/support.ts";

const TARGETS = [
  "linux-x64",
  "linux-arm64",
  "linux-x64-musl",
  "linux-arm64-musl",
  "darwin-x64",
  "darwin-arm64",
  "windows-x64",
];

async function sha256(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256");
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk);
  return hasher.digest("hex");
}

async function qualify(candidate: Candidate, root: string): Promise<void> {
  const template = await writeFixture(join(root, "fixture"));
  const a = join(root, "home-a");
  const b = join(root, "home-b");
  const conflictHome = join(root, "home-conflict");
  const first = await start(candidate, a, "candidate-a", template);
  const second = await start(candidate, b, "candidate-b", template);
  const firstPorts = new Set([
    endpointPort(first.adminUrl),
    ...PROTOCOLS.map((protocol) => endpointPort(first.protocols[protocol] ?? "")),
  ]);
  const secondPorts = [
    endpointPort(second.adminUrl),
    ...PROTOCOLS.map((protocol) => endpointPort(second.protocols[protocol] ?? "")),
  ];
  check(
    firstPorts.size === 6 &&
      new Set(secondPorts).size === 6 &&
      secondPorts.every((port) => !firstPorts.has(port)),
    "Two homes reused local listener ports",
  );
  await controls(candidate, a, first);
  await probeAll(candidate, a, first);
  await opcuaDeadline(candidate, a, ASSET);
  await skill(candidate, a);
  await controlToken(candidate, a, first);
  await candidate.stop(a, first);
  await probeAll(candidate, b, second);
  const saved = object(await Bun.file(join(a, "state", "candidate-a.json")).json());
  check(Array.isArray(saved["adapters"]), "Persisted adapters missing");
  for (const protocol of PROTOCOLS) {
    const adapter = object(saved["adapters"].find((item) => object(item)["name"] === protocol));
    check(
      adapter["enabled"] === true &&
        object(adapter["config"])["port"] === endpointPort(first.protocols[protocol] ?? ""),
      `${protocol} did not persist its actual bound port`,
    );
  }
  const blockers: Server[] = [];
  try {
    for (const port of firstPorts) blockers.push(await blockPort(port));
    const restored = await start(candidate, a, "candidate-a", template);
    const restoredPorts = [
      endpointPort(restored.adminUrl),
      ...PROTOCOLS.map((protocol) => endpointPort(restored.protocols[protocol] ?? "")),
    ];
    check(
      restoredPorts.every((port) => !firstPorts.has(port) && !secondPorts.includes(port)),
      "Restore reused an occupied endpoint",
    );
    const detail = await candidate.api(restored, `/assets/${ASSET}`);
    check(
      object(object(detail["parameters"])["gain"])["value"] === 3,
      "Restore lost the validated parameter write",
    );
    await probeAll(candidate, a, restored);
    await sparkplug(candidate, a, restored);
    await candidate.stop(a, restored);
    const occupied = endpointPort(first.protocols["mqtt"] ?? "");
    const failed = await candidate.run(conflictHome, [
      ...startArgs("candidate-conflict", template),
      "--mqtt-port",
      String(occupied),
    ]);
    check(failed.code !== 0, "Explicit listener conflict silently succeeded");
    const failure = jsonOnly(failed.stdout);
    check(
      failure["schemaVersion"] === 1 && failure["status"] === "error",
      "Conflict did not return one versioned startup error",
    );
    const error = object(failure["error"]);
    check(
      typeof error["message"] === "string" &&
        /mqtt|port|bind|address/i.test(error["message"]) &&
        typeof error["hint"] === "string" &&
        error["hint"].length > 0,
      "Conflict error lacks actionable listener diagnostics",
    );
    check(
      !(await Bun.file(join(conflictHome, "detached.json")).exists()),
      "Failed startup committed a pointer",
    );
    await candidate.noHandshake(conflictHome);
    await until("failed startup's owned child exit", async () => {
      const pids = await candidate.ownedPids();
      return pids.length === 1 && pids[0] === second.pid;
    });
    await probeAll(candidate, b, second);
    check(
      blockers.every((server) => server.listening),
      "Failed startup closed a fixture-owned blocker",
    );
  } finally {
    await Promise.all(blockers.map(closeServer));
  }
  await candidate.stop(b, second);
  check(
    (await candidate.ownedPids()).length === 0,
    "Installed candidate left owned daemon processes",
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--help") {
    console.log(
      "Usage: smoke <platform.tgz> <target> [--logs <directory>]\nRuns only the installed absolute executable in disposable homes/cwd. No dependency installs. Failure logs and SHA256 evidence are retained in --logs. Allow up to 8 minutes; no public listeners or external systems are used.",
    );
    return;
  }
  const [archiveArg, target, flag, logArg] = args;
  check(
    archiveArg &&
      target &&
      TARGETS.includes(target) &&
      (args.length === 2 || (args.length === 4 && flag === "--logs" && logArg)),
    "Use smoke <platform.tgz> <target> [--logs <directory>]",
  );
  const [os, arch] = target.split("-");
  check(
    process.platform === (os === "windows" ? "win32" : os) && process.arch === arch,
    `Target ${target} needs native execution or explicit Rosetta, not cross-build-only evidence`,
  );
  if (target.endsWith("-musl"))
    check(await Bun.file("/etc/alpine-release").exists(), "Run musl acceptance in Alpine");
  const archive = resolve(archiveArg);
  const root = await realpath(await mkdtemp(join(tmpdir(), "miravo-packaged-")));
  const logs = logArg ? resolve(logArg) : await mkdtemp(join(tmpdir(), "miravo-packaged-logs-"));
  await mkdir(logs, { recursive: true });
  const installation = join(root, "installation");
  const cwd = join(root, "empty-cwd");
  await mkdir(installation);
  await mkdir(cwd);
  const executable = join(installation, "package", os === "windows" ? "miravo.exe" : "miravo");
  const candidate = new Candidate(executable, cwd, logs);
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
    candidate.interrupt();
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const budget = setTimeout(interrupt, 7 * 60000);
  let passed = false;
  const evidence: Record<string, unknown> = {
    target,
    platform: process.platform,
    architecture: process.arch,
  };
  const saveEvidence = () =>
    Bun.write(join(logs, "evidence.json"), JSON.stringify(evidence, null, 2));
  try {
    evidence["archiveSha256"] = await sha256(archive);
    evidence["harnessSha256"] = await sha256(process.execPath);
    await saveEvidence();
    const listing = await candidate.exec(["tar", "-tzf", archive], cwd);
    check(listing.code === 0, "Cannot list platform tarball; install the runner's tar utility");
    const entries = listing.stdout.trim().split(/\r?\n/);
    check(
      entries.every(
        (entry) => entry.startsWith("package/") && !entry.split(/[\\/]/).includes(".."),
      ),
      "Tarball contains paths outside package/",
    );
    const extracted = await candidate.exec(["tar", "-xzf", archive, "-C", installation], cwd);
    check(extracted.code === 0, "Cannot extract platform tarball");
    const manifest = object(await Bun.file(join(installation, "package", "package.json")).json());
    check(
      manifest["name"] === `@litmusio/miravo-cli-${target}` &&
        typeof manifest["version"] === "string",
      "Tarball target/version metadata mismatch",
    );
    evidence["version"] = manifest["version"];
    evidence["executableSha256"] = await sha256(executable);
    await saveEvidence();
    const version = await candidate.run(cwd, ["--version"], 10000);
    check(
      version.code === 0 && version.stdout.trim() === manifest["version"],
      "Binary version differs from packed candidate metadata",
    );
    const hashes = new Map<string, string>();
    for (const file of [
      "native/miravo-s7.node",
      "native/S7-NOTICES.txt",
      "native/s7-source/CMakeLists.txt",
      "nodesets/Opc.Ua.NodeSet2.xml",
      "console-dist/index.html",
    ]) {
      hashes.set(file, await sha256(join(installation, "package", file)));
      evidence["files"] = Object.fromEntries(hashes);
      await saveEvidence();
    }
    await qualify(candidate, root);
    check(!interrupted, "Smoke exceeded its budget or was interrupted");
    passed = true;
  } finally {
    clearTimeout(budget);
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
    try {
      await candidate.cleanup();
    } finally {
      await removeWork(root);
      console.error(
        `Packaged runtime ${passed ? "checks completed" : "failed"}; bounded logs/evidence: ${logs}`,
      );
    }
  }
  console.log(`Installed candidate ${target}: runtime qualification passed`);
}

if (import.meta.path === Bun.main) {
  await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
