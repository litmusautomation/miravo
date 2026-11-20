# Adding a New Protocol Adapter

Follow this checklist to add a protocol adapter to the Miravo monorepo. Use OPC UA (`@miravo/opcua`) and MQTT (`@miravo/mqtt`) as reference implementations.

## Integration Points

```mermaid
flowchart TD
    NEW["New adapter package"] --> SCAFFOLD["1. Scaffold workspace"]
    SCAFFOLD --> IMPL["2. Implement ProtocolAdapter"]
    IMPL --> SCHEMA["3. Add config schema"]
    SCHEMA --> CLI["4. Wire into CLI"]
    CLI --> DOCKER["5. Update Dockerfile"]
    DOCKER --> RELEASE["6. Update release pipeline"]
    RELEASE --> DOCS["7. Update docs"]

    subgraph "Files to touch"
        SCAFFOLD --> F1["packages/protocols/&lt;name&gt;/package.json"]
        SCAFFOLD --> F2["root package.json workspaces"]
        SCHEMA --> F3["packages/shared/src/schemas/template.ts"]
        CLI --> F4["packages/cli/src/commands/start/index.ts"]
        CLI --> F5["packages/cli/package.json"]
        DOCKER --> F6["Dockerfile"]
        RELEASE --> F7[".github/workflows/release.yml"]
        RELEASE --> F8["scripts/bump-version.ts"]
    end
```

## Checklist

### 1. Scaffold the workspace package

- [ ] Create `packages/protocols/<name>/package.json` with:
  - `"name": "@miravo/<name>"`
  - `"version"` matching current release
  - `"type": "module"`
  - `"exports": { ".": "./src/index.ts" }`
  - `"publishConfig": { "access": "public" }`
  - `"@miravo/shared": "workspace:*"` dependency
- [ ] Create `packages/protocols/<name>/tsconfig.json` with project reference to `../../shared`
- [ ] Add `"packages/protocols/<name>"` to root `package.json` workspaces array
- [ ] Run `bun install` to link the new workspace

### 2. Implement the ProtocolAdapter interface

The adapter must implement the `ProtocolAdapter` interface from `@miravo/shared`:

```mermaid
classDiagram
    class ProtocolAdapter {
        +name: string
        +start(config: ProtocolConfig): Promise~void~
        +stop(): Promise~void~
        +onTick(graph: AssetGraphSnapshot): Promise~void~
        +getMetrics(): AdapterMetrics
    }
```

- [ ] Create `src/adapter.ts` implementing `ProtocolAdapter`
- [ ] Create `src/index.ts` re-exporting the adapter and its typed event bus
- [ ] Ensure `start()` is all-or-nothing (rollback on partial failure)
- [ ] Ensure `stop()` is idempotent (safe to call multiple times or during startup)
- [ ] Handle per-entry errors in `onTick()` so one bad value cannot break the entire tick
- [ ] Create `src/<name>.test.ts` with lifecycle, tick, and error isolation tests

### 3. Add the config schema

- [ ] Add a Zod schema to `packages/shared/src/schemas/template.ts` (e.g., `OPCUAProtocolConfigSchema`)
- [ ] Add the protocol key to the template schema's `protocols` field
- [ ] Export the config type via `z.infer<>`

### 4. Wire into the CLI

- [ ] Add CLI flags in `packages/cli/src/commands/start/index.ts` (e.g., `--<name>`, `--<name>-port`, `--<name>-host`)
- [ ] Register the adapter factory with `engine.registerAvailableAdapter(name, factory, defaultConfig)` in `packages/cli/src/commands/start/index.ts`
- [ ] Call `engine.enableAdapter(name)` if the adapter should start at boot (based on CLI flags)
- [ ] Add `"@miravo/<name>": "workspace:*"` to `packages/cli/package.json` dependencies
- [ ] Document the new flags in the CLI reference (`packages/web/src/content/docs/{en,fr}/cli/reference.mdx`)

### 5. Update the Dockerfile

All three sections in `Dockerfile` must include the new package:

```dockerfile
# deps stage — copy package.json for install caching
COPY packages/protocols/<name>/package.json packages/protocols/<name>/package.json

# runtime stage — copy installed node_modules
COPY --from=deps /app/packages/protocols/<name>/node_modules ./packages/protocols/<name>/node_modules

# Expose the protocol's default port
EXPOSE <port>
```

### 6. Update the release pipeline

- [ ] Nothing to publish: protocol packages are bundled into the CLI binary, and only the launcher and platform packages reach npm. Confirm the standalone build includes the adapter (`bun run build:standalone`).

### 7. Update documentation

- [ ] Create the protocol page in `packages/web/src/content/docs/{en,fr}/(start)/protocols/` (connect, network exposure, a command-line check); internal packages carry no README
- [ ] Add the protocol to every public protocol list: root `README.md`, landing copy (`packages/web/src/lib/home.ts`), site and npm descriptions, `skills/miravo/SKILL.md`
- [ ] Update `ARCHITECTURE.md` system components table
- [ ] Create `docs/wiki/diagrams/NN-<name>-adapter.md` with architecture, lifecycle, and tick flow diagrams
- [ ] Update `docs/wiki/diagrams/README.md` domain index
- [ ] Update `docs/wiki/diagrams/05-data-flow.md` if the adapter changes the end-to-end pipeline
