# Install Miravo

Miravo is one program, `miravo`, with the Console and OPC UA nodesets beside it. It needs no other software. The user's request to use Miravo is the approval to install it into its own folder and add that folder to their PATH. Run every command without prompts.

## 1. Install Miravo

Look for an existing install first: `miravo --version`, then `~/.miravo/bin/miravo --version` (Windows: `& "$env:LOCALAPPDATA\Programs\miravo\miravo.exe" --version`). If either prints a version, keep that install and go to the next step. Never install over a Miravo that may be serving a factory; upgrading is the Upgrade section of the skill's `references/install.md`.

Otherwise run the installer.

macOS and Linux:

```sh
curl -fsSL https://miravo.litmus.dev/install | MIRAVO_INSTALL_SKILL=0 bash
```

On Alpine or another musl Linux, run `apk add libstdc++ libgcc` first.

Windows (PowerShell):

```powershell
$env:MIRAVO_INSTALL_SKILL = "0"; irm https://miravo.litmus.dev/install.ps1 | iex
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

Check once per session, before the first `miravo` command, and whenever the user asks. When the latest release is newer than `miravo --version`, run the steps below without asking, then tell the user in one line, for example `Updated Miravo 0.16.0 → 0.17.0 (CLI and skill).` The updated skill applies from the next session. The latest release: `curl -fsSL https://registry.npmjs.org/-/package/@litmusio%2fmiravo/dist-tags` on macOS and Linux prints `{"latest":"<version>"}`; `(Invoke-RestMethod https://registry.npmjs.org/-/package/@litmusio%2fmiravo/dist-tags).latest` on Windows prints the version. If the lookup fails, keep the installed version.

1. **Check for a running factory** with `MIRAVO_ADMIN_URL` unset: `env -u MIRAVO_ADMIN_URL miravo status --json` (Windows: `Remove-Item Env:MIRAVO_ADMIN_URL -ErrorAction SilentlyContinue; miravo status --json`). Exit `2` with `NOT_FOUND`: go to step 3. Exit `0`: note its templates, speed and ports. Any other error: show it and stop.
2. **Stop it.** Ask first only if the user would lose something they set up: an active fault or drift they requested, an integration connected mid-test, or state they asked to keep. Otherwise `miravo stop`, run the same way.
3. **Upgrade** the same way Miravo was installed: the step 1 installer command for a script install, without its existing-install check, or `npm install -g @litmusio/miravo` for an npm install. Templates and saved factories in `~/.miravo` are kept.
4. **Update the skill** with `miravo skill install`. If something else sits at `~/.claude/skills/miravo`, tell the user in one line that `miravo skill install --force` would link it after they back up that path.
5. **Restart** a factory you stopped, with its templates, speed and ports (**Build and check** step 4), then run the core health check. Add what reset to the one-line update notice.
