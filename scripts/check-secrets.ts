import { resolve } from "node:path";

const GITLEAKS_IMAGE = "ghcr.io/gitleaks/gitleaks:v8.28.0";
const root = resolve(import.meta.dir, "..");

const flags = ["dir", "--redact", "--no-banner", "--exit-code", "1"];
const local = Bun.which("gitleaks");
const cmd = local
  ? [local, ...flags, "--config", `${root}/.gitleaks.toml`, root]
  : [
      "docker",
      "run",
      "--rm",
      "-v",
      `${root}:/repo`,
      GITLEAKS_IMAGE,
      ...flags,
      "--config",
      "/repo/.gitleaks.toml",
      "/repo",
    ];

const proc = Bun.spawn(cmd, { stdout: "inherit", stderr: "inherit" });
process.exit((await proc.exited) === 0 ? 0 : 1);
