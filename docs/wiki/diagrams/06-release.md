# Release and Versioning

## Versioning Strategy

Miravo follows manual semver with conventional commits. Pre-1.0, the minor version signals features and breaking changes; patches signal fixes.

```mermaid
graph LR
    subgraph "Pre-1.0 Versioning"
        A["0.MINOR.0"] -->|"feat: / breaking"| B["0.MINOR+1.0"]
        A -->|"fix: / refactor:"| C["0.x.PATCH+1"]
    end
    subgraph "Post-1.0 Versioning"
        D["MAJOR.MINOR.PATCH"] -->|"breaking"| E["MAJOR+1.0.0"]
        D -->|"feat:"| F["x.MINOR+1.0"]
        D -->|"fix:"| G["x.x.PATCH+1"]
    end
    B -.->|"stability milestone"| D
```

## Version Locations

`scripts/bump-version.ts` writes `MIRAVO_VERSION` and the Litmus Edge example's image tags, and changes nothing unless every pinned version is found. The launcher and platform package versions come from the version passed to the pack scripts at release time.
`packages/console` is `private: true` and is not published to npm. Its version is not bumped.

```mermaid
graph TD
    BUMP["bun run bump &lt;version&gt;"] --> CONST["packages/shared/src/constants.ts<br/>MIRAVO_VERSION"]
    BUMP --> COMPOSE["examples/miravo-litmus-edge-dfd/docker-compose.yml<br/>image tags"]
```

## Release Flow

`release.yml` has two modes. Both run the same build and check jobs; only publish mode runs the publish jobs.

| | `dry-run` (default) | `publish` |
| --- | --- | --- |
| Trigger | Manual run (`workflow_dispatch`) on any branch | Push of a `v*` tag, or a manual run with `mode: publish` on a `v*` tag |
| Token | `contents: read` and `id-token: none` for every job | Publish jobs add only the scope they need; only the npm job gets `id-token: write` |
| Builds | 7 target archives and `SHA256SUMS`, 8 packed npm packages, both image architectures of `miravo` and `miravo-le-setup`, each built once on a native runner | Same |
| Checks | Tests, install of the packed packages, vulnerability scan (HIGH and CRITICAL, fixable only) of both images on both architectures, a rehearsal push of each image to a throwaway local registry, and a run of the `miravo` image | Same |
| Pushes | None. Nothing reaches npm, GHCR or GitHub Releases. | Draft GitHub Release, npm, GHCR, then the release goes public |
| Gate | None | `RELEASE_ENABLED` is `true`, the ref is a `v*` tag, and each publish job runs in the `release` environment |

Publish mode takes its inputs only from the same run: the publish jobs download the archives, packages and image archives that this run built (the first two by artifact ID). The npm job checks out only `scripts/check-npm-tarballs.sh`, checks every tarball's version against the tag, and passes `--provenance` only when the repository is public.

Each image is built once per architecture and scanned in the same job, then kept as an OCI archive artifact with its sha256 and manifest digest. The publish job checks the checksum and digest, copies the archive to GHCR with `skopeo copy --preserve-digests` (`scripts/oci-image.sh`), and fails unless the registry then serves that digest. So the pushed image is the scanned image, with no rebuild. The `miravo` image takes its binary, console, nodesets, S7 library and notices from the `linux-x64-musl` / `linux-arm64-musl` release archive of the same run (`MIRAVO_PAYLOAD=prebuilt`), the same bytes as the npm packages; plain `docker build .` still compiles from source. `miravo-le-setup` also gets per-architecture tags (`:<version>-amd64`, `:<version>-arm64`) before `:<version>` joins them.

The first release is published by hand (`npm publish` for the 7 platform packages, then the launcher). Then register a trusted publisher on each package (workflow `release.yml`, environment `release`); later releases publish from CI. CI's required check is `ci-gate`. Set `RELEASE_ENABLED` only after the `release` environment (which allows only `v*` tags) and the tag ruleset (which limits who can push `v*` tags) exist. A version published while the repository is private gets no provenance, so the first CI release after going public must be a new version.

A run cannot resume from another run's artifacts. Publish mode fails early when the tag does not match `MIRAVO_VERSION`.

```mermaid
sequenceDiagram
    participant Dev as Developer
    participant Git as Git / GitHub
    participant CI as GitHub Actions
    participant Env as release environment
    participant NPM as npm registry
    participant GHCR as GHCR

    Dev->>Dev: bun run bump 0.2.0
    Dev->>Git: commit, merge to main
    Dev->>Git: git tag v0.2.0, push the tag
    Git->>CI: tag triggers release.yml (publish mode)

    CI->>CI: validate, test, build, pack, install packed packages, build and scan images once
    CI->>Env: publish jobs run in the release environment (v* tags only)
    CI-->>Git: draft GitHub Release with archives + SHA256SUMS
    CI->>NPM: 7 platform packages, then @litmusio/miravo (OIDC; provenance on public repos)
    CI->>CI: purge jsDelivr install scripts, wait until they serve this version
    CI->>GHCR: miravo (amd64 + arm64 manifest) and miravo-le-setup
    CI->>CI: install-check via jsDelivr on Linux, macOS, Windows
    CI-->>Git: publish the GitHub Release
```

## Release Workflow Jobs

A dry run ends after `validate`, `tests`, `binaries`, `docker`, `docker-le-setup`, `checksums`, `pack` and `install-packed`.

```mermaid
graph TD
    START["manual run (dry-run) or v* tag (publish)"] --> VALIDATE["validate<br/>tag matches MIRAVO_VERSION"]
    START --> TESTS["tests<br/>typecheck, tests, lint"]

    VALIDATE --> BINS["binaries matrix<br/>7 targets: archive + npm tarball"]
    BINS --> DOCKER["docker matrix<br/>amd64, arm64: build from the musl archive, scan, OCI archive"]
    VALIDATE --> LESETUP["docker-le-setup<br/>build, scan, OCI archive, amd64 and arm64"]

    BINS --> SUMS["checksums<br/>SHA256SUMS, artifact release-archives"]
    BINS --> PACK["pack<br/>launcher + 8 packages, artifact npm-packages"]
    PACK --> INSTALL["install-packed<br/>install the packed packages"]

    TESTS --> PREL
    SUMS --> PREL
    INSTALL --> PREL
    DOCKER --> PREL
    LESETUP --> PREL
    PREL["publish-release<br/>draft GitHub Release"]

    PREL --> PNPM["publish-npm<br/>7 platform packages, then launcher"]
    TESTS --> PDOCK
    CHECK --> PDOCK
    DOCKER --> PDOCK
    LESETUP --> PDOCK
    PDOCK["publish-docker<br/>push the scanned archive, amd64, arm64"] --> PMAN["publish-docker-manifest<br/>:version, :major.minor, :latest"]
    TESTS --> PLE
    CHECK --> PLE
    DOCKER --> PLE
    LESETUP --> PLE
    PLE["publish-le-setup<br/>push the scanned archives, then :version"]

    PNPM --> CHECK["install-check<br/>jsDelivr install on 3 OSes"]
    CHECK --> PUBLIC["release-public<br/>GitHub Release goes public"]
    PMAN --> PUBLIC
    PLE --> PUBLIC

    classDef publish stroke-dasharray: 5 5
    class PREL,PNPM,PDOCK,PMAN,PLE,CHECK,PUBLIC publish
```

The dashed jobs are publish-only. Each of them except `install-check` (a reusable workflow that runs after `publish-npm`) names the `release` environment. Images publish only after the npm install check passes. The `release` environment accepts only `v*` tags, and a tag ruleset limits who can push them. Every publish job needs `tests`. Only `publish-npm` holds `id-token: write`; only the Docker publish jobs hold `packages: write`; only `publish-release` and `release-public` hold `contents: write`. A prerelease version (one with a `-`) publishes to the npm `next` tag and skips the `latest` and `major.minor` image tags.

## npm Packages

Seven platform packages carry the binary with `console-dist/` and `nodesets/`; the `@litmusio/miravo` launcher lists them as `optionalDependencies` and ships `install.sh` and `install.ps1`. The launcher publishes last so its dependencies and the scripts' downloads already resolve.

```mermaid
graph LR
    P["@litmusio/miravo-cli-&lt;target&gt; × 7<br/>binary + console-dist + nodesets"] --> L["@litmusio/miravo<br/>launcher + install.sh + install.ps1"]
    L --> CDN["cdn.jsdelivr.net/npm/@litmusio/miravo/install.sh"]
    CDN -. "downloads, sha512-checked" .-> P
```

## Decision Record

| Decision | Rationale |
| --- | --- |
| Manual version bumps over auto-compute | Single maintainer; full control over release timing |
| Bump locally, then push commit, then tag | Keeps release intent explicit; CI runs only after a tagged, already-reviewed commit is on remote |
| `v0.x.y` over `v1.0.0` | Schemas and CLI surface are still evolving |
| No Changesets/Release-Please | Overhead not justified for current contributor count |
| npm trusted publishing (OIDC) | No long-lived npm token; npm attaches provenance when the source repo is public |
| Platform packages before the launcher | The launcher's `optionalDependencies` and the install scripts must resolve on the registry |
| Install scripts served from the npm package via jsDelivr | Versioned with the release, no GitHub API rate limit; the publish job purges the version-less URLs |
| Validate the tag against `MIRAVO_VERSION` in `release.yml`; pack scripts stamp the npm manifest versions | One checked-in version source; the npm launcher and platform manifests take the release version at pack time |
| Archives and npm tarballs travel as artifacts within one run, fetched by artifact ID | The publish jobs reuse the built files instead of rebuilding them; a same-name artifact cannot be swapped in |
| Images travel as OCI archives and are pushed with `skopeo copy --preserve-digests` | `docker load` and `docker push` recompress layers and change the digest; an OCI archive keeps the scanned manifest, and the job checks the registry serves it. Push-by-digest from the build job would need a write token in dry runs |
| `tests` runs beside the builds; publish jobs need it | Tests do not delay the builds, and nothing ships untested |
| Actions pinned to commit SHAs, updated by Dependabot | A moved tag cannot change what a job runs |
| Cross-compile on ubuntu-latest | Bun supports `--target` cross-compilation; avoids macOS/Windows runner costs |
| Skip already-published versions | Makes workflow re-runs idempotent |
| Dry-run is the default mode | A manual run can never publish by accident; publishing needs a `v*` tag, `RELEASE_ENABLED`, and the `release` environment, which allows only `v*` tags |
| Artifacts only from the same run | What publishes is exactly what this run built |
| One root `README.md`; internal packages carry none | `pack-launcher-package.ts` copies the root README into the launcher, so GitHub, npm and the container page show the same file; internal packages are private and never reach npm |
| Console shipped in each platform package | `@miravo/console` is private; `console-dist/` sits next to the binary in every platform package and archive |
| OCI labels in Dockerfile | Standard metadata for `docker inspect`, GHCR, and registry UIs |
| Bump to `v1.0.0` when | Template schema, asset model schema, CLI surface, and MQTT topic structure are stable |
