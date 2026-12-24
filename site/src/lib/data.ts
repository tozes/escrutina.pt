/**
 * Data loaders. Read committed JSON from the repository's datasets/ and
 * findings/ directories at build time. The loaders memoize so pages can
 * use them without reloading the disk.
 */

import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { caseSummary, type CaseSource, type CaseSummary } from "../../../src/analysis/lib/case-summary";
import type { SourceKey, Stamp } from "../../../src/analysis/lib/person-guard";
import type { BuyerRollup, HolderRollup, SearchIndex, SiteStats } from "../../../src/analysis/lib/publication";

// Astro is always launched from site/, so cwd()/.. is the repo root in both
// dev and build. We deliberately avoid import.meta.url because Vite bundles
// into dist/.prerender/chunks/ at build time, where relative paths break.
const REPO_ROOT = resolve(process.cwd(), "..");
const FINDINGS_DIR = join(REPO_ROOT, "findings");
const PARLAMENTO_DIR = join(REPO_ROOT, "datasets", "parlamento");
const BASE_INDEX = join(REPO_ROOT, "datasets", "contratos", "index.json");
const ROLLUPS_DIR = join(REPO_ROOT, "datasets", "rollups");

/* ──────────── Findings ──────────── */

let _findings: Map<string, CaseSource> | null = null;
let _summaries: CaseSummary[] | null = null;

function allFindings(): Map<string, CaseSource> {
  if (_findings) return _findings;
  _findings = new Map();
  for (const f of readdirSync(FINDINGS_DIR).filter((name) => name.endsWith(".json"))) {
    const raw = JSON.parse(readFileSync(join(FINDINGS_DIR, f), "utf8")) as CaseSource;
    _findings.set(raw.findingId, raw);
  }
  return _findings;
}

// Only findings explicitly marked status: "published" are rendered.
// Anything else (draft, null, missing) is hidden from the site but
// stays on disk so it can be promoted later. Set SHOW_DRAFTS=1 to
// preview drafts locally.
const SHOW_DRAFTS = process.env.SHOW_DRAFTS === "1";

const isVisible = (f: CaseSource) => SHOW_DRAFTS || f.status === "published";

/** The cases that can be read, as names, dates and counts. By titular. */
export function listFindings(): CaseSummary[] {
  _summaries ??= [...allFindings().values()]
    .filter(isVisible)
    .map(caseSummary)
    .sort((a, b) => a.holderName.localeCompare(b.holderName, "pt") || (a.findingId < b.findingId ? -1 : 1));
  return _summaries;
}

/** The file as reviewed, with amounts: pages read it through lib/case-summary. */
export function getFinding(findingId: string): CaseSource | null {
  const f = allFindings().get(findingId);
  return f && isVisible(f) ? f : null;
}

let _aliasMap: Map<number, number> | null = null;

/**
 * EpT issues one holder record per titularidade; rollups merge them per
 * person. Resolves a duplicate holderId to the canonical one (identity
 * for ids that are already canonical).
 */
export function canonicalHolderId(holderId: number): number {
  if (!_aliasMap) {
    _aliasMap = new Map(getSearchIndex().a);
  }
  return _aliasMap.get(holderId) ?? holderId;
}

export function getFindingsForPolitico(holderId: number): CaseSummary[] {
  const canonical = canonicalHolderId(holderId);
  return listFindings().filter(
    (f) => canonicalHolderId(f.holderId) === canonical,
  );
}

export function getFindingsForCompany(nif: string): CaseSummary[] {
  return listFindings().filter((f) => f.entityNif === nif);
}

/* ──────────── Rollups (datasets/rollups/, built by `bun run rollups`) ── */

let _searchIndex: SearchIndex | undefined;

/** Doubles as the build manifest: getStaticPaths reads only this. */
export function getSearchIndex(): SearchIndex {
  if (_searchIndex) return _searchIndex;
  const index = JSON.parse(readFileSync(join(ROLLUPS_DIR, "search-index.json"), "utf8")) as SearchIndex;
  // An index without people, or from before counts replaced amounts, must not build a site.
  if (index.v !== 2 || !index.p?.length || !index.e?.length || !index.b?.length || !index.a) {
    throw new Error("search-index.json: índice em falta ou de outra versão");
  }
  return (_searchIndex = index);
}

let _siteStats: SiteStats | undefined;

export function getSiteStats(): SiteStats {
  return (_siteStats ??= JSON.parse(readFileSync(join(ROLLUPS_DIR, "stats.json"), "utf8")) as SiteStats);
}

/** Source and dates of the published data, for the figures of a page. */
export function dataStamp(...sources: SourceKey[]): Stamp {
  const { generatedAt, corpus } = getSiteStats();
  return { sources, date: generatedAt.slice(0, 10), until: corpus.lastContractDate };
}

// Rollup reads are deliberately not memoized: each detail page reads exactly
// one small file, and caching ~12k of them would hold the whole dataset
// in memory for the entire build.
export function getPoliticoRollup(holderId: number | string): HolderRollup | null {
  const path = join(ROLLUPS_DIR, "politicos", `${holderId}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

export function getEmpresaRollup(nif: string): any | null {
  const path = join(ROLLUPS_DIR, "empresas", `${nif}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

export function getAdjudicanteRollup(nif: string): BuyerRollup | null {
  const path = join(ROLLUPS_DIR, "adjudicantes", `${nif}.json`);
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

let _adjudicanteSet: Set<string> | null = null;

/** NIFs of public buyers that have an /adjudicantes page. */
export function adjudicantesWithPages(): Set<string> {
  if (!_adjudicanteSet) {
    _adjudicanteSet = new Set(getSearchIndex().b.map((t) => t[0]));
  }
  return _adjudicanteSet;
}

/* ──────────── Corpus stats ──────────── */

let _contractYears: number[] | null = null;

/** Years present in the BASE contracts index, ascending. */
function contractYearsInIndex(): number[] {
  if (_contractYears) return _contractYears;
  _contractYears = [];
  if (existsSync(BASE_INDEX)) {
    try {
      const idx = JSON.parse(readFileSync(BASE_INDEX, "utf8"));
      _contractYears = Object.keys(idx.years ?? {})
        .map((y) => parseInt(y, 10))
        .filter(Number.isFinite)
        .sort((a, b) => a - b);
    } catch {
      // ignore
    }
  }
  return _contractYears;
}

/** Last contract year in the corpus; tracks the data, not the calendar. */
export function lastContractYear(): number {
  return contractYearsInIndex().at(-1) ?? new Date().getFullYear();
}

/** Contract period covered by the corpus, e.g. "2012–2026". */
export function contractPeriod(): string {
  return `${contractYearsInIndex()[0] ?? 2012}–${lastContractYear()}`;
}

/* ──────────── Parlamento ──────────── */

export interface LegislatureIndex {
  legislature: number;
  legislatureRoman: string;
  deputyCount: number;
  initiativeCount: number;
  interventionCount: number;
}

export function listParlamentoLegislatures(): LegislatureIndex[] {
  const indexPath = join(PARLAMENTO_DIR, "index.json");
  if (!existsSync(indexPath)) return [];
  const raw = JSON.parse(readFileSync(indexPath, "utf8"));
  return Object.entries(raw.legislatures ?? {}).map(
    ([k, v]: [string, any]) => ({
      legislature: parseInt(k, 10),
      legislatureRoman: v.legislatureRoman,
      deputyCount: v.deputyCount,
      initiativeCount: v.initiativeCount,
      interventionCount: v.interventionCount,
    }),
  );
}

/* ──────────── Formatters ──────────── */

export function formatEUR(n: number): string {
  return new Intl.NumberFormat("pt-PT", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  }).format(n);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return iso.slice(0, 10);
}
