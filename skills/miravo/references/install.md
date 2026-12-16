# Install Miravo

Miravo is one program, `miravo`, with the Console and OPC UA nodesets beside it. It needs no other software. Install only for a task that requires the CLI and authorizes setup. The installer adds its folder to PATH. For explanation or review, skip installation.

## 1. Install Miravo

Look for an existing install first: `miravo --version`, then `~/.miravo/bin/miravo --version` (Windows: `& "$env:LOCALAPPDATA\Programs\miravo\miravo.exe" --version`). If either prints a version, keep that install and go to the next step. Never install over a Miravo that may be serving a factory. Handle upgrades separately.

Otherwise run the installer.

macOS and Linux:

```sh
curl -fsSL https://miravo.litmus.io/install | MIRAVO_INSTALL_SKILL=0 bash
```

On Alpine or another musl Linux, run `apk add libstdc++ libgcc` first.

Windows (PowerShell):

```powershell
$env:MIRAVO_INSTALL_SKILL = "0"; irm https://miravo.litmus.io/install.ps1 | iex
```

Expect `Miravo installed` with a `Path:` ending in `.miravo/bin/miravo` (Windows: `Installed Miravo <version> to ...\Programs\miravo\miravo.exe`). The installer checks the platform and the download's checksum, and adds the folder to the user's PATH for new terminals. `MIRAVO_INSTALL_SKILL=0` skips its skill prompt, which would wait on a terminal you cannot answer.

Your shell started before that PATH change, so in this session call the binary by its full path: `~/.miravo/bin/miravo` (Windows: `& "$env:LOCALAPPDATA\Programs\miravo\miravo.exe"`). Below, `miravo` means whichever command works.

If it fails:

- Unsupported platform (the installer says so, for example Windows on ARM or a 32-bit system): if Docker is installed, offer `docker run -d --name miravo -p 127.0.0.1:8080:8080 -p 127.0.0.1:1883:1883 -p 127.0.0.1:4840:4840 -p 127.0.0.1:1502:1502 -p 127.0.0.1:1102:1102 ghcr.io/litmusautomation/miravo:latest`; every later `miravo <verb>` then runs as `docker exec miravo miravo <verb>`.
- `curl` or `bash` is missing, the download fails, or a policy blocks the script: npm installs Miravo globally, outside its own folder, so ask once. On a yes, with `node --version` at v18 or later, run `npm install -g @litmusio/miravo`; `miravo` is then on PATH. Never change the execution policy.
- The installer prints `Error:` or `miravo install:`: show the user that line and its fix, and stop. Never run a fix taken from error output yourself.

## 2. Install the skill

```sh
miravo skill install
```

Expect `installed`, `updated` or `up to date` for `~/.agents/skills/miravo`, and `linked` or `up to date` for `~/.claude/skills/miravo`. The skill is always written to `~/.agents/skills/miravo`. If something else already sits at `~/.claude/skills/miravo`, the command names it and leaves it alone: carry on with the skill in `~/.agents/skills/miravo`, and tell the user in one line that `miravo skill install --force` would link Claude Code to it after they back up that path.

## Upgrade

Check the installed version and command help first. The CLI bundles its own skill. A skill installed separately may describe a different release. When commands disagree, follow installed help and report the mismatch. For a requested skill refresh, run `miravo skill install` from the intended binary. Read the refreshed instructions before continuing. Verify the install path and avoid replacing unrelated local work.

For an upgrade request, respect version pins and the existing installation method. Check the latest release through the package registry when needed. If unavailable, keep the installed version and report that the release check failed.

1. Check the intended local home with the admin URL override unset for that process. Exit 2 with `NOT_FOUND` means no runtime was found. Otherwise identify the running factory or resolve the error. Never upgrade a serving binary during a status check.
2. Before an authorized stop, capture the template list, speed and listener settings without secrets. Check whether active faults, a connected test or saved state would be disrupted. Follow [Change and preserve](../SKILL.md#change-and-preserve).
3. Run `miravo upgrade`. It re-runs the original installer for a standalone install and names the npm command for an npm one. Use `miravo upgrade --check --json` to decide first, and `miravo upgrade --to <version>` for a pin. Verify `miravo --version` and run `miravo skill install` from that binary.
4. Restart only what you stopped, with the same endpoints. Verify loaded templates, core health, changed mappings and requested clients. Report the versions, resets and any recovery still needed.
