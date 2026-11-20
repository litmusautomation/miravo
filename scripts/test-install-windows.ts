#!/usr/bin/env bun
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { MIRAVO_VERSION } from "../packages/shared/src/constants.ts";

const repoRoot = resolve(import.meta.dir, "..");
const installScript = resolve(repoRoot, "packages", "cli-launcher", "install.ps1");
const TAMPERED_VERSION = "0.0.0-tampered";

function fail(message: string): never {
  console.error(`windows install test failed: ${message}`);
  process.exit(1);
}

async function main(): Promise<void> {
  const tarballPath = process.argv[2];
  if (!tarballPath || process.platform !== "win32") {
    fail("run on Windows with: bun run scripts/test-install-windows.ts <cli-windows-x64.tgz>");
  }
  const tarball = new Uint8Array(await Bun.file(tarballPath).arrayBuffer());
  const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(tarball).digest("base64")}`;
  const tamperedIntegrity = `sha512-${new Bun.CryptoHasher("sha512").update("other").digest("base64")}`;

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const path = decodeURIComponent(new URL(req.url).pathname);
      const base = `http://127.0.0.1:${server.port}`;
      if (path === "/-/package/@litmusio/miravo/dist-tags") {
        return Response.json({ latest: MIRAVO_VERSION });
      }
      if (path === `/@litmusio/miravo-cli-windows-x64/${MIRAVO_VERSION}`) {
        return Response.json({ dist: { tarball: `${base}/cli.tgz`, integrity } });
      }
      if (path === `/@litmusio/miravo-cli-windows-x64/${TAMPERED_VERSION}`) {
        return Response.json({
          dist: { tarball: `${base}/cli.tgz`, integrity: tamperedIntegrity },
        });
      }
      if (path === "/cli.tgz") return new Response(tarball);
      return new Response("not found", { status: 404 });
    },
  });

  const work = mkdtempSync(join(tmpdir(), "miravo-install-ps1-"));
  try {
    for (const shell of ["pwsh", "powershell"]) {
      const installDir = join(work, shell);
      const run = async (
        version = "",
        dir = installDir,
        extraEnv: Record<string, string> = {},
        after = "",
      ) => {
        // Run it the way users do (irm | iex): Invoke-Expression on the script text,
        // which a fresh Windows' default execution policy allows and -File does not.
        const command = `Invoke-Expression (Get-Content -Raw -LiteralPath '${installScript}')${after}`;
        const proc = Bun.spawn([shell, "-NoProfile", "-NonInteractive", "-Command", command], {
          env: {
            ...process.env,
            MIRAVO_INSTALL_REGISTRY: `http://127.0.0.1:${server.port}`,
            MIRAVO_INSTALL_DIR: dir,
            MIRAVO_INSTALL_SKILL: "0",
            MIRAVO_VERSION: version,
            ...extraEnv,
          },
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]);
        return { exitCode, output: `${stdout}${stderr}` };
      };

      for (const label of ["fresh", "reinstall"]) {
        const result = await run();
        if (result.exitCode !== 0)
          fail(`${shell} ${label} install exited ${result.exitCode}:\n${result.output}`);
        if (label === "reinstall" && !result.output.includes("already installed"))
          fail(
            `${shell} reinstall of the same version did not report "already installed":\n${result.output}`,
          );
        const exe = join(installDir, "miravo.exe");
        const version = Bun.spawnSync([exe, "--version"]).stdout.toString().trim();
        if (version !== MIRAVO_VERSION)
          fail(`${shell} ${label}: ${exe} --version printed '${version}'`);
        for (const file of [
          "console-dist/index.html",
          "nodesets/Opc.Ua.NodeSet2.xml",
          "native/miravo-s7.node",
          "native/S7-NOTICES.txt",
          "native/s7-source/CMakeLists.txt",
        ]) {
          if (!(await Bun.file(join(installDir, file)).exists()))
            fail(`${shell} ${label}: missing ${file}`);
        }
        console.log(`${shell} ${label}: installed ${version}`);
      }

      const s7 = join(installDir, "native", "miravo-s7.node");
      const consoleIndex = join(installDir, "console-dist", "index.html");
      const breakages: Array<[string, () => void]> = [
        ["missing native/miravo-s7.node", () => rmSync(s7)],
        [
          "a folder at native/miravo-s7.node",
          () => {
            rmSync(s7);
            mkdirSync(s7);
          },
        ],
        [
          "a folder at console-dist/index.html",
          () => {
            rmSync(consoleIndex);
            mkdirSync(consoleIndex);
          },
        ],
      ];
      for (const [breakage, breakPayload] of breakages) {
        breakPayload();
        const repaired = await run();
        if (repaired.exitCode !== 0 || repaired.output.includes("already installed"))
          fail(`${shell} skipped a same-version install with ${breakage}:\n${repaired.output}`);
        if (!statSync(s7).isFile() || !statSync(consoleIndex).isFile())
          fail(`${shell} did not repair ${breakage}`);
        console.log(`${shell} ${breakage}: reinstalled`);
      }

      const tampered = await run(TAMPERED_VERSION);
      if (tampered.exitCode === 0 || !tampered.output.includes("checksum mismatch")) {
        fail(`${shell} accepted a tarball with the wrong sha512:\n${tampered.output}`);
      }
      console.log(`${shell} tampered: refused`);

      const pathless = join(work, `${shell}-pathless`);
      const kept = await run(
        "",
        pathless,
        { MIRAVO_NO_MODIFY_PATH: "1" },
        '; Write-Output "PROCESS_PATH=$env:Path"',
      );
      const processPath = kept.output.split("PROCESS_PATH=")[1] ?? "";
      if (
        !kept.output.includes("PROCESS_PATH=") ||
        processPath.toLowerCase().includes(pathless.toLowerCase())
      )
        fail(`${shell} changed the process PATH with MIRAVO_NO_MODIFY_PATH=1:\n${kept.output}`);
      if (!kept.output.includes(`Run: & "${join(pathless, "miravo.exe")}" start -t smart-factory`))
        fail(
          `${shell} did not print the full miravo.exe path with MIRAVO_NO_MODIFY_PATH=1:\n${kept.output}`,
        );
      const userPath = Bun.spawnSync([
        shell,
        "-NoProfile",
        "-Command",
        '[Environment]::GetEnvironmentVariable("Path", "User")',
      ]).stdout.toString();
      if (kept.exitCode !== 0 || userPath.toLowerCase().includes(pathless.toLowerCase())) {
        fail(`${shell} changed the user PATH with MIRAVO_NO_MODIFY_PATH=1:\n${kept.output}`);
      }
      console.log(`${shell} MIRAVO_NO_MODIFY_PATH: user PATH unchanged`);
    }
  } finally {
    server.stop(true);
    rmSync(work, { recursive: true, force: true });
  }
  console.log("windows install tests passed");
}

if (import.meta.path === Bun.main) {
  await main();
}
