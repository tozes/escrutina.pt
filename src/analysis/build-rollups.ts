/**
 * Precompute site-ready rollups: one JSON per politico, one per declared
 * company NIF, plus a global search index and corpus stats.
 *
 * Modeled on join-base-politicos.ts — an in-memory NIF index over the EpT
 * declarations plus a single streaming pass over the BASE contratos NDJSON —
 * enriched with the same joins findings.ts performs (modificações, anúncios,
 * entidades, parlamento).
 *
 * Outputs (datasets/rollups/):
 *   politicos/<holderId>.json   — declared links + contract counts per company
 *   empresas/<nif>.json         — full BASE activity profile + linked politicos
 *   search-index.json           — compact tuple arrays for site search/build
 *   stats.json                  — corpus stats + global feeds
 *
 * Determinism: EUR rounded to cents, null/empty optional fields omitted,
 * arrays deterministically sorted, and per-entity files carry no timestamp —
 * combined with write-if-changed, reruns over unchanged data are no-ops.
 * `generatedAt` lives only in stats.json and search-index.json.
 *
 * Privacy: every document goes through lib/publication.ts before it is written.
 * No amount reaches a person's record, and personal NIFs are never read here.
 *
 * Usage:
 *   bun run rollups
 */

import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, unlink } from "node:fs/promises";
import { createInterface } from "node:readline";
import {
  Politico,
  ParlamentoDeputyActivity,
  type Contrato,
  type Politico as PoliticoT,
} from "@/core/types";
import {
  collectDeclaredLinksByNif,
  type DeclaredLink,
} from "@/analysis/lib/declared-links";
import { canonicalRecord, personKeyOf } from "@/analysis/lib/person-identity";
import {
  indexText,
  projectBuyer,
  projectEntity,
  projectHolder,
  projectIndex,
  projectStats,
  rollupText,
  type DeclaredLinkOut as LinkOut,
  type LinkedHolder,
  type OfficeOut,
  type RecentContract,
  type SearchIndex,
  type SharePair,
  type SupplierCounts,
} from "@/analysis/lib/publication";
import { classifyTier, type Tier } from "@/analysis/lib/tiers";

const ROLLUPS_DIR = "datasets/rollups";
const SUPPLIER_TOP_CAP = 100;
const BUYER_TOP_CAP = 50;
const COMPETITOR_TOP_CAP = 25;
const OBJECT_MAX_CHARS = 140;
const RECENT_FEED_CAP = 25;

const KIND_TO_SOURCE: Record<DeclaredLink["kind"], string> = {
  activity: "declared_activity",
  shareholding: "declared_shareholding",
  support: "declared_support",
  other_activity: "declared_other_activity",
};

function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

function r4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function yearOf(signingDate: string | null): number | null {
  if (!signingDate) return null;
  const y = parseInt(signingDate.slice(0, 4), 10);
  return Number.isFinite(y) ? y : null;
}

// ── politicos ────────────────────────────────────────────────

/** "Território XXI, Lda. (participação social do cônjuge)" and variants. */
const SPOUSE_RE = /c[ôo]njuge|unid[oa]\s+de\s+facto/i;

interface CompanyLinkAgg {
  links: LinkOut[];
  sources: Set<string>;
  roles: Set<string>;
  kinds: Set<string>;
  ongoing: boolean;
  /** Any link declared as the spouse's/partner's rather than the titular's. */
  viaSpouse: boolean;
  displayName: string | null;
  /** Every declared entity-name variant this politico used for the NIF. */
  names: Set<string>;
}

interface PoliticoSummary {
  holderId: number;
  name: string;
  offices: OfficeOut[];
  declarationCount: number;
  mostRecentDeclarationId: number | null;
  latestOfficeRole: string | null;
  companies: Map<string, CompanyLinkAgg>;
}

function linkOut(l: DeclaredLink): LinkOut {
  const out: LinkOut = {
    kind: l.kind,
    declarationId: l.declarationId,
    ongoing: !l.declaredEndDate,
  };
  if (l.declaredRole) out.declaredRole = l.declaredRole;
  if (l.declaredStartDate) out.declaredStartDate = l.declaredStartDate;
  if (l.declaredEndDate) out.declaredEndDate = l.declaredEndDate;
  if (l.declaredSharePercent !== null) out.declaredSharePercent = l.declaredSharePercent;
  if (SPOUSE_RE.test(l.declaredEntityName ?? "") || SPOUSE_RE.test(l.declaredRole ?? "")) {
    out.viaSpouse = true;
  }
  return out;
}

async function loadPoliticos(dir: string): Promise<{
  politicos: Map<number, PoliticoSummary>;
  companyHolders: Map<string, number[]>;
  /** duplicate-titularidade holderId → canonical holderId */
  aliases: Map<number, number>;
}> {
  const politicos = new Map<number, PoliticoSummary>();
  const companyHolders = new Map<string, number[]>();
  const aliases = new Map<number, number>();

  const files = (await readdir(dir))
    .filter((f) => f.endsWith(".json"))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));

  // EpT issues a holderId per titularidade, so one person can hold several
  // records with overlapping declarations. Group by person (same rule as
  // join-base-politicos) and emit one rollup per person, aliasing the rest.
  const byPerson = new Map<string, PoliticoT[]>();
  for (const file of files) {
    const raw = JSON.parse(await readFile(`${dir}/${file}`, "utf8")) as unknown;
    const parsed = Politico.safeParse(raw);
    if (!parsed.success) continue;
    const key = personKeyOf(parsed.data);
    const arr = byPerson.get(key) ?? [];
    arr.push(parsed.data);
    byPerson.set(key, arr);
  }

  for (const records of byPerson.values()) {
    records.sort((a, b) => a.holderId - b.holderId);
    const canonical = canonicalRecord(records);
    for (const r of records) {
      if (r.holderId !== canonical.holderId) aliases.set(r.holderId, canonical.holderId);
    }

    // Office history and declaration count, deduped across the person's records.
    const seenOffice = new Set<string>();
    const seenDeclaration = new Set<number>();
    const declarationYear = new Map<number, number>();
    const offices: OfficeOut[] = [];
    for (const rec of records) {
      for (const d of rec.declarations) {
        seenDeclaration.add(d.declarationId);
        declarationYear.set(d.declarationId, d.year);
        const o: OfficeOut = {
          role: d.role,
          entity: d.entity,
          board: d.board,
          startDate: d.startDate,
          endDate: d.endDate,
          natureTypeLabel: d.natureTypeLabel,
          year: d.year,
        };
        const key = JSON.stringify([o.role, o.entity, o.board, o.startDate, o.endDate, o.natureTypeLabel, o.year]);
        if (seenOffice.has(key)) continue;
        seenOffice.add(key);
        offices.push(o);
      }
    }
    offices.sort((a, b) => {
      if (a.year !== b.year) return b.year - a.year;
      const sd = (b.startDate ?? "").localeCompare(a.startDate ?? "");
      if (sd !== 0) return sd;
      return a.role.localeCompare(b.role);
    });

    const latestDecl =
      canonical.declarations.find(
        (d) => d.declarationId === canonical.mostRecentDeclarationId,
      ) ?? canonical.declarations[0];

    // Declared links, unioned across records. Shared declarations appear in
    // more than one record, so drop rows we have already seen — the key spans
    // the whole declared row, because one declaration can list the same
    // company twice for genuinely different roles or periods.
    const companies = new Map<string, CompanyLinkAgg>();
    const seenLink = new Set<string>();
    for (const rec of records) {
      for (const [nif, links] of collectDeclaredLinksByNif(rec)) {
        if (!/^\d{9}$/.test(nif)) continue; // company NIFs must be 9-digit
        let agg = companies.get(nif);
        if (!agg) {
          agg = {
            links: [],
            sources: new Set(),
            roles: new Set(),
            kinds: new Set(),
            ongoing: false,
            viaSpouse: false,
            displayName: null,
            names: new Set(),
          };
          companies.set(nif, agg);
        }
        for (const l of links) {
          const dedupKey = [
            nif,
            l.kind,
            l.declarationId,
            l.declaredEntityName ?? "",
            l.declaredRole ?? "",
            l.declaredStartDate ?? "",
            l.declaredEndDate ?? "",
            l.declaredSharePercent ?? "",
            l.declaredSocialValueEUR ?? "",
          ].join("::");
          if (seenLink.has(dedupKey)) continue;
          seenLink.add(dedupKey);

          const out = linkOut(l);
          const dy = declarationYear.get(l.declarationId);
          if (dy) out.declarationYear = dy;
          agg.links.push(out);
          agg.sources.add(KIND_TO_SOURCE[l.kind]);
          agg.kinds.add(l.kind);
          if (out.viaSpouse) agg.viaSpouse = true;
          if (l.declaredRole) agg.roles.add(l.declaredRole);
          if (!l.declaredEndDate) agg.ongoing = true;
          if (l.declaredEntityName) {
            agg.names.add(l.declaredEntityName);
            if (agg.displayName === null) agg.displayName = l.declaredEntityName;
          }
        }
      }
    }
    for (const nif of companies.keys()) {
      const holders = companyHolders.get(nif) ?? [];
      holders.push(canonical.holderId);
      companyHolders.set(nif, holders);
    }

    politicos.set(canonical.holderId, {
      holderId: canonical.holderId,
      name: canonical.name,
      offices,
      declarationCount: seenDeclaration.size,
      mostRecentDeclarationId: canonical.mostRecentDeclarationId,
      latestOfficeRole: latestDecl?.role ?? null,
      companies,
    });
  }

  return { politicos, companyHolders, aliases };
}

// ── modificações ─────────────────────────────────────────────

interface ModsInfo {
  count: number;
  /** priceAfterModification of the latest (by modifDate ASC order) price-carrying mod. */
  lastPriceAfterModification: number | null;
}

async function loadModifications(dir: string): Promise<Map<number, ModsInfo>> {
  const raw = new Map<number, Array<{ modifDate: string | null; price: number | null }>>();
  let files: string[] = [];
  try {
    files = (await readdir(dir))
      .filter((f) => /^modificacoes-\d{4}\.ndjson$/.test(f))
      .sort();
  } catch {
    return new Map(); // directory missing → no amendments known
  }
  for (const file of files) {
    const rl = createInterface({
      input: createReadStream(`${dir}/${file}`, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    for await (const line of rl) {
      if (!line.trim()) continue;
      const m = JSON.parse(line) as {
        contractId: number;
        modifDate: string | null;
        priceAfterModification: number | null;
      };
      const arr = raw.get(m.contractId) ?? [];
      arr.push({ modifDate: m.modifDate, price: m.priceAfterModification });
      raw.set(m.contractId, arr);
    }
  }
  const out = new Map<number, ModsInfo>();
  for (const [contractId, arr] of raw) {
    // Same semantics as findings.ts: sort by modifDate ASC, then the last
    // mod with a non-null price defines the amended value.
    arr.sort((a, b) => (a.modifDate ?? "").localeCompare(b.modifDate ?? ""));
    const lastPriceMod = [...arr].reverse().find((m) => m.price !== null);
    out.set(contractId, {
      count: arr.length,
      lastPriceAfterModification: lastPriceMod?.price ?? null,
    });
  }
  return out;
}

// ── anúncios ─────────────────────────────────────────────────

/**
 * Map keyed by "announcementNumber|buyerNif" → basePriceEUR of the earliest
 * (by publicationDate) announcement for that procedure. Same join + earliest
 * semantics as findings.ts loadAnunciosByNumber, but only the base price is
 * retained — the heavy text fields are dropped.
 */
async function loadAnuncioBasePrices(dir: string): Promise<Map<string, number | null>> {
  const earliest = new Map<string, { pubDate: string; base: number | null }>();
  let files: string[] = [];
  try {
    files = (await readdir(dir))
      .filter((f) => /^anuncios-\d{4}\.ndjson$/.test(f))
      .sort();
  } catch {
    return new Map();
  }
  for (const file of files) {
    const rl = createInterface({
      input: createReadStream(`${dir}/${file}`, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    for await (const line of rl) {
      if (!line.trim()) continue;
      const a = JSON.parse(line) as {
        announcementNumber: string;
        buyerNif: string | null;
        publicationDate: string | null;
        basePriceEUR: number | null;
      };
      if (!a.buyerNif) continue;
      const key = `${a.announcementNumber}|${a.buyerNif}`;
      const pd = a.publicationDate ?? "";
      const prev = earliest.get(key);
      if (!prev || pd < prev.pubDate) {
        earliest.set(key, { pubDate: pd, base: a.basePriceEUR });
      }
    }
  }
  const out = new Map<string, number | null>();
  for (const [key, { base }] of earliest) out.set(key, base);
  return out;
}

// ── entidades ────────────────────────────────────────────────

interface EntidadeInfo {
  canonicalName: string;
  totalContracts: number;
  supplierCount: number;
  supplierTotalEUR: number;
  buyerCount: number;
  buyerTotalEUR: number;
  countryName: string | null;
  countryCode: string | null;
}

async function loadEntidades(
  path: string,
  wanted: ReadonlySet<string>,
): Promise<{ byNif: Map<string, EntidadeInfo>; totalLines: number }> {
  const byNif = new Map<string, EntidadeInfo>();
  let totalLines = 0;
  if (!(await Bun.file(path).exists())) return { byNif, totalLines };
  const rl = createInterface({
    input: createReadStream(path, { encoding: "utf8" }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (!line.trim()) continue;
    totalLines++;
    try {
      const e = JSON.parse(line) as {
        nif: string;
        name: string;
        totalContracts: number;
        supplierCount: number;
        supplierTotalEUR: number;
        buyerCount: number;
        buyerTotalEUR: number;
        countryName: string | null;
        countryCode: string | null;
      };
      if (wanted.has(e.nif) && !byNif.has(e.nif)) {
        byNif.set(e.nif, {
          canonicalName: e.name,
          totalContracts: e.totalContracts,
          supplierCount: e.supplierCount,
          supplierTotalEUR: e.supplierTotalEUR,
          buyerCount: e.buyerCount,
          buyerTotalEUR: e.buyerTotalEUR,
          countryName: e.countryName,
          countryCode: e.countryCode,
        });
      }
    } catch {
      // skip malformed
    }
  }
  return { byNif, totalLines };
}

// ── parlamento ───────────────────────────────────────────────

interface DeputyAgg {
  tokens: Set<string>;
  legislatures: Set<string>;
  parties: Set<string>;
  initiativeCount: number;
  interventionCount: number;
  committeeCount: number;
}

interface ParliamentaryOut {
  matched: true;
  ambiguous: boolean;
  parties: string[];
  legislatures: string[];
  initiativeCount: number;
  interventionCount: number;
  committeeCount: number;
}

function tokenizeName(name: string): Set<string> {
  return new Set(
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .replace(/[^a-z\s]/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 1),
  );
}

const LEGISLATURE_ORDER: Record<string, number> = {
  I: 1,  II: 2,  III: 3,  IV: 4,  V: 5,
  VI: 6, VII: 7, VIII: 8, IX: 9,  X: 10,
  XI: 11, XII: 12, XIII: 13, XIV: 14, XV: 15, XVI: 16, XVII: 17,
};

async function loadDeputyAggregates(dir = "datasets/parlamento"): Promise<Map<number, DeputyAgg> | null> {
  let files: string[] = [];
  try {
    files = (await readdir(dir))
      .filter((f) => f.startsWith("atividade-") && f.endsWith(".ndjson"))
      .sort();
  } catch {
    return null;
  }
  if (files.length === 0) return null;

  const byBid = new Map<number, DeputyAgg>();
  for (const f of files) {
    const rl = createInterface({
      input: createReadStream(`${dir}/${f}`, { encoding: "utf8" }),
      crlfDelay: Infinity,
    });
    for await (const line of rl) {
      if (!line.trim()) continue;
      const parsed = ParlamentoDeputyActivity.safeParse(JSON.parse(line));
      if (!parsed.success) continue;
      const a = parsed.data;
      let agg = byBid.get(a.deputyBid);
      if (!agg) {
        agg = {
          tokens: new Set(),
          legislatures: new Set(),
          parties: new Set(),
          initiativeCount: 0,
          interventionCount: 0,
          committeeCount: 0,
        };
        byBid.set(a.deputyBid, agg);
      }
      for (const t of tokenizeName(a.parliamentaryName)) agg.tokens.add(t);
      if (a.fullName) for (const t of tokenizeName(a.fullName)) agg.tokens.add(t);
      agg.legislatures.add(a.legislature);
      for (const p of a.partyHistory) agg.parties.add(p.party);
      agg.initiativeCount += a.initiativeCount;
      agg.interventionCount += a.interventionCount;
      agg.committeeCount += a.committeeCount;
    }
  }
  return byBid;
}

function matchParliamentary(
  politicoName: string,
  byBid: Map<number, DeputyAgg>,
): ParliamentaryOut | null {
  const pTokens = tokenizeName(politicoName);
  if (pTokens.size < 2) return null;
  const matched: DeputyAgg[] = [];
  for (const agg of byBid.values()) {
    let allPresent = true;
    for (const t of pTokens) {
      if (!agg.tokens.has(t)) {
        allPresent = false;
        break;
      }
    }
    if (allPresent) matched.push(agg);
  }
  if (matched.length === 0) return null;

  const parties = new Set<string>();
  const legislatures = new Set<string>();
  let initiativeCount = 0;
  let interventionCount = 0;
  let committeeCount = 0;
  for (const m of matched) {
    for (const p of m.parties) parties.add(p);
    for (const l of m.legislatures) legislatures.add(l);
    initiativeCount += m.initiativeCount;
    interventionCount += m.interventionCount;
    committeeCount += m.committeeCount;
  }
  return {
    matched: true,
    ambiguous: matched.length > 1,
    parties: Array.from(parties).sort(),
    legislatures: Array.from(legislatures).sort(
      (a, b) => (LEGISLATURE_ORDER[a] ?? 0) - (LEGISLATURE_ORDER[b] ?? 0),
    ),
    initiativeCount,
    interventionCount,
    committeeCount,
  };
}

// ── company accumulators ─────────────────────────────────────

interface RowOut {
  id: number;
  date?: string;
  procedureType?: string;
  valueEUR?: number;
  valueAmendedEUR?: number;
  discountPct?: number;
  otherPartyNif?: string;
  otherPartyName?: string;
  object?: string;
}

/** Bounded top-N buffer: insert freely; at 2N, sort desc and trim to N.
 *  Dropped rows can never re-enter the true top-N, so the final result is exact. */
class TopRows {
  rows: RowOut[] = [];
  constructor(private cap: number) {}
  push(row: RowOut) {
    this.rows.push(row);
    if (this.rows.length >= this.cap * 2) {
      this.rows.sort(rowCmp);
      this.rows.length = this.cap;
    }
  }
  finish(): RowOut[] {
    this.rows.sort(rowCmp);
    if (this.rows.length > this.cap) this.rows.length = this.cap;
    return this.rows;
  }
}

function rowCmp(a: RowOut, b: RowOut): number {
  const av = a.valueEUR ?? 0;
  const bv = b.valueEUR ?? 0;
  if (av !== bv) return bv - av;
  return a.id - b.id;
}

interface YearAcc {
  supplierCount: number;
  supplierValue: number;
  buyerCount: number;
  buyerValue: number;
  competitorCount: number;
}

interface PartyAcc {
  nif: string | null;
  name: string;
  count: number;
  value: number;
}

interface CompanyAcc {
  nif: string;
  perYear: Map<number, YearAcc>;
  byProc: Map<string, { count: number; value: number }>;
  topBuyers: Map<string, PartyAcc>;
  topSuppliers: Map<string, PartyAcc>;
  supplierRows: TopRows;
  buyerRows: TopRows;
  competitorRows: TopRows;
  amendedContractCount: number;
  amendmentDelta: number;
  withAnuncioCount: number;
  discountSum: number;
  discountN: number;
  /** Counts per DISCOUNT_BUCKETS band, for the per-company histogram. */
  discountBuckets: number[];
  // Supplier-side exposure, deduped by contractId (rank-leads semantics).
  expIds: Set<number>;
  expValue: number;
  firstYear: number;
  lastYear: number;
}

function newCompanyAcc(nif: string): CompanyAcc {
  return {
    nif,
    perYear: new Map(),
    byProc: new Map(),
    topBuyers: new Map(),
    topSuppliers: new Map(),
    supplierRows: new TopRows(SUPPLIER_TOP_CAP),
    buyerRows: new TopRows(BUYER_TOP_CAP),
    competitorRows: new TopRows(COMPETITOR_TOP_CAP),
    amendedContractCount: 0,
    amendmentDelta: 0,
    withAnuncioCount: 0,
    discountSum: 0,
    discountN: 0,
    discountBuckets: new Array(DISCOUNT_BUCKETS.length + 1).fill(0),
    expIds: new Set(),
    expValue: 0,
    firstYear: 3000,
    lastYear: 0,
  };
}

/**
 * Upper bounds of the discount-histogram bands: below base price by
 * <0% (above base), 0–2, 2–5, 5–10, 10–20, 20–40, and ≥40% (last, implicit).
 */
const DISCOUNT_BUCKETS = [0, 0.02, 0.05, 0.1, 0.2, 0.4];

function discountBucketIndex(pct: number): number {
  for (let i = 0; i < DISCOUNT_BUCKETS.length; i++) {
    if (pct < DISCOUNT_BUCKETS[i]!) return i;
  }
  return DISCOUNT_BUCKETS.length;
}

function yearAcc(acc: CompanyAcc, year: number): YearAcc {
  let y = acc.perYear.get(year);
  if (!y) {
    y = { supplierCount: 0, supplierValue: 0, buyerCount: 0, buyerValue: 0, competitorCount: 0 };
    acc.perYear.set(year, y);
  }
  return y;
}

interface RecentFeedItem {
  contractId: number;
  date: string;
  valueEUR: number | null;
  procedureType: string | null;
  companyNif: string;
  buyerName: string | null;
}

// ── output helpers ───────────────────────────────────────────

const writeStats = { created: 0, updated: 0, unchanged: 0, bytes: 0 };

async function writeIfChanged(path: string, content: string): Promise<void> {
  let existing: string | null = null;
  try {
    existing = await Bun.file(path).text();
  } catch {
    // new file
  }
  if (existing === content) {
    writeStats.unchanged++;
    return;
  }
  await Bun.write(path, content);
  writeStats.bytes += Buffer.byteLength(content, "utf8");
  if (existing === null) writeStats.created++;
  else writeStats.updated++;
}

/** Contracts of a declared entity as supplier: counts and years only. */
function exposureOut(acc: CompanyAcc | undefined): SupplierCounts | null {
  if (!acc || acc.expIds.size === 0) return null;
  return {
    contractCount: acc.expIds.size,
    firstYear: acc.firstYear === 3000 ? null : acc.firstYear,
    lastYear: acc.lastYear === 0 ? null : acc.lastYear,
    byYear: Array.from(acc.perYear.entries())
      .filter(([, y]) => y.supplierCount > 0)
      .sort((a, b) => a[0] - b[0])
      .map(([year, y]) => [year, y.supplierCount]),
  };
}

function formatEUR(n: number): string {
  return new Intl.NumberFormat("pt-PT", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
  }).format(n);
}

// ── main ─────────────────────────────────────────────────────

async function main() {
  const startedAt = Date.now();
  const generatedAt = new Date().toISOString();

  console.log("→ indexing politicos (template-aware)…");
  const { politicos, companyHolders, aliases } = await loadPoliticos(
    "datasets/politicos/entries",
  );
  for (const holders of companyHolders.values()) holders.sort((a, b) => a - b);
  const politicosWithLinks = Array.from(politicos.values()).filter(
    (p) => p.companies.size > 0,
  ).length;
  console.log(
    `  ${politicos.size} politicos loaded (${politicosWithLinks} with declared company links` +
      (aliases.size ? `; ${aliases.size} duplicate-titularidade records merged` : "") +
      `)`,
  );
  console.log(`  ${companyHolders.size} distinct company NIFs tracked`);

  console.log("→ loading modificações…");
  const modsByContract = await loadModifications("datasets/contratos-modificacoes");
  console.log(`  ${modsByContract.size} contracts with amendments`);

  console.log("→ loading anúncios…");
  const anuncioBase = await loadAnuncioBasePrices("datasets/anuncios");
  console.log(`  ${anuncioBase.size} announcement keys`);

  console.log("→ streaming entidades…");
  const wantedEntidades = new Set(companyHolders.keys());
  const { byNif: entidades, totalLines: entidadesTotal } = await loadEntidades(
    "datasets/base-entidades/entidades.ndjson",
    wantedEntidades,
  );
  console.log(`  ${entidadesTotal} scanned, ${entidades.size}/${wantedEntidades.size} tracked NIFs matched`);

  console.log("→ loading parlamento…");
  const deputyAggs = await loadDeputyAggregates();
  console.log(deputyAggs ? `  ${deputyAggs.size} deputies indexed` : "  (no parlamento data)");

  // ── the streaming pass ─────────────────────────────────────
  console.log("→ streaming contratos (all years)…");
  const companies = new Map<string, CompanyAcc>();
  for (const nif of companyHolders.keys()) companies.set(nif, newCompanyAcc(nif));

  const contratosDir = "datasets/contratos";
  const yearFiles = (await readdir(contratosDir))
    .filter((f) => /^contratos-\d{4}\.ndjson$/.test(f))
    .sort();
  const fileYears = yearFiles
    .map((f) => parseInt(f.match(/contratos-(\d{4})/)?.[1] ?? "0", 10))
    .filter((y) => y > 0);
  const minYear = Math.min(...fileYears);
  const maxYear = Math.max(...fileYears);
  console.log(`  found ${yearFiles.length} year files (${minYear}–${maxYear})`);

  let contractsScanned = 0;
  let lastContractDate = "";
  const recentFeed: RecentFeedItem[] = [];

  // Corpus-level viz series over tracked supplier contracts: discount
  // baseline for the per-company histograms, and the monthly rhythm.
  const corpusDiscountBuckets = new Array(DISCOUNT_BUCKETS.length + 1).fill(0);
  const monthlyTracked = new Map<string, { count: number; value: number }>();

  // Buyer-side view over the same tracked contracts: which public bodies
  // award to politically-linked companies. Gets its own rollup pages.
  interface BuyerAcc {
    name: string | null;
    count: number;
    value: number;
    perCompany: Map<string, { count: number; value: number }>;
    perYear: Map<number, { count: number; value: number }>;
  }
  const buyerAcc = new Map<string, BuyerAcc>();

  for (const file of yearFiles) {
    console.log(`  → ${file}`);
    const stream = createReadStream(`${contratosDir}/${file}`, { encoding: "utf8" });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });

    for await (const line of rl) {
      if (!line.trim()) continue;
      contractsScanned++;
      if (contractsScanned % 250_000 === 0) {
        console.log(`    … ${contractsScanned} contracts scanned`);
      }
      const c = JSON.parse(line) as Contrato;

      if (c.signingDate && c.signingDate > lastContractDate) lastContractDate = c.signingDate;

      const buyerNif = c.buyer?.nif ?? null;
      const supplierNifs = new Set<string>();
      for (const s of c.suppliers) supplierNifs.add(s.nif);
      const competitorNifs = new Set<string>();
      for (const s of c.competitors) {
        if (!supplierNifs.has(s.nif)) competitorNifs.add(s.nif); // supplier side wins
      }

      let anyTracked = buyerNif !== null && companies.has(buyerNif);
      if (!anyTracked) {
        for (const nif of supplierNifs) {
          if (companies.has(nif)) {
            anyTracked = true;
            break;
          }
        }
      }
      if (!anyTracked) {
        for (const nif of competitorNifs) {
          if (companies.has(nif)) {
            anyTracked = true;
            break;
          }
        }
      }
      if (!anyTracked) continue;

      // Enrichment (once per matched contract) — mirrors findings.ts.
      const cv = c.contractValue;
      const mods = modsByContract.get(c.contractId);
      const amendedValue = mods?.lastPriceAfterModification ?? null;
      let anuncioMatched = false;
      let discountPct: number | null = null;
      if (c.announcementNumber && buyerNif) {
        const base = anuncioBase.get(`${c.announcementNumber}|${buyerNif}`);
        if (base !== undefined && base !== null && base > 0) {
          anuncioMatched = true;
          if (cv !== null) discountPct = 1 - cv / base;
        }
      }

      const makeRow = (otherNif: string | null, otherName: string | null): RowOut => {
        const row: RowOut = { id: c.contractId };
        const d = c.signingDate?.slice(0, 10);
        if (d) row.date = d;
        if (c.procedureType) row.procedureType = c.procedureType;
        if (cv !== null) row.valueEUR = r2(cv);
        if (amendedValue !== null) row.valueAmendedEUR = r2(amendedValue);
        if (discountPct !== null) row.discountPct = r4(discountPct);
        if (otherNif) row.otherPartyNif = otherNif;
        if (otherName) row.otherPartyName = otherName;
        if (c.object) row.object = c.object.slice(0, OBJECT_MAX_CHARS);
        return row;
      };

      // Supplier side.
      for (const nif of supplierNifs) {
        const acc = companies.get(nif);
        if (acc) {
          const y = yearAcc(acc, c.year);
          y.supplierCount++;
          y.supplierValue += cv ?? 0;

          const procKey = c.procedureType ?? "—";
          const proc = acc.byProc.get(procKey) ?? { count: 0, value: 0 };
          proc.count++;
          proc.value += cv ?? 0;
          acc.byProc.set(procKey, proc);

          const buyerKey = buyerNif ?? c.buyer?.name ?? "—";
          const buyer = acc.topBuyers.get(buyerKey) ?? {
            nif: buyerNif,
            name: c.buyer?.name ?? "—",
            count: 0,
            value: 0,
          };
          buyer.count++;
          buyer.value += cv ?? 0;
          acc.topBuyers.set(buyerKey, buyer);

          acc.supplierRows.push(makeRow(buyerNif, c.buyer?.name ?? null));

          if (mods && mods.count > 0) {
            acc.amendedContractCount++;
            acc.amendmentDelta += (amendedValue ?? cv ?? 0) - (cv ?? 0);
          }
          if (anuncioMatched) {
            acc.withAnuncioCount++;
            if (discountPct !== null) {
              acc.discountSum += discountPct;
              acc.discountN++;
              const bucket = discountBucketIndex(discountPct);
              acc.discountBuckets[bucket]!++;
              corpusDiscountBuckets[bucket]!++;
            }
          }

          if (c.signingDate) {
            const month = c.signingDate.slice(0, 7);
            const m = monthlyTracked.get(month) ?? { count: 0, value: 0 };
            m.count++;
            m.value += cv ?? 0;
            monthlyTracked.set(month, m);
          }

          if (buyerNif) {
            let b = buyerAcc.get(buyerNif);
            if (!b) {
              b = { name: null, count: 0, value: 0, perCompany: new Map(), perYear: new Map() };
              buyerAcc.set(buyerNif, b);
            }
            if (!b.name && c.buyer?.name) b.name = c.buyer.name;
            b.count++;
            b.value += cv ?? 0;
            const pc = b.perCompany.get(nif) ?? { count: 0, value: 0 };
            pc.count++;
            pc.value += cv ?? 0;
            b.perCompany.set(nif, pc);
            const yr = yearOf(c.signingDate);
            if (yr !== null) {
              const py = b.perYear.get(yr) ?? { count: 0, value: 0 };
              py.count++;
              py.value += cv ?? 0;
              b.perYear.set(yr, py);
            }
          }

          // Exposure — deduped by contractId (rank-leads semantics).
          if (!acc.expIds.has(c.contractId)) {
            acc.expIds.add(c.contractId);
            acc.expValue += cv ?? 0;
            const yr = yearOf(c.signingDate);
            if (yr !== null) {
              if (yr < acc.firstYear) acc.firstYear = yr;
              if (yr > acc.lastYear) acc.lastYear = yr;
            }
          }

          if (c.signingDate) {
            recentFeed.push({
              contractId: c.contractId,
              date: c.signingDate,
              valueEUR: cv,
              procedureType: c.procedureType,
              companyNif: nif,
              buyerName: c.buyer?.name ?? null,
            });
            if (recentFeed.length >= RECENT_FEED_CAP * 4) {
              recentFeed.sort(recentFeedCmp);
              recentFeed.length = RECENT_FEED_CAP;
            }

          }
        }
      }

      // Buyer side.
      if (buyerNif) {
        const acc = companies.get(buyerNif);
        if (acc) {
          const y = yearAcc(acc, c.year);
          y.buyerCount++;
          y.buyerValue += cv ?? 0;
          for (const s of c.suppliers) {
            const sup = acc.topSuppliers.get(s.nif) ?? {
              nif: s.nif,
              name: s.name,
              count: 0,
              value: 0,
            };
            sup.count++;
            sup.value += cv ?? 0;
            acc.topSuppliers.set(s.nif, sup);
          }
          const first = c.suppliers[0];
          acc.buyerRows.push(makeRow(first?.nif ?? null, first?.name ?? null));
        }
      }

      // Competitor side (non-winning bids).
      for (const nif of competitorNifs) {
        const acc = companies.get(nif);
        if (!acc) continue;
        yearAcc(acc, c.year).competitorCount++;
        acc.competitorRows.push(makeRow(buyerNif, c.buyer?.name ?? null));
      }
    }
  }
  console.log(`  ${contractsScanned} contracts scanned`);

  // ── derived: tiers, pairs, feeds ───────────────────────────
  console.log("→ computing pairs + feeds…");

  const companyName = (nif: string): string => {
    const canonical = entidades.get(nif)?.canonicalName;
    if (canonical) return canonical;
    for (const holderId of companyHolders.get(nif) ?? []) {
      const dn = politicos.get(holderId)?.companies.get(nif)?.displayName;
      if (dn) return dn;
    }
    return `NIF ${nif}`;
  };

  const sharePairs: SharePair[] = [];
  for (const [nif, holders] of companyHolders) {
    if (companies.get(nif)!.expIds.size === 0) continue;
    for (const holderId of holders) {
      const p = politicos.get(holderId);
      const agg = p?.companies.get(nif);
      if (!p || !agg || classifyTier(agg.sources, agg.roles) !== "A") continue;
      sharePairs.push({ holderId, politicoName: p.name, companyNif: nif, companyName: companyName(nif) });
    }
  }

  const companiesWithContracts = Array.from(companies.values()).filter(
    (a) => a.expIds.size > 0,
  );
  const topCompanies = [...companiesWithContracts]
    .sort((a, b) => {
      if (a.expValue !== b.expValue) return b.expValue - a.expValue;
      return a.nif.localeCompare(b.nif);
    })
    .slice(0, 10)
    .map((a) => ({
      nif: a.nif,
      name: companyName(a.nif),
      contractCount: a.expIds.size,
      totalValueEUR: r2(a.expValue),
      politicianCount: (companyHolders.get(a.nif) ?? []).length,
    }));

  recentFeed.sort(recentFeedCmp);
  recentFeed.length = Math.min(recentFeed.length, RECENT_FEED_CAP);
  const recentTrackedContracts = recentFeed.map((f): RecentContract => ({
    contractId: f.contractId,
    date: f.date.slice(0, 10),
    ...(f.valueEUR !== null && { valueEUR: r2(f.valueEUR) }),
    ...(f.procedureType && { procedureType: f.procedureType }),
    companyNif: f.companyNif,
    companyName: companyName(f.companyNif),
    holderCount: companyHolders.get(f.companyNif)?.length ?? 0,
    ...(f.buyerName && { buyerName: f.buyerName }),
  }));

  // ── emit: politicos/<holderId>.json ────────────────────────
  console.log("→ writing rollups…");
  await mkdir(`${ROLLUPS_DIR}/politicos`, { recursive: true });
  await mkdir(`${ROLLUPS_DIR}/empresas`, { recursive: true });

  const politicoTuples: SearchIndex["p"] = [];
  const suppliers = new Map<number, number>();
  const TIER_RANK: Record<Tier, number> = { A: 0, B: 1, C: 2 };

  for (const p of politicos.values()) {
    const parliamentary = deputyAggs ? matchParliamentary(p.name, deputyAggs) : null;

    const doc = projectHolder({
      schemaVersion: 2,
      holderId: p.holderId,
      name: p.name,
      eptUrl: `https://entidadetransparencia.pt/titularidades/holder-${p.holderId}/declaracoes`,
      offices: p.offices,
      declarationCount: p.declarationCount,
      mostRecentDeclarationId: p.mostRecentDeclarationId,
      parliamentary,
      companies: Array.from(p.companies.entries()).map(([nif, agg]) => {
        const canonicalName = entidades.get(nif)?.canonicalName;
        return {
          nif,
          displayName: agg.displayName ?? canonicalName ?? `NIF ${nif}`,
          ...(canonicalName && { canonicalName }),
          links: agg.links,
          tier: classifyTier(agg.sources, agg.roles),
          ...(agg.viaSpouse && { viaSpouse: true as const }),
          exposure: exposureOut(companies.get(nif)),
        };
      }),
    });
    await writeIfChanged(`${ROLLUPS_DIR}/politicos/${p.holderId}.json`, rollupText(doc));

    // Class of the links to entities that do have contracts; null without any.
    const classes = doc.companies.filter((c) => c.exposure).map((c) => c.tier);
    classes.sort((a, b) => TIER_RANK[a] - TIER_RANK[b]);
    suppliers.set(p.holderId, doc.totals.companiesWithContracts);
    politicoTuples.push([
      p.holderId,
      p.name,
      p.latestOfficeRole,
      null,
      doc.totals.linkedCompanies,
      classes[0] ?? null,
      doc.totals.companiesWithContracts,
    ]);
  }
  console.log(`  politicos: ${politicos.size} files`);

  // ── emit: empresas/<nif>.json ──────────────────────────────
  const empresaTuples: Array<[string, string, number, number, string | null]> = [];
  const companyBestTier = new Map<string, Tier | null>();

  const partyTop = (m: Map<string, PartyAcc>, n: number) =>
    Array.from(m.values())
      .sort((a, b) => {
        if (a.value !== b.value) return b.value - a.value;
        return (a.nif ?? a.name).localeCompare(b.nif ?? b.name);
      })
      .slice(0, n)
      .map((e) => ({ nif: e.nif, name: e.name, count: e.count, valueEUR: r2(e.value) }));

  for (const [nif, holders] of companyHolders) {
    const acc = companies.get(nif)!;
    const ent = entidades.get(nif) ?? null;

    const declaredNames = new Set<string>();
    const politiciansOut: LinkedHolder[] = holders
      .map((holderId) => {
        const p = politicos.get(holderId)!;
        const agg = p.companies.get(nif)!;
        for (const n of agg.names) declaredNames.add(n);
        return {
          holderId,
          name: p.name,
          tier: classifyTier(agg.sources, agg.roles),
          kinds: Array.from(agg.kinds).sort(),
          roles: Array.from(agg.roles).sort(),
          ongoing: agg.ongoing,
          ...(agg.viaSpouse && { viaSpouse: true as const }),
        };
      })
      .sort((a, b) => a.holderId - b.holderId);

    let bestTier: Tier | null = null;
    for (const pol of politiciansOut) {
      if (bestTier === null || TIER_RANK[pol.tier] < TIER_RANK[bestTier]) {
        bestTier = pol.tier;
      }
    }
    companyBestTier.set(nif, bestTier);

    const supplierTop = acc.supplierRows.finish();
    const buyerTop = acc.buyerRows.finish();
    const competitorTop = acc.competitorRows.finish();

    let supplierCount = 0;
    let supplierValue = 0;
    let buyerCount = 0;
    let buyerValue = 0;
    for (const y of acc.perYear.values()) {
      supplierCount += y.supplierCount;
      supplierValue += y.supplierValue;
      buyerCount += y.buyerCount;
      buyerValue += y.buyerValue;
    }
    const supplierShownValue = supplierTop.reduce((a, r) => a + (r.valueEUR ?? 0), 0);
    const buyerShownValue = buyerTop.reduce((a, r) => a + (r.valueEUR ?? 0), 0);

    const perYear = Array.from(acc.perYear.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([year, y]) => ({
        year,
        supplier: { count: y.supplierCount, valueEUR: r2(y.supplierValue) },
        buyer: { count: y.buyerCount, valueEUR: r2(y.buyerValue) },
        competitorCount: y.competitorCount,
      }));

    const byProcedureType: Record<string, { count: number; valueEUR: number }> = {};
    for (const [proc, e] of Array.from(acc.byProc.entries()).sort((a, b) => {
      if (a[1].value !== b[1].value) return b[1].value - a[1].value;
      return a[0].localeCompare(b[0]);
    })) {
      byProcedureType[proc] = { count: e.count, valueEUR: r2(e.value) };
    }

    const doc = projectEntity({
      schemaVersion: 2,
      nif,
      canonicalName: ent?.canonicalName ?? null,
      declaredNames: Array.from(declaredNames).sort(),
      ...(ent && (ent.countryName || ent.countryCode) && { country: { name: ent.countryName, code: ent.countryCode } }),
      lifetime: ent && {
        totalContracts: ent.totalContracts,
        supplierCount: ent.supplierCount,
        supplierTotalEUR: r2(ent.supplierTotalEUR),
        buyerCount: ent.buyerCount,
        buyerTotalEUR: r2(ent.buyerTotalEUR),
      },
      politicians: politiciansOut,
      activity: {
        perYear,
        byProcedureType,
        supplierTop,
        buyerTop,
        competitorTop,
        supplierNotShown: {
          count: supplierCount - supplierTop.length,
          valueEUR: r2(supplierValue - supplierShownValue),
        },
        buyerNotShown: {
          count: buyerCount - buyerTop.length,
          valueEUR: r2(buyerValue - buyerShownValue),
        },
        amendments: {
          amendedContractCount: acc.amendedContractCount,
          amendmentDeltaEUR: r2(acc.amendmentDelta),
        },
        discounts: {
          withAnuncioCount: acc.withAnuncioCount,
          meanDiscountPct: acc.discountN > 0 ? r4(acc.discountSum / acc.discountN) : null,
          ...(acc.discountN > 0 ? { histogram: acc.discountBuckets } : {}),
        },
        distinctBuyers: acc.topBuyers.size,
        distinctSuppliers: acc.topSuppliers.size,
        topBuyers: partyTop(acc.topBuyers, 10),
        topSuppliers: partyTop(acc.topSuppliers, 10),
      },
    });

    await writeIfChanged(`${ROLLUPS_DIR}/empresas/${nif}.json`, rollupText(doc));

    empresaTuples.push([
      nif,
      ent?.canonicalName ?? companyName(nif),
      r2(supplierValue),
      holders.length,
      bestTier,
    ]);
  }
  console.log(`  empresas: ${companyHolders.size} files`);

  // ── emit: adjudicantes/<nif>.json ──────────────────────────
  // One page per public body with a meaningful award history to tracked
  // companies — makes the "who awarded to whom" direction explorable
  // (e.g. a metropolitan area → its politically-linked suppliers).
  const MIN_TRACKED_AWARDS = 3;
  await mkdir(`${ROLLUPS_DIR}/adjudicantes`, { recursive: true });
  const buyerPages = Array.from(buyerAcc.entries()).filter(
    ([, b]) => b.count >= MIN_TRACKED_AWARDS,
  );
  const { byNif: buyerEntidades } = await loadEntidades(
    "datasets/base-entidades/entidades.ndjson",
    new Set(buyerPages.map(([nif]) => nif)),
  );
  const buyerTuples: Array<[string, string, number, number]> = [];
  for (const [bnif, b] of buyerPages) {
    const ent = buyerEntidades.get(bnif) ?? null;
    const name = ent?.canonicalName ?? b.name ?? `NIF ${bnif}`;
    const companiesOut = Array.from(b.perCompany.entries())
      .map(([cnif, pc]) => {
        const holders = companyHolders.get(cnif) ?? [];
        return {
          nif: cnif,
          name: entidades.get(cnif)?.canonicalName ?? companyName(cnif),
          tier: companyBestTier.get(cnif) ?? null,
          politicians: holders.map((h) => ({
            holderId: h,
            name: politicos.get(h)?.name ?? String(h),
          })),
          contractCount: pc.count,
          totalValueEUR: r2(pc.value),
        };
      })
      .sort((a, c) => c.totalValueEUR - a.totalValueEUR || a.nif.localeCompare(c.nif));

    const doc = projectBuyer({
      schemaVersion: 2,
      nif: bnif,
      name,
      lifetime: ent
        ? { buyerCount: ent.buyerCount, buyerTotalEUR: ent.buyerTotalEUR }
        : null,
      tracked: {
        contractCount: b.count,
        totalValueEUR: r2(b.value),
        perYear: Array.from(b.perYear.entries())
          .sort((x, y) => x[0] - y[0])
          .map(([year, v]) => [year, v.count, r2(v.value)]),
        companies: companiesOut,
      },
    });
    await writeIfChanged(`${ROLLUPS_DIR}/adjudicantes/${bnif}.json`, rollupText(doc));
    buyerTuples.push([bnif, name, r2(b.value), b.perCompany.size]);
  }
  buyerTuples.sort((a, b) => {
    if (a[2] !== b[2]) return b[2] - a[2];
    return a[0].localeCompare(b[0]);
  });
  console.log(
    `  adjudicantes: ${buyerPages.length} files (of ${buyerAcc.size} buyers; min ${MIN_TRACKED_AWARDS} tracked awards)`,
  );

  // ── emit: search-index.json + stats.json ───────────────────
  empresaTuples.sort((a, b) => {
    if (a[2] !== b[2]) return b[2] - a[2];
    return a[0].localeCompare(b[0]);
  });

  // Alias tuples let the site keep old /politicos/<dupId> URLs alive as
  // redirects to the canonical person page.
  const aliasTuples = Array.from(aliases.entries()).sort((a, b) => a[0] - b[0]);

  const searchIndex = projectIndex({
    generatedAt,
    p: politicoTuples,
    e: empresaTuples,
    a: aliasTuples,
    /** Adjudicantes with pages: [nif, name, tracked EUR, tracked companies]. */
    b: buyerTuples,
  }, (holderId) => suppliers.get(holderId)!);
  await writeIfChanged(`${ROLLUPS_DIR}/search-index.json`, indexText(searchIndex));

  // Prune rollups whose entity no longer exists (merged duplicates, NIFs
  // that dropped out of the declared set). Both dirs are fully derived.
  let pruned = 0;
  for (const f of await readdir(`${ROLLUPS_DIR}/politicos`)) {
    if (!f.endsWith(".json")) continue;
    const id = parseInt(f, 10);
    if (!politicos.has(id)) {
      await unlink(`${ROLLUPS_DIR}/politicos/${f}`);
      pruned++;
    }
  }
  for (const f of await readdir(`${ROLLUPS_DIR}/empresas`)) {
    if (!f.endsWith(".json")) continue;
    const nif = f.slice(0, -5);
    if (!companyHolders.has(nif)) {
      await unlink(`${ROLLUPS_DIR}/empresas/${f}`);
      pruned++;
    }
  }
  const buyerPageNifs = new Set(buyerTuples.map((t) => t[0]));
  for (const f of await readdir(`${ROLLUPS_DIR}/adjudicantes`)) {
    if (!f.endsWith(".json")) continue;
    if (!buyerPageNifs.has(f.slice(0, -5))) {
      await unlink(`${ROLLUPS_DIR}/adjudicantes/${f}`);
      pruned++;
    }
  }
  if (pruned) console.log(`  pruned ${pruned} stale rollup files`);

  let totalTrackedSupplierEUR = 0;
  for (const a of companiesWithContracts) totalTrackedSupplierEUR += a.expValue;

  const stats = projectStats({
    v: 2,
    generatedAt,
    corpus: {
      contracts: contractsScanned,
      contractYears: [minYear, maxYear],
      entidades: entidadesTotal,
      politicos: politicos.size,
      politicosWithLinks,
      companiesTracked: companyHolders.size,
      companiesWithContracts: companiesWithContracts.length,
      totalTrackedSupplierEUR: r2(totalTrackedSupplierEUR),
      lastContractDate: lastContractDate.slice(0, 10),
    },
    feeds: {
      recentTrackedContracts,
      topCompaniesByValue: topCompanies,
    },
    viz: {
      /** Declared shareholdings in entities with contracts, for the groups of the home page. */
      tierAPairs: sharePairs,
      /** Tracked supplier contracts per month: [ "YYYY-MM", count, valueEUR ]. */
      monthlyTracked: Array.from(monthlyTracked.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([month, m]) => [month, m.count, r2(m.value)]),
      /** Corpus discount baseline over the same bands as empresa histograms. */
      discountBucketBounds: DISCOUNT_BUCKETS,
      discountBaseline: corpusDiscountBuckets,
    },
  });
  await writeIfChanged(`${ROLLUPS_DIR}/stats.json`, rollupText(stats));

  // ── summary ────────────────────────────────────────────────
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log("");
  console.log("=== summary ===");
  console.log(`contracts scanned:      ${contractsScanned}`);
  console.log(`politicos:              ${politicos.size} (${politicosWithLinks} with links)`);
  console.log(`companies tracked:      ${companyHolders.size} (${companiesWithContracts.length} with supplier contracts)`);
  console.log(`tracked supplier value: ${formatEUR(totalTrackedSupplierEUR)}`);
  console.log(`files created:          ${writeStats.created}`);
  console.log(`files updated:          ${writeStats.updated}`);
  console.log(`files unchanged:        ${writeStats.unchanged}`);
  console.log(`bytes written:          ${writeStats.bytes}`);
  console.log(`elapsed:                ${elapsed}s`);
}

function recentFeedCmp(a: RecentFeedItem, b: RecentFeedItem): number {
  const d = b.date.localeCompare(a.date);
  if (d !== 0) return d;
  const av = a.valueEUR ?? 0;
  const bv = b.valueEUR ?? 0;
  if (av !== bv) return bv - av;
  if (a.contractId !== b.contractId) return a.contractId - b.contractId;
  return a.companyNif.localeCompare(b.companyNif);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
