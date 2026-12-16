# Miravo — Factory Simulator

Miravo is an open-source factory simulator that generates realistic industrial data for whatever you're building. Factories are defined by asset models (`.asset.yaml`) and templates (`.miravo.yaml`).
**Architecture:** Config → Asset Runtime → Scheduler → Generators/Faults → Line Runtime → Asset Graph → Event Bus → Protocol Adapters (MQTT/OPC UA/Modbus).

## Stack & Conventions

- **Core:** Bun (NOT Node.js), TypeScript (strict), Bun workspaces (NOT Turborepo). Root `package.json` is `"private": true` with devDeps only.
- **Data/Events:** Zod (single source of truth), `mitt` (typed bus), `yaml` package (NOT `js-yaml`).
- **Tooling:** Biome (lint/format), `bun:test`, consola, Commander.js, `@clack/prompts`.
- **IDs/Packages:** Pattern-based IDs (`pump-001`) with nanoid fallback. `@miravo/*` internal packages. `"workspace:*"` for inter-package deps.
- **Git Branches:** `feat/`, `fix/`, `refactor/`, `docs/`.
- **Git Commits:** Conventional commits (`feat:`, `fix:`, `refactor:`, `chore:`, `docs:`). Every commit is signed off (`git commit -s`); never commit without it.
- **Hooks:** Lefthook pre-commit runs Biome on staged files, `bun run typecheck` (incremental) and knip; pre-push runs test, knip and jscpd. Before committing, run `bun run typecheck --force` yourself — the hook's incremental run can miss errors.

## Commands

```bash
bun install                          # Install all workspace deps
bun add <pkg> --cwd packages/core    # Add dep to specific package
bun run dev                          # Backend (bun --watch) + Vite frontend; Ctrl+C stops both
bun run dev:server | dev:ui          # Start only backend (restarts on change) | only Vite frontend
bun run test | test:integration | e2e # Unit | integration (tests/validation + 3 CLI files) | agent-browser end-to-end (starts its own server+ui; `bun run e2e <name>` runs matching files)
bun run test:soak                    # Opt-in full-plant Kestrel runs in tests/soak (long; not in CI)
bun run typecheck --force            # tsc -b --force (Bun doesn't typecheck; plain incremental runs hide real errors)
bun run lint | lint:ci | lint:fix    # Biome checks
bun run format                       # Biome format --write
bun run build:standalone             # Build standalone binary
bun run packages/cli/src/index.ts    # Run CLI directly
bun run bump <version>               # Bump version across all packages
bun run gen:openapi                  # Regenerate docs/api/openapi.json + console admin client
bun run knip | jscpd                 # Detect unused deps | copy-paste code
```

## Structure

- **Packages:** `cli/` (Commander), `cli-launcher/` (npm launcher), `console/` (React UI), `content/` (built-in models/templates), `core/` (engine), `protocols/` (modbus, mqtt, opcua), `shared/` (types/Zod/admin contract), `web/` (miravo.litmus.io docs).
- **Other:** `docs/wiki/` (architecture notes; start at its README), `examples/`, `skills/miravo/` (agent skill), `scripts/`.
- **Config:** `tests/fixtures/` (stress templates), `biome.json`, `tsconfig.json` (root project refs).

## Architecture & Code Style

- **File Size:** Max 500 LOC. Split cohesive units. Do not extract private methods if it requires threading > 5 parameters—note the reason instead.
- **Data Flow:** One-way: Config → Runtime (mutable assets) → Scheduler → Generators → Line Runtime (per substep, event-driven) → Asset Graph (source of truth) → Bus → Adapters. AI enhances, never blocks.
- **Components:** Never reference directly; use typed `mitt` event bus. `ProtocolAdapter` requires: `start()`, `stop()`, `onTick()`, `getMetrics()`.
- **Bun Native:** Prefer `Bun.file().text()`, `Bun.write()`, `new Bun.Glob()`, `import { $ } from "bun"`, `Bun.env` (auto-loads `.env`), `Bun.sleep()`. Use `import.meta.path === Bun.main` for entry detection.
- **TypeScript:** ES modules only. `import type`. No `any`. Prefer `interface`. `readonly` for immutability. Exhaustive `switch` (handle `default` with `never` check).
- **Errors:** Must include actionable fixes (e.g. "Missing field 'x'. Add 'x: 1'").
- **Data Structures:** Prefer `Map`/`Set` over plain objects for dynamic key collections.

## Testing & Docs Rules

- **Tests (`bun:test`):** Assert specific values/ranges. Never mock system under test. Test multi-tick behavior. Never tweak failing tests to pass. Run tests and report output—do not silently skip failures.
- **Done Criteria:** `bun run typecheck --force && bun run test && bun run lint && bun run knip` all pass. Assertions may change only for intentional, documented contract changes — never weakened or unrelated.
- **Docs Sync:** Task is NOT complete until docs reflect changes. Update `docs/wiki/*.md`, `docs/wiki/diagrams/`, `skills/miravo/`. Mirror factual updates from `packages/web/src/content/docs/en/` to `packages/web/src/content/docs/fr/`.

## Design SSOT (all Miravo UI)

See [`packages/console/DESIGN.md`](./packages/console/DESIGN.md) — identity rules, token layering, and shadcn constraints live there.

## Console Patterns (`packages/console`)

- **State/Data:** Read via TanStack Query + `fetchJSON/Blob` (never `useEffect+fetch`). Real-time via WebSocket → Zustand (`useEngineStore`). Pages read store, not queries.
- **Mutations:** `useMutation` via `use-engine-command-mutation.ts`.
- **Selectors/Keys:** Query keys in `lib/query-keys.ts`. Granular Zustand selectors (use `useShallow` for multiple).
- **Errors:** `RouteErrorBoundary` (crashes), `QueryFetchError` (queries), `toast.error` (actions). Use `getQueryErrorMessage()`.

## Working Rules

- **Typecheck:** use `--force`. The incremental `tsc -b` cache hides real errors.
- **Browser/UI checks:** use agent-browser (`bunx agent-browser skills get core`; `bun run --cwd packages/console e2e:install` once). Console end-to-end specs live in `packages/console/e2e`.
- **Machine load:** keep it low. Don't run full integration suites in parallel with other heavy jobs (evals, builds, other test runs).
