# site/

Astro static site for escrutina.pt — a blockchain-explorer-style surface
over the committed datasets and findings. Live at https://escrutina.pt
(Vercel deploys `main` automatically).

## Architecture

- **Astro 6**, static output (SSG), Bun runtime.
- **Zero database.** All pages pre-render at build time from
  `../datasets/rollups/` (built by `bun run rollups` at the repo root),
  `../datasets/`, and `../findings/`.
- **One search box** (`components/ds/Omnibox.astro`): `/` focuses it anywhere;
  lazily fetches `/search-index.json` and matches by name (accent-insensitive)
  or NIF prefix. Unindexed NIFs / contract ids fall back to base.gov.pt links.
- **Design system** in `src/components/ds/`, shown live at `/design/`
  (unlisted). `src/styles/tokens.css` is the only source of colour, type and
  spacing; `ds.css` styles the shell and controls; `globals.css` holds the page
  bodies not yet migrated. Dark first; light theme via `data-theme`. Fonts are
  self-hosted in `public/fonts/` (OFL).
- **Charts** (`ds/ChartFrame`, `YearBars`, `ShareBars`): rows come from
  `../src/analysis/lib/explorer.ts`; marks, tip, table and CSV render those same
  rows. `scripts/charts.ts` keeps the measure (`?med=`) and the open table
  (`?gt=<chart id>`) in the address; `scripts/chart-image.ts` draws SVG and PNG.
- **No money next to a person**: ds components take a `scope`; `person`, `case`
  and `declaration` only accept the typed fields of
  `../src/analysis/lib/person-guard.ts`.
- **No person's money**: `src/analysis/lib/publication.ts` removes it before the
  rollups are written, and `ds` components refuse it. Titulares are ordered by
  declared entities with contracts; amounts stay with organisations.

## Data contract

`src/lib/data.ts` reads JSON at build time:

- `../datasets/rollups/search-index.json` — build manifest + omnibox index
  (version 2: `p`/`e` tuples with link class, `a` = duplicate-holder aliases)
- `../datasets/rollups/politicos/<holderId>.json` — per-person rollup
  (one per *person*; duplicate EpT titularidades merged, old ids redirect)
- `../datasets/rollups/empresas/<nif>.json` — company activity profile
- `../datasets/rollups/stats.json` — corpus stats + homepage feeds
- `../findings/*.json` — one Finding per file (only `status: "published"`
  render; `SHOW_DRAFTS=1` to preview drafts)
- `../datasets/parlamento/index.json`, `../datasets/contratos/index.json` —
  corpus stats

Paths resolve via `resolve(process.cwd(), "..")`. Astro must be launched
from this directory. (Don't use `import.meta.url` — Vite bundles `data.ts`
into `dist/.prerender/chunks/` at build time, breaking relative paths.)

## Routes

```
/                              explorer home — omnibox, corpus stats, feeds
/findings                      filterable table of published cases
/findings/<findingId>          one case: editorial narrative + contracts
/politicos                     ranked directory (+ /politicos/pagina/<n>)
/politicos/<holderId>          person: overlap chart, declared links and entities, offices
/empresas                      ranked directory (+ /empresas/pagina/<n>)
/empresas/<nif>                company: contracts, per-year, linked politicians
/about                         methodology
/design                        design-system gallery (unlisted, noindex)
/search-index.json             omnibox index
/og/<findingId>.png            per-finding social cards (entities use default)
```

## Run

```bash
bun run dev     # http://localhost:4321/
bun run build   # → dist/  (~15s, ~13.4k static pages, ~540 MB)
bun run preview # serve dist/

# From the repo root, after a build: browser checks, captures in build/explorer/
CHROME=/path/to/chrome node site/tests/explorer.mjs
```

If entity pages are missing, regenerate the rollups first:
`cd .. && bun run rollups` (needs the contracts NDJSON from the data
release for full numbers; rollups are committed, so a plain clone builds).
`bun run rollups:project` applies the publication rules to the committed files
without any other data.

## Deploy

Fully static; production is Vercel via the GitHub integration — pushing
`main` deploys https://escrutina.pt. Mind file-count limits (~13.4k output
files today) if the corpus grows.

## Adding a finding to the site

Nothing to do inside `site/` — new findings committed to
`../findings/<slug>.json` with `status: "published"` appear automatically
on the next build, linked from the relevant politician and company pages.
