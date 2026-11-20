# Web Deployment

`packages/web` ships as a Cloudflare Pages static app. One Pages Function handles markdown content negotiation; everything else is static.

## Strategy

- `next.config.mjs` uses `output: "export"` and writes the site to `out/`.
- `prepare:static` generates Fumadocs MDX, markdown exports, `llms*.txt`, `agent-setup.md`, `openapi.json` and OG assets before `next build`. `agent-setup.md` is the numbered steps of `skills/miravo/references/install.md` followed by the load-and-hand-off steps in `src/content/agent-setup.md` (`scripts/agent-setup.ts`), so the setup file and the skill's install reference never drift. The first-run flow (a quiet status check, then one "how can I help" question with four outcomes) lives in `skills/miravo/SKILL.md` **First run**; the setup file carries only a short fallback for agents that cannot read the skill. `llms.txt` opens with the setup file, the skill and the Quick Start, then the docs index.
- `wrangler.jsonc` deploys `out/` to Cloudflare Pages project `miravo-web`.
- `functions/_middleware.ts` is the only Pages Function. For `GET` and `HEAD` requests with `Accept: text/markdown` it serves the page's markdown export; every other request passes through.
- `public/_routes.json` includes `/*` and excludes static assets, markdown exports, `/install`, `/install.ps1`, `/agent-setup.md` and well-known files, so they skip the function.
- Every docs page ends with two links: "Edit this page" opens the page source on GitHub, and "Report an issue" opens a new issue pre-filled with the page URL (`src/components/docs/docs-links.tsx`).
- `public/_redirects` sends `/install` and `/install.ps1` to the install scripts served from the npm package. It also makes English root canonical: `/en` -> `/`, `/en/docs/*` -> `/docs/*`. French remains under `/fr`. Moved doc pages (`/docs/core/twin-models`, `/docs/environments/*`, `/docs/platforms/*`, `/docs/cli/platforms/*`, `/docs/console/platforms`) redirect to their current paths for both locales.
- `public/floors/<id>.webp` (the floor page, sidebar hidden) feeds the template pages. `.agents/skills/factory-visuals/scripts/media.mjs` shoots them from a dev UI; re-shoot a floor when its drawing changes.
- The OpenAPI UI stays client-side and loads static `/openapi.json`.

## Commands

Run from `packages/web`:

| Command | Purpose |
| --- | --- |
| `bun run build:pages` | Build static Pages output into `out`. |
| `bun run preview` | Build and run `wrangler pages dev out` locally, including the middleware. |
| `bun run deploy` | Build and deploy `out` to Cloudflare Pages project `miravo-web`, using the current git branch or `main` when detached. |
| `CF_PAGES_BRANCH=<branch> bun run deploy` | Override the target Cloudflare Pages branch for a manual deploy. |

`bun run dev` is only for Next.js authoring. It does not run Pages Functions.

Landing order (`lib/routes/home-page.tsx`): hero, templates, asset models, protocols, integrations ("Connect it to your stack"), use cases, get started, FAQ. The hero keeps the headline, eyebrow, subhead, refinery video and two links (Quick Start, GitHub); the agent setup prompt and the install commands live on the Quick Start page. All copy, English and French, lives in `lib/home.ts`. `credit-line.tsx` renders "Created by Amine Amaach at Litmus" in the landing footer and under every docs page.

The landing-page asset gallery shows eight built-in models, with links to explore the full catalog. Desktop rows follow content height; mobile uses a carousel with the same selection. Check both English and French at desktop and mobile widths when changing gallery content.

Landing protocol-card numbers and use-case totals use the full muted-foreground token. Additional opacity reduces their contrast below the small-text target on dark backgrounds. The shared components apply this treatment to both English and French.

## Deploy workflow

`.github/workflows/deploy-web.yml` runs `bun run deploy` from `packages/web` with a read-only `contents` token and no OIDC token (`id-token: none`).

| Trigger | Result |
| --- | --- |
| Push to `main` | Production deploy, only when the repository variable `SITE_DEPLOY_ENABLED` is `true`. Otherwise the job is skipped. |
| Manual run on any other branch | Preview deploy. The Pages branch is the branch name, so the preview is served at `<branch>.miravo-web-4v0.pages.dev`. |
| Manual run on `main` | Same as a push: production, gated by `SITE_DEPLOY_ENABLED`. |

The workflow does nothing on tags.

Required repository secrets: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.

`scripts/deploy-pages.ts` picks the Pages branch from `CF_PAGES_BRANCH`, then the current git branch, then `main`. The workflow sets `CF_PAGES_BRANCH` to the ref name. Production uses branch `main`; every other name is a preview.

## Verify

Before deploy, run from repo root unless noted:

```bash
bun run typecheck --force
bun run lint
(cd packages/web && bun run build:pages)
```

Check the middleware with `bun run preview` from `packages/web` or on a preview deployment.
