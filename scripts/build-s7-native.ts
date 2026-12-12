#!/usr/bin/env bun
import { createHash } from "node:crypto";
import { cp, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { artifactRange, elfRequirements } from "./elf-native-artifact.ts";

const root = resolve(import.meta.dir, "..");
const native = resolve(root, "packages/protocols/s7/native");
const cache = resolve(native, ".cache");
const sourceUrl = "https://registry.npmjs.org/node-snap7/-/node-snap7-1.0.9.tgz";
const sourceSha256 = "9f57bac2cf593e102e9a6fdb7eb7c42962413faeaf910259a891f420c46a62dd";
const targets = {
  "darwin-arm64": { triple: "aarch64-macos", library: "miravo-s7.node" },
  "darwin-x64": { triple: "x86_64-macos", library: "miravo-s7.node" },
  "linux-x64": { triple: "x86_64-linux-gnu.2.28", library: "miravo-s7.node" },
  "linux-arm64": { triple: "aarch64-linux-gnu.2.28", library: "miravo-s7.node" },
  "linux-x64-musl": { triple: "x86_64-linux-musl", library: "miravo-s7.node" },
  "linux-arm64-musl": { triple: "aarch64-linux-musl", library: "miravo-s7.node" },
  "windows-x64": { triple: "x86_64-windows-gnu", library: "miravo-s7.node" },
} as const;
export type S7NativeTarget = keyof typeof targets;

export function hostS7Target(): S7NativeTarget {
  const os = process.platform === "win32" ? "windows" : process.platform;
  const musl = os === "linux" && hostUsesMusl();
  const label = `${os}-${process.arch}${musl ? "-musl" : ""}`;
  if (!(label in targets))
    throw new Error(
      `Unsupported S7 build host ${label}. Use --target with one of: ${Object.keys(targets).join(", ")}.`,
    );
  return label as S7NativeTarget;
}
// The host compiler's libc can differ from Bun's runtime libc.
function hostUsesMusl(): boolean {
  const message =
    "Cannot determine the host libc. Install the host's ldd command and ensure it is on PATH, then retry the native build.";
  try {
    const result = Bun.spawnSync(["ldd", "--version"], { stdout: "pipe", stderr: "pipe" });
    const version = `${result.stdout.toString()}\n${result.stderr.toString()}`;
    if (/\bmusl\b/i.test(version)) return true;
    if (/\b(?:glibc|gnu libc|gnu c library)\b/i.test(version)) return false;
  } catch (cause) {
    throw new Error(message, { cause });
  }
  throw new Error(message);
}
function run(command: string[]): void {
  const fix = `S7 native build failed (${command[0]}). Install tar and a C++14 compiler for native builds; use Docker for Linux cross/release builds, or set MIRAVO_ZIG to Zig 0.13.0 for Windows cross builds. Retry: bun run scripts/build-s7-native.ts.`;
  try {
    const result = Bun.spawnSync(command, { cwd: native, stdout: "inherit", stderr: "inherit" });
    if (result.exitCode !== 0) throw new Error(fix);
  } catch (cause) {
    throw new Error(fix, { cause });
  }
}
async function patch(path: string, before: string, after: string): Promise<void> {
  const text = await Bun.file(path).text();
  if (!text.includes(before))
    throw new Error(`Pinned Snap7 source mismatch in ${path}. Delete native/.cache and rebuild.`);
  await Bun.write(path, text.replace(before, after));
}

export async function validateNativeArtifact(target: S7NativeTarget, path: string): Promise<void> {
  try {
    const bytes = Buffer.from(await Bun.file(path).arrayBuffer());
    if (target.startsWith("linux-")) {
      const header = artifactRange(bytes, 0, 64);
      const machine = target.includes("arm64") ? 183 : 62;
      if (
        header.readUInt32BE(0) !== 0x7f454c46 ||
        header[4] !== 2 ||
        header[5] !== 1 ||
        header.readUInt16LE(16) !== 3 ||
        header.readUInt16LE(18) !== machine
      )
        throw new Error("ELF architecture or shared-library format does not match the target.");
      const { dependencies, versions } = elfRequirements(bytes);
      const musl = target.endsWith("-musl");
      const libc = musl
        ? `libc.musl-${target.includes("arm64") ? "aarch64" : "x86_64"}.so.1`
        : "libc.so.6";
      if (
        !dependencies.includes(libc) ||
        dependencies.some((name) => (musl ? name === "libc.so.6" : name.startsWith("libc.musl-")))
      )
        throw new Error(`Expected ${libc}; found ${dependencies.join(", ") || "no dependencies"}.`);
      if (!musl) {
        const glibc = versions.filter((version) => version.startsWith("GLIBC_"));
        if (glibc.length === 0) throw new Error("Missing required glibc symbol versions.");
        for (const version of glibc) {
          const parts = /^GLIBC_(\d+)\.(\d+)(?:\.(\d+))?$/.exec(version);
          if (
            !parts ||
            Number(parts[1]) > 2 ||
            (Number(parts[1]) === 2 &&
              (Number(parts[2]) > 28 || (Number(parts[2]) === 28 && Number(parts[3] ?? 0) > 0)))
          ) {
            throw new Error(
              `Requires ${version}, beyond the supported GLIBC_2.28 ABI. Rebuild with MIRAVO_S7_CONTAINER_BUILD=1 using the pinned manylinux builder.`,
            );
          }
        }
      }
    } else if (target.startsWith("darwin-")) {
      const header = artifactRange(bytes, 0, 32);
      const cpu = target === "darwin-arm64" ? 0x0100000c : 0x01000007;
      if (
        header.readUInt32LE(0) !== 0xfeedfacf ||
        header.readUInt32LE(4) !== cpu ||
        header.readUInt32LE(12) !== 6
      )
        throw new Error("Mach-O architecture or dylib format does not match the target.");
    } else {
      const dos = artifactRange(bytes, 0, 64);
      const pe = artifactRange(bytes, dos.readUInt32LE(60), 26);
      if (
        dos.readUInt16LE(0) !== 0x5a4d ||
        pe.readUInt32LE(0) !== 0x00004550 ||
        pe.readUInt16LE(4) !== 0x8664 ||
        pe.readUInt16LE(24) !== 0x20b ||
        (pe.readUInt16LE(22) & 0x2000) === 0
      )
        throw new Error("Expected a Windows x64 PE32+ DLL.");
    }
  } catch (cause) {
    throw new Error(
      `S7 native output does not match ${target}: ${cause instanceof Error ? cause.message : String(cause)} Remove or correct CXX and rebuild with the matching target toolchain.`,
      { cause },
    );
  }
}

async function patchSocketReadiness(snap: string): Promise<void> {
  const path = resolve(snap, "src/sys/snap_msgsock.cpp");
  await patch(
    path,
    '#include "snap_msgsock.h"',
    '#include "snap_msgsock.h"\n#ifndef OS_WINDOWS\n#include <poll.h>\n#endif',
  );
  for (const [method, event] of [
    ["CanRead", "POLLIN"],
    ["CanWrite", "POLLOUT"],
  ] as const) {
    const source = await Bun.file(path).text();
    const signature = `bool TMsgSocket::${method}(int Timeout)\n{`;
    const start = source.indexOf(signature);
    const end = source.indexOf("\n}", start);
    if (start < 0 || end < 0)
      throw new Error(`Pinned Snap7 ${method} source mismatch. Delete native/.cache and rebuild.`);
    const original = source.slice(start + signature.length, end);
    const replacement = `${signature}
#ifndef OS_WINDOWS
    if (FSocket == INVALID_SOCKET) return false;
    struct pollfd descriptor = {static_cast<int>(FSocket), ${event}, 0};
    const int ready = poll(&descriptor, 1, Timeout);
    if (ready < 0) {
        LastTcpError = GetLastSocketError();
        return false;
    }
    if (descriptor.revents & POLLNVAL) {
        LastTcpError = EBADF;
        return false;
    }
    // HUP/ERR are readiness: recv/send must observe EOF or the socket error.
    return ready > 0;
#else${original}
#endif
}`;
    await patch(path, source.slice(start, end + 2), replacement);
  }
}

export async function buildS7Native(
  target: S7NativeTarget,
  output = resolve(native, "lib"),
): Promise<void> {
  if (!(target in targets))
    throw new Error(`Unknown S7 target ${target}. Choose ${Object.keys(targets).join(", ")}.`);
  await mkdir(cache, { recursive: true });
  const archive = resolve(cache, "node-snap7-1.0.9.tgz");
  if (!(await Bun.file(archive).exists())) {
    const response = await fetch(sourceUrl);
    if (!response.ok)
      throw new Error(
        `Cannot download Snap7 (${response.status}). Check access to registry.npmjs.org and retry.`,
      );
    await Bun.write(archive, await response.arrayBuffer());
  }
  const digest = createHash("sha256")
    .update(new Uint8Array(await Bun.file(archive).arrayBuffer()))
    .digest("hex");
  if (digest !== sourceSha256)
    throw new Error(
      `Snap7 source checksum mismatch. Remove ${archive} and retry; never compile unverified source.`,
    );
  const headersArchive = resolve(cache, "node-api-headers-1.9.0.tgz");
  if (!(await Bun.file(headersArchive).exists())) {
    const response = await fetch(
      "https://registry.npmjs.org/node-api-headers/-/node-api-headers-1.9.0.tgz",
    );
    if (!response.ok)
      throw new Error(
        "Cannot download Node-API headers. Check registry.npmjs.org access and retry.",
      );
    await Bun.write(headersArchive, await response.arrayBuffer());
  }
  if (
    createHash("sha256")
      .update(new Uint8Array(await Bun.file(headersArchive).arrayBuffer()))
      .digest("hex") !== "6cbfac49542194ae2c8f1dee5fa2dc00d66bec9cbf3b59e3a4e5f16d14eb0d19"
  )
    throw new Error(`Node-API headers checksum mismatch. Remove ${headersArchive} and rebuild.`);
  const headers = resolve(cache, `node-api-headers-${target}`);
  await rm(headers, { recursive: true, force: true });
  await mkdir(headers, { recursive: true });
  run([
    "tar",
    "-xzf",
    headersArchive,
    "-C",
    headers,
    "--strip-components=1",
    "package/include",
    "package/LICENSE",
  ]);
  const work = resolve(cache, target);
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  run(["tar", "-xzf", archive, "-C", work, "package/deps/snap7", "package/LICENSE"]);
  const snap = resolve(work, "package/deps/snap7");
  await cp(
    resolve(native, "request-validation.h"),
    resolve(snap, "src/core/miravo_request_validation.h"),
  );
  await patch(
    resolve(snap, "src/core/s7_server.cpp"),
    "bool TS7Worker::CheckPDU_in(int PayloadSize)\n{",
    '#include "miravo_request_validation.h"\nbool TS7Worker::CheckPDU_in(int PayloadSize)\n{\n    if (!miravo_s7_validate_packet(reinterpret_cast<const uint8_t*>(PDUH_in), PayloadSize, FPDULength)) return false;',
  );
  // The bridge synchronizes concurrent callbacks itself. Upstream serialization
  // would hide waiting requests from its absolute admission deadline.
  for (let callback = 0; callback < 2; callback++) {
    await patch(resolve(snap, "src/core/s7_server.cpp"), "\t\tCSRWHook->Enter();", "");
    await patch(resolve(snap, "src/core/s7_server.cpp"), "\t\tCSRWHook->Leave();", "");
  }
  // Match the unit rules already used by WriteArea; CHAR/REAL payload lengths
  // are bytes, unlike BYTE/WORD/INT lengths expressed in bits.
  await patch(
    resolve(snap, "src/core/s7_server.cpp"),
    "if ((ReqParams->Items[c].TransportSize == S7WLTimer) || (ReqParams->Items[c].TransportSize == S7WLCounter) || (ReqParams->Items[c].TransportSize == S7WLBit))",
    "if ((ReqData[c]->TransportSize == TS_ResOctet) || (ReqData[c]->TransportSize == TS_ResReal) || (ReqData[c]->TransportSize == TS_ResBit))",
  );
  // Upstream copied six bytes from a four-byte error response. The successful
  // system-state response must use its own six-byte constant.
  await patch(
    resolve(snap, "src/core/s7_server.cpp"),
    "memcpy(SZL.ResData,&SZLNotAvail,sizeof(SZLSysState));",
    "memcpy(SZL.ResData,&SZLSysState,sizeof(SZLSysState));",
  );
  // A one-byte item count; request validation keeps every answer within the PDU.
  await patch(
    resolve(snap, "src/core/s7_types.h"),
    "const int MaxVars     = 20;",
    "const int MaxVars     = 255;",
  );
  await patch(
    resolve(snap, "src/sys/snap_sysutils.h"),
    "#ifdef OS_OSX\n# define CLOCK_MONOTONIC 0\n#endif",
    "#if defined(OS_OSX) && !defined(CLOCK_MONOTONIC)\n# define CLOCK_MONOTONIC 0\n#endif",
  );
  await patch(
    resolve(snap, "src/sys/snap_msgsock.h"),
    "#if defined(OS_WINDOWS) || defined (OS_SOLARIS) || defined(OS_OSX)",
    "#if !defined(MSG_NOSIGNAL) && (defined(OS_WINDOWS) || defined(OS_SOLARIS) || defined(OS_OSX))",
  );
  await patchSocketReadiness(snap);
  await mkdir(output, { recursive: true });
  const spec = targets[target];
  const isMac = target.startsWith("darwin-");
  const isWindows = target === "windows-x64";
  const isLinux = target.startsWith("linux-");
  const samePlatform = target === hostS7Target();
  const zig = isWindows ? Bun.env["MIRAVO_ZIG"] : undefined;
  const container = isLinux && (!samePlatform || Bun.env["MIRAVO_S7_CONTAINER_BUILD"] === "1");
  if (isWindows && !samePlatform && !zig)
    throw new Error(
      "Cross-building S7 for Windows requires Zig 0.13.0. Set MIRAVO_ZIG=/path/to/zig, then rerun the build.",
    );
  if (isMac && process.platform !== "darwin")
    throw new Error(
      `S7 ${target} requires the macOS SDK. Build this target on macOS; all seven release targets remain required.`,
    );
  const compiler = zig ? [zig, "c++", "-target", spec.triple] : [Bun.env["CXX"] ?? "c++"];
  const libraryPath = resolve(output, spec.library);
  const sourceFiles = [
    ...new Bun.Glob("src/sys/*.cpp").scanSync({ cwd: snap, absolute: true }),
    ...new Bun.Glob("src/core/*.cpp").scanSync({ cwd: snap, absolute: true }),
    resolve(snap, "src/lib/snap7_libmain.cpp"),
  ].sort();
  console.log(`Building S7 native library (${target})...`);
  const arguments_ = [
    "-std=c++14",
    "-O2",
    "-fexceptions",
    "-shared",
    ...(isMac
      ? [
          "-arch",
          target === "darwin-arm64" ? "arm64" : "x86_64",
          "-mmacosx-version-min=11.0",
          "-Wl,-install_name,@rpath/miravo-s7.node",
          "-Wl,-undefined,dynamic_lookup",
        ]
      : []),
    ...(!isWindows
      ? [
          "-fPIC",
          "-pthread",
          ...(isLinux ? ["-static-libgcc", "-static-libstdc++", "-Wl,--exclude-libs,ALL"] : []),
        ]
      : [
          ...(zig ? [] : ["-static-libgcc", "-static-libstdc++"]),
          "-D_WINSOCK_DEPRECATED_NO_WARNINGS",
        ]),
    ...["sys", "core", "lib"].map((dir) => `-I${resolve(snap, "src", dir)}`),
    "-DNAPI_VERSION=8",
    `-I${resolve(headers, "include")}`,
    resolve(native, "addon.cpp"),
    resolve(native, "bridge.cpp"),
    ...sourceFiles,
    ...(isWindows ? ["-lws2_32", "-lwinmm"] : []),
    "-o",
    libraryPath,
  ];
  for (const oldName of ["libmiravo-s7.dylib", "libmiravo-s7.so", "miravo-s7.dll"]) {
    await rm(resolve(output, oldName), { force: true });
  }
  await rm(libraryPath, { force: true });
  try {
    if (container) {
      const arm = target.includes("arm64");
      const musl = target.endsWith("-musl");
      const image = musl
        ? "alpine:3.22.2@sha256:4b7ce07002c69e8f3d704a9c5d6fd3053be500b7f1c69fc0d80990c2ad8dd412"
        : arm
          ? "quay.io/pypa/manylinux_2_28_aarch64@sha256:b873ffc316ffe8a154e3dc4872871de2ebd170db4876c8bbd983d42ff320001e"
          : "quay.io/pypa/manylinux_2_28_x86_64@sha256:1e7b8460ad8fb3fb0fbe1cd818845159ac896b4fd17452d56e892c291f3b97a8";
      const compile = arguments_
        .slice(0, -1)
        .map((argument) => argument.replaceAll(root, "/miravo"));
      compile.push(`/output/${spec.library}`);
      run([
        "docker",
        "run",
        "--rm",
        "--platform",
        arm ? "linux/arm64" : "linux/amd64",
        "--mount",
        `type=bind,src=${root},dst=/miravo,readonly`,
        "--mount",
        `type=bind,src=${resolve(output)},dst=/output`,
        "--entrypoint",
        "/bin/sh",
        image,
        "-c",
        `${musl ? "apk add --no-cache g++ >&2 && " : ""}exec g++ "$@"`,
        "s7-build",
        ...compile,
      ]);
    } else {
      run([...compiler, ...arguments_]);
    }
    await validateNativeArtifact(target, libraryPath);
  } catch (cause) {
    await rm(libraryPath, { force: true });
    throw cause;
  }
  for (const artifact of new Bun.Glob("*.{pdb,lib,dll.a}").scanSync({
    cwd: output,
    absolute: true,
  })) {
    await rm(artifact, { force: true });
  }
  const sourceOutput = resolve(output, "s7-source");
  await rm(sourceOutput, { recursive: true, force: true });
  await mkdir(sourceOutput, { recursive: true });
  await cp(snap, resolve(sourceOutput, "snap7"), { recursive: true });
  for (const name of ["bridge.cpp", "addon.cpp", "node-api-windows.h"]) {
    await cp(resolve(native, name), resolve(sourceOutput, name));
  }
  await cp(headers, resolve(sourceOutput, "node-api-headers"), { recursive: true });
  await cp(resolve(native, "CMakeLists.txt"), resolve(sourceOutput, "CMakeLists.txt"));
  await cp(resolve(work, "package/LICENSE"), resolve(sourceOutput, "NODE-SNAP7-LICENSE"));
  await Bun.write(
    resolve(output, "S7-NOTICES.txt"),
    `Snap7 1.4.2 from node-snap7 1.0.9\nNode-API headers 1.9.0: MIT; license and headers in s7-source/node-api-headers/.\nCopyright (C) 2013, 2015 Davide Nardella. LGPL-3.0-or-later.\nSource: ${sourceUrl}\nSHA-256: ${sourceSha256}\n\nThe replaceable shared library links the Miravo bridge to Snap7. Miravo's TypeScript application remains AGPL-3.0-only. The exact corresponding Snap7 source, local fixes, bridge, GPL and LGPL texts are provided in s7-source/. Replace this library with a compatible rebuilt version or set MIRAVO_S7_LIBRARY to its absolute path. Reverse engineering needed to debug modifications to the LGPL library is permitted.\n\nLocal fixes: SZLSystemState copies SZLSysState instead of overreading SZLNotAvail; platform fallback macros preserve existing macOS definitions; request validation bounds-checks DB PDUs and diagnostics before upstream dispatch; multi-item reads and writes are limited by the negotiated PDU instead of 20 items; write-list traversal uses payload transport units consistently with WriteArea; callbacks use the bridge queue instead of upstream serialization so all queued requests share bounded admission deadlines; Unix server socket readiness uses poll instead of FD_SET/select to support descriptors above FD_SETSIZE.\nBuild from the Miravo source checkout: bun run scripts/build-s7-native.ts --target ${target}\nLinux release builds use digest-pinned manylinux glibc 2.28 or Alpine 3.22 GCC containers (MIRAVO_S7_CONTAINER_BUILD=1); ARM requires a native ARM runner or Docker emulation. Set MIRAVO_ZIG to Zig 0.13.0 for Windows cross compilation. Native source builds require C++14 and Bun. To rebuild directly from the included patched source: cmake -S s7-source -B s7-build -DCMAKE_BUILD_TYPE=Release; cmake --build s7-build. Copy the resulting shared library over the one beside this notice.\n`,
  );
}

if (import.meta.main) {
  const argument = process.argv.indexOf("--target");
  const target = (argument === -1 ? hostS7Target() : process.argv[argument + 1]) as S7NativeTarget;
  await buildS7Native(target);
}
