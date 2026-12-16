# Contributing

Thanks for helping with Miravo. By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

Install [Bun](https://bun.sh) before setup. Miravo uses Bun workspaces, not Node.js or Turborepo.

```bash
git clone https://github.com/litmusautomation/miravo.git
cd miravo
bun install
bun run dev                      # backend + Vite console
bun run packages/cli/src/index.ts --help
```

## Commands

```bash
bun run typecheck --force       # tsc -b --force (incremental cache hides real errors)
bun run lint                     # Biome; lint:fix and format to autofix
bun run test                     # unit tests
bun run test:integration
bun run test:soak                # opt-in full-plant Kestrel runs (about 15 minutes); not in CI
bun run e2e                      # browser specs; starts its own server + UI (run `bun run --cwd packages/console e2e:install` once)
bun run knip                     # unused deps
bun run jscpd                    # copy-paste detection
```

## Pull requests

1. Branch from `main` as `feat/…`, `fix/…`, `refactor/…`, or `docs/…`.
2. Use [conventional commits](https://www.conventionalcommits.org): `feat:`, `fix:`, `refactor:`, `chore:`, `docs:`. Keep the subject under 72 characters.
3. Keep changes focused. Add or update tests for behavior changes. Assert specific values; do not mock the system under test.
4. Sign off every commit (see [Sign-off](#sign-off-developer-certificate-of-origin)).
5. Before opening the PR, run `bun run typecheck --force && bun run lint && bun run test`. All must pass.
6. Update docs with the change: `docs/wiki/*.md` and `packages/web/src/content/docs/en/**`, mirrored in `fr/**`.

The required status check is `ci-gate`: it passes only when every other CI job passed. CI runs on pull requests and on pushes to `main`.

## Sign-off (Developer Certificate of Origin)

Miravo uses the [Developer Certificate of Origin](https://developercertificate.org) (DCO 1.1). Every commit needs a `Signed-off-by` line that matches the commit author's name and email. Add it with:

```bash
git commit -s -m "feat(core): add thing"
```

The `sign-off` check on each pull request fails if any commit lacks the line. If the branch holds only your own commits and no merges, and `git config user.name` and `git config user.email` match the name and email those commits were authored with, sign them all off and force-push:

```bash
git rebase --signoff origin/main
git push --force-with-lease
```

To fix only the last commit, run `git commit --amend -s --no-edit`. A commit authored by someone else needs that author's own sign-off: ask them to amend it. Rebasing it yourself signs it with your name, which the check does not accept.

Conventions (TypeScript strict, no `any`, Zod schemas, actionable error messages, 500 LOC file cap) are in [AGENTS.md](AGENTS.md).

## Security

Report vulnerabilities privately. See [SECURITY.md](SECURITY.md).

## License

Contributions are licensed under [AGPL-3.0-only](LICENSE).

Support is community-driven; see [Contributing, security and support](README.md#contributing-security-and-support).
