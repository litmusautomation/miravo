import { $ } from "bun";

function getGitBranch(): string | null {
  const result = Bun.spawnSync(["git", "branch", "--show-current"], {
    stderr: "ignore",
    stdout: "pipe",
  });

  if (result.exitCode !== 0) {
    return null;
  }

  const branch = new TextDecoder().decode(result.stdout).trim();
  return branch && branch !== "HEAD" ? branch : null;
}

const branch = Bun.env["CF_PAGES_BRANCH"]?.trim() || getGitBranch() || "main";

await $`wrangler pages deploy out --project-name miravo-web --branch ${branch}`;
