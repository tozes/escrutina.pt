/**
 * What the published rollups may say. The generator passes every document
 * through here before writing it, and project-rollups.ts applies the same
 * functions to the files already committed. Applying them again changes nothing.
 *
 * A person's record is rebuilt field by field: names, offices, dates, links and
 * contract counts. Money stays with organisations, in rows without holders.
 */
import { hasCurrencyMarker } from "./person-guard.ts";
import type { Tier } from "./tiers.ts";

const collator = new Intl.Collator("pt", { numeric: true });
const byText = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

/** Numbers starting with 1 to 4 belong to natural persons. */
export const isPersonalNif = (nif: string): boolean => /^[1-4]/.test(nif);

const FIGURE = String.raw`\d(?:[\d.,\s]*\d)?`;
const AMOUNT = new RegExp(String.raw`(?:€|\beuros?\b)\s*:?\s*${FIGURE}|${FIGURE}\s*(?:€|\beuros?\b)`, "giu");

/**
 * Declared text without its amounts: each one becomes «[…]», so the omission
 * shows. Null when nothing but figures was declared.
 */
export function withoutAmounts(text: string): string | null {
  const kept = text.replace(AMOUNT, "[…]").trim();
  return /\p{L}/u.test(kept) && !hasCurrencyMarker(kept) ? kept : null;
}

/* ──────────── Holders ──────────── */

export interface DeclaredLinkOut {
  kind: string;
  declarationId: number;
  /** No end date was declared; it does not say that the link still exists. */
  ongoing: boolean;
  declaredRole?: string;
  declaredStartDate?: string;
  declaredEndDate?: string;
  declaredSharePercent?: number;
  declarationYear?: number;
  viaSpouse?: true;
}

export interface OfficeOut {
  role: string;
  entity: string;
  board: string | null;
  startDate: string | null;
  endDate: string | null;
  natureTypeLabel: string;
  year: number;
}

/** Contracts of a declared entity as supplier. They are the entity's, not the holder's. */
export interface SupplierCounts {
  contractCount: number;
  firstYear: number | null;
  lastYear: number | null;
  byYear: [year: number, count: number][];
}

export interface HolderCompany {
  nif: string;
  displayName: string;
  canonicalName?: string;
  links: DeclaredLinkOut[];
  tier: Tier;
  viaSpouse?: true;
  exposure: SupplierCounts | null;
}

export interface HolderRollup {
  schemaVersion: number;
  holderId: number;
  name: string;
  eptUrl: string;
  offices: OfficeOut[];
  declarationCount: number;
  mostRecentDeclarationId: number | null;
  parliamentary: {
    matched: true;
    ambiguous: boolean;
    parties: string[];
    legislatures: string[];
    initiativeCount: number;
    interventionCount: number;
    committeeCount: number;
  } | null;
  companies: HolderCompany[];
  totals: { linkedCompanies: number; companiesWithContracts: number };
}

/** Also reads the earlier shape, whose years carried a third, monetary, cell. */
type YearsIn = { byYear: readonly (readonly number[])[] };
type HolderIn = Omit<HolderRollup, "companies" | "totals"> & {
  companies: readonly (Omit<HolderCompany, "exposure"> & { exposure: (Omit<SupplierCounts, "byYear"> & YearsIn) | null })[];
};

function link(l: DeclaredLinkOut): DeclaredLinkOut {
  const role = l.declaredRole && withoutAmounts(l.declaredRole);
  return {
    kind: l.kind,
    declarationId: l.declarationId,
    ongoing: l.ongoing,
    ...(role && { declaredRole: role }),
    ...(l.declaredStartDate && { declaredStartDate: l.declaredStartDate }),
    ...(l.declaredEndDate && { declaredEndDate: l.declaredEndDate }),
    ...(l.declaredSharePercent != null && { declaredSharePercent: l.declaredSharePercent }),
    ...(l.declarationYear && { declarationYear: l.declarationYear }),
    ...(l.viaSpouse && { viaSpouse: true as const }),
  };
}

function company(c: HolderIn["companies"][number]): HolderCompany {
  return {
    nif: c.nif,
    displayName: c.displayName,
    ...(c.canonicalName && { canonicalName: c.canonicalName }),
    links: c.links.map(link),
    tier: c.tier,
    ...(c.viaSpouse && { viaSpouse: true as const }),
    exposure: c.exposure && {
      contractCount: c.exposure.contractCount,
      firstYear: c.exposure.firstYear,
      lastYear: c.exposure.lastYear,
      byYear: c.exposure.byYear.map(([year, count]) => [year!, count!]),
    },
  };
}

/** Most contracts first, then name and number. Never by value. */
export function byContracts(a: HolderCompany, b: HolderCompany): number {
  return (
    (b.exposure?.contractCount ?? 0) - (a.exposure?.contractCount ?? 0) ||
    byText(a.displayName, b.displayName) ||
    byText(a.nif, b.nif)
  );
}

export function projectHolder(doc: HolderIn): HolderRollup {
  const p = doc.parliamentary;
  const companies = doc.companies.map(company).sort(byContracts);
  return {
    schemaVersion: 2,
    holderId: doc.holderId,
    name: doc.name,
    eptUrl: doc.eptUrl,
    offices: doc.offices.map((o) => ({
      role: o.role,
      entity: o.entity,
      board: o.board,
      startDate: o.startDate,
      endDate: o.endDate,
      natureTypeLabel: o.natureTypeLabel,
      year: o.year,
    })),
    declarationCount: doc.declarationCount,
    mostRecentDeclarationId: doc.mostRecentDeclarationId,
    parliamentary: p && {
      matched: p.matched,
      ambiguous: p.ambiguous,
      parties: p.parties,
      legislatures: p.legislatures,
      initiativeCount: p.initiativeCount,
      interventionCount: p.interventionCount,
      committeeCount: p.committeeCount,
    },
    companies,
    totals: {
      linkedCompanies: companies.length,
      companiesWithContracts: companies.filter((c) => c.exposure).length,
    },
  };
}

/* ──────────── Organisations ──────────── */

/** A holder on an entity's record: who declared it and how, without figures. */
export interface LinkedHolder {
  holderId: number;
  name: string;
  tier: Tier;
  kinds: string[];
  roles: string[];
  ongoing: boolean;
  viaSpouse?: true;
}

/** The activity is the organisation's own and is kept as it is. */
export function projectEntity<T extends { politicians: readonly LinkedHolder[] }>(doc: T): T {
  return {
    ...doc,
    schemaVersion: 2,
    politicians: doc.politicians.map((p) => ({
      holderId: p.holderId,
      name: p.name,
      tier: p.tier,
      kinds: p.kinds,
      roles: [...new Set(p.roles.flatMap((role) => withoutAmounts(role) ?? []))],
      ongoing: p.ongoing,
      ...(p.viaSpouse && { viaSpouse: true as const }),
    })),
  };
}

export interface HolderName {
  holderId: number;
  name: string;
}

export interface BuyerRollup {
  schemaVersion: number;
  nif: string;
  name: string;
  lifetime: { buyerCount: number; buyerTotalEUR: number } | null;
  tracked: {
    contractCount: number;
    totalValueEUR: number;
    perYear: [year: number, count: number, valueEUR: number][];
    /** Priced rows of organisations; who declared each one is in `holders`. */
    companies: { nif: string; name: string; tier: Tier | null; contractCount: number; totalValueEUR: number }[];
    holders: { nif: string; holders: HolderName[] }[];
  };
}

type BuyerIn = Omit<BuyerRollup, "tracked"> & {
  tracked: Omit<BuyerRollup["tracked"], "companies" | "holders"> & {
    companies: readonly (BuyerRollup["tracked"]["companies"][number] & { politicians?: readonly HolderName[] })[];
    holders?: BuyerRollup["tracked"]["holders"];
  };
};

export function projectBuyer(doc: BuyerIn): BuyerRollup {
  const { contractCount, totalValueEUR, perYear, companies } = doc.tracked;
  const holders = doc.tracked.holders ?? companies.map((c) => ({ nif: c.nif, holders: [...(c.politicians ?? [])] }));
  return {
    schemaVersion: 2,
    nif: doc.nif,
    name: doc.name,
    lifetime: doc.lifetime,
    tracked: {
      contractCount,
      totalValueEUR,
      perYear,
      companies: companies.map((c) => ({
        nif: c.nif,
        name: c.name,
        tier: c.tier,
        contractCount: c.contractCount,
        totalValueEUR: c.totalValueEUR,
      })),
      // By number, so the order does not repeat that of the priced rows.
      holders: holders
        .map((h) => ({ nif: h.nif, holders: h.holders.map(({ holderId, name }) => ({ holderId, name })) }))
        .sort((a, b) => (a.nif < b.nif ? -1 : 1)),
    },
  };
}

/* ──────────── Site-wide files ──────────── */

export interface SharePair {
  holderId: number;
  politicoName: string;
  companyNif: string;
  companyName: string;
}

export interface RecentContract {
  contractId: number;
  date: string;
  valueEUR?: number;
  procedureType?: string;
  companyNif: string;
  companyName: string;
  /** How many holders declared the supplier. Which ones is on the entity's page. */
  holderCount: number;
  buyerName?: string;
}

export interface SiteStats {
  v: number;
  generatedAt: string;
  corpus: {
    contracts: number;
    contractYears: [number, number];
    entidades: number;
    politicos: number;
    politicosWithLinks: number;
    companiesTracked: number;
    companiesWithContracts: number;
    totalTrackedSupplierEUR: number;
    lastContractDate: string;
  };
  feeds: {
    recentTrackedContracts: RecentContract[];
    topCompaniesByValue: unknown[];
  };
  viz: {
    tierAPairs: SharePair[];
    monthlyTracked: [month: string, count: number, valueEUR: number][];
    discountBucketBounds: number[];
    discountBaseline: number[];
  };
}

type StatsIn = Omit<SiteStats, "feeds"> & {
  feeds: {
    recentTrackedContracts: readonly (Omit<RecentContract, "holderCount"> & { holderIds?: readonly number[]; holderCount?: number })[];
    topCompaniesByValue: unknown[];
  };
};

export function projectStats(doc: StatsIn): SiteStats {
  return {
    v: 2,
    generatedAt: doc.generatedAt,
    corpus: doc.corpus,
    feeds: {
      recentTrackedContracts: doc.feeds.recentTrackedContracts.map((c) => ({
        contractId: c.contractId,
        date: c.date,
        ...(c.valueEUR !== undefined && { valueEUR: c.valueEUR }),
        ...(c.procedureType && { procedureType: c.procedureType }),
        companyNif: c.companyNif,
        companyName: c.companyName,
        holderCount: c.holderCount ?? c.holderIds?.length ?? 0,
        ...(c.buyerName && { buyerName: c.buyerName }),
      })),
      topCompaniesByValue: doc.feeds.topCompaniesByValue,
    },
    viz: {
      tierAPairs: doc.viz.tierAPairs
        .map(({ holderId, politicoName, companyNif, companyName }) => ({ holderId, politicoName, companyNif, companyName }))
        .sort((a, b) => byText(a.politicoName, b.politicoName) || a.holderId - b.holderId || byText(a.companyNif, b.companyNif)),
      monthlyTracked: doc.viz.monthlyTracked,
      discountBucketBounds: doc.viz.discountBucketBounds,
      discountBaseline: doc.viz.discountBaseline,
    },
  };
}

/** The fourth cell held euros in version 1; it stays empty so that no count is read as money. */
export type HolderTuple = [
  holderId: number,
  name: string,
  office: string | null,
  reserved: null,
  linkedCompanies: number,
  linkClass: string | null,
  companiesWithContracts: number,
];

export interface SearchIndex {
  v: 2;
  generatedAt: string;
  p: HolderTuple[];
  /** NIF, name, supplier euros, holders, link class. */
  e: [string, string, number, number, string | null][];
  /** Holder number that repeats a person, and the one kept. */
  a: [number, number][];
  /** Buyers with a page: NIF, name, euros and entities among the declared ones. */
  b: [string, string, number, number][];
}

type IndexIn = Omit<SearchIndex, "v" | "p"> & { p: readonly (readonly unknown[])[] };

/** `suppliers` gives each holder's declared entities that have supplier contracts. */
export function projectIndex(doc: IndexIn, suppliers: (holderId: number) => number): SearchIndex {
  const p = doc.p.map(([id, name, office, , linked, linkClass]) =>
    [id, name, office, null, linked, linkClass, suppliers(id as number)] as HolderTuple);
  p.sort((a, b) => b[6] - a[6] || byText(a[1], b[1]) || a[0] - b[0]);
  return { v: 2, generatedAt: doc.generatedAt, p, e: doc.e, a: doc.a, b: doc.b };
}

/* ──────────── Bytes ──────────── */

/** One way of writing each file, so an unchanged document is an unchanged file. */
export const rollupText = (doc: unknown): string => `${JSON.stringify(doc, null, 2)}\n`;
export const indexText = (doc: SearchIndex): string => `${JSON.stringify(doc)}\n`;
