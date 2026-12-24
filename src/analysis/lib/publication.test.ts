import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasCurrencyMarker } from "./person-guard.ts";
import {
  byContracts, indexText, projectBuyer, projectEntity, projectHolder, projectIndex, projectStats, rollupText, withoutAmounts,
  type BuyerRollup, type HolderRollup, type SearchIndex, type SiteStats,
} from "./publication.ts";

const ROOT = join(import.meta.dir, "../../..");
const ROLLUPS = join(ROOT, "datasets/rollups");

interface Snapshot {
  holders: HolderRollup[];
  entities: any[];
  buyers: BuyerRollup[];
  stats: SiteStats;
  index: SearchIndex;
  text: Map<string, string>;
}

function read(dir: string): Snapshot {
  const text = new Map<string, string>();
  const load = (path: string) => {
    text.set(path, readFileSync(join(dir, path), "utf8"));
    return JSON.parse(text.get(path)!);
  };
  const folder = (name: string) => readdirSync(join(dir, name)).filter((f) => f.endsWith(".json")).map((f) => load(`${name}/${f}`));
  return {
    holders: folder("politicos"), entities: folder("empresas"), buyers: folder("adjudicantes"),
    stats: load("stats.json"), index: load("search-index.json"), text,
  };
}

/** Every key of a document, with its path; list positions are left out. */
function keysOf(value: unknown, path = "", found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) keysOf(item, path, found);
  else if (value && typeof value === "object") {
    for (const [key, inner] of Object.entries(value)) {
      found.add(path + key);
      keysOf(inner, `${path}${key}.`, found);
    }
  }
  return found;
}
const merged = (docs: readonly unknown[]) => [...docs.reduce<Set<string>>((all, doc) => keysOf(doc, "", all), new Set())].sort();

const HOLDER_KEYS = [
  "schemaVersion", "holderId", "name", "eptUrl", "declarationCount", "mostRecentDeclarationId",
  "offices", ...["role", "entity", "board", "startDate", "endDate", "natureTypeLabel", "year"].map((k) => `offices.${k}`),
  "parliamentary",
  ...["matched", "ambiguous", "parties", "legislatures", "initiativeCount", "interventionCount", "committeeCount"].map((k) => `parliamentary.${k}`),
  "companies", ...["nif", "displayName", "canonicalName", "links", "tier", "viaSpouse", "exposure"].map((k) => `companies.${k}`),
  ...["kind", "declarationId", "ongoing", "declaredRole", "declaredStartDate", "declaredEndDate", "declaredSharePercent", "declarationYear", "viaSpouse"]
    .map((k) => `companies.links.${k}`),
  ...["contractCount", "firstYear", "lastYear", "byYear"].map((k) => `companies.exposure.${k}`),
  "totals", "totals.linkedCompanies", "totals.companiesWithContracts",
];

/** What the published files must keep to, whoever wrote them. */
function checkSnapshot({ holders, entities, buyers, stats, index, text }: Snapshot): void {
  expect(merged(holders).filter((key) => !HOLDER_KEYS.includes(key))).toEqual([]);
  const marked: unknown[] = [];
  for (const h of holders) {
    const words = [
      ...h.offices.flatMap((o) => [o.role, o.entity, o.board]),
      ...h.companies.flatMap((c) => c.links.map((l) => l.declaredRole)),
    ];
    for (const word of words) if (word && hasCurrencyMarker(word)) marked.push([h.holderId, word]);
    const withContracts = h.companies.filter((c) => c.exposure);
    expect([h.holderId, h.totals]).toEqual([h.holderId, { linkedCompanies: h.companies.length, companiesWithContracts: withContracts.length }]);
    for (const { exposure } of withContracts) {
      expect(exposure!.byYear.every((y) => y.length === 2 && y.every(Number.isSafeInteger) && y[0] > 1990 && y[0] < 2100)).toBe(true);
    }
    expect(h.companies).toEqual([...h.companies].sort(byContracts));
  }
  expect(marked).toEqual([]);

  expect(merged(entities.flatMap((e) => e.politicians)).filter((k) => !["holderId", "name", "tier", "kinds", "roles", "ongoing", "viaSpouse"].includes(k))).toEqual([]);
  expect(entities.flatMap((e) => e.politicians.flatMap((p: any) => p.roles)).filter(hasCurrencyMarker)).toEqual([]);
  // Priced rows name no holder; the holders are apart, without figures.
  expect(merged(buyers.flatMap((b) => b.tracked.companies))).toEqual(["contractCount", "name", "nif", "tier", "totalValueEUR"]);
  expect(merged(buyers.flatMap((b) => b.tracked.holders))).toEqual(["holders", "holders.holderId", "holders.name", "nif"]);
  for (const { nif, tracked } of buyers) {
    const nifs = tracked.holders.map((h) => h.nif);
    expect([nif, nifs]).toEqual([nif, tracked.companies.map((c) => c.nif).sort()]);
  }

  expect(Object.keys(stats.feeds).sort()).toEqual(["recentTrackedContracts", "topCompaniesByValue"]);
  expect(merged(stats.feeds.recentTrackedContracts).filter((k) =>
    !["contractId", "date", "valueEUR", "procedureType", "companyNif", "companyName", "holderCount", "buyerName"].includes(k))).toEqual([]);
  expect(merged(stats.feeds.topCompaniesByValue).filter((k) => /holder|politic(?!ianCount)/i.test(k))).toEqual([]);
  expect(merged(stats.viz.tierAPairs)).toEqual(["companyName", "companyNif", "holderId", "politicoName"]);

  const byId = new Map(holders.map((h) => [h.holderId, h]));
  expect([index.v, index.generatedAt, index.p.length]).toEqual([2, stats.generatedAt, holders.length]);
  for (const row of index.p) {
    const { name, totals } = byId.get(row[0])!;
    expect(row).toEqual([row[0], name, row[2], null, totals.linkedCompanies, row[5], totals.companiesWithContracts]);
  }
  const names = new Intl.Collator("pt", { numeric: true });
  expect(index.p.every((row, i) => {
    const before = index.p[i - 1];
    return !before || (before[6] - row[6] || names.compare(row[1], before[1]) || row[0] - before[0]) >= 0;
  })).toBe(true);
  expect(index.a.every(([alias, kept]) => !byId.has(alias) && byId.has(kept))).toBe(true);

  // The same projection again changes no byte.
  const again = (path: string, projected: string) => expect([path, projected === text.get(path)]).toEqual([path, true]);
  for (const h of holders) again(`politicos/${h.holderId}.json`, rollupText(projectHolder(h)));
  for (const e of entities) again(`empresas/${e.nif}.json`, rollupText(projectEntity(e)));
  for (const b of buyers) again(`adjudicantes/${b.nif}.json`, rollupText(projectBuyer(b)));
  again("stats.json", rollupText(projectStats(stats)));
  again("search-index.json", indexText(projectIndex(index, (id) => byId.get(id)!.totals.companiesWithContracts)));
}

describe("public rollups: the committed snapshot", () => {
  const snapshot = read(ROLLUPS);

  test("every holder, pair, feed and search record is free of a person's money", () => {
    checkSnapshot(snapshot);
  }, 60_000);

  test("it is the whole snapshot", () => {
    const { holders, entities, buyers, stats, index } = snapshot;
    expect([holders.length, entities.length, buyers.length]).toEqual([stats.corpus.politicos, index.e.length, index.b.length]);
    expect([holders.length, entities.length, buyers.length, index.a.length, stats.viz.tierAPairs.length]).toEqual([8286, 5746, 2100, 3, 231]);
    expect(stats.generatedAt).toBe("2026-12-16T16:24:49.903Z");
    expect(holders.filter((h) => h.totals.companiesWithContracts > 0)).toHaveLength(2329);
    // The organisations keep their money.
    expect(stats.corpus.totalTrackedSupplierEUR).toBeGreaterThan(1e10);
    expect(index.e.some((e) => e[2] > 0)).toBe(true);
  });
});

describe("public rollups: projection", () => {
  const link = { kind: "activity", declarationId: 5, ongoing: true, declaredRole: "Vogal", declaredSocialValueEUR: 5000 };
  const company = (nif: string, name: string, count: number) => ({
    nif, displayName: name, tier: "B" as const, links: [link],
    exposure: count ? { contractCount: count, totalValueEUR: 9e6, firstYear: 2020, lastYear: 2020, duringLinkValueEUR: 3, byYear: [[2020, count, 9e6]] } : null,
  });
  const earlier: any = {
    schemaVersion: 1, holderId: 7, name: "Ana", eptUrl: "https://x", declarationCount: 1, mostRecentDeclarationId: 5, parliamentary: null,
    offices: [{ role: "Vogal", entity: "Junta", board: null, startDate: null, endDate: null, natureTypeLabel: "Inicial", year: 2024, salaryEUR: 1 }],
    companies: [company("500000003", "Zeta", 0), company("500000002", "Beta", 2), company("500000001", "Alfa", 2), company("500000004", "Rica", 1)],
    selfContracting: { contractCount: 1, totalValueEUR: 5 },
    totals: { linkedCompanies: 4, companiesWithContracts: 3, totalExposureEUR: 9e6 },
  };

  test("a record of the earlier shape loses its money and is ordered by count, name and number", () => {
    const holder = projectHolder(earlier);
    expect(JSON.stringify(holder)).not.toMatch(/EUR|9000000|selfContracting|duringLink/);
    expect(holder.companies.map((c) => c.displayName)).toEqual(["Alfa", "Beta", "Rica", "Zeta"]);
    expect(holder.companies[0]!.exposure).toEqual({ contractCount: 2, firstYear: 2020, lastYear: 2020, byYear: [[2020, 2]] });
    expect(holder.companies[0]!.links).toEqual([{ kind: "activity", declarationId: 5, ongoing: true, declaredRole: "Vogal" }]);
    expect(projectHolder(holder)).toEqual(holder);
  });

  test("an old amount is never read as a count", () => {
    const old = { generatedAt: "2026-12-16T16:24:49.903Z", p: [[7, "Ana", null, 17801668, 4, "B"], [8, "Rui", null, 9e9, 1, null]], e: [], a: [], b: [] } as any;
    expect(projectIndex(old, (id) => (id === 7 ? 3 : 0)).p).toEqual([[7, "Ana", null, null, 4, "B", 3], [8, "Rui", null, null, 1, null, 0]]);
  });

  test("a buyer's holders leave the priced rows, by the entity's number", () => {
    const row = (nif: string, value: number) => ({ nif, name: nif, tier: null, contractCount: 1, totalValueEUR: value, politicians: [{ holderId: 7, name: "Ana", totalValueEUR: value }] });
    const buyer = projectBuyer({
      schemaVersion: 1, nif: "600000001", name: "Câmara", lifetime: null,
      tracked: { contractCount: 2, totalValueEUR: 12, perYear: [[2020, 2, 12]], companies: [row("500000002", 9), row("500000001", 3)] },
    });
    expect(buyer.tracked.companies.map((c) => Object.keys(c))).toEqual(Array(2).fill(["nif", "name", "tier", "contractCount", "totalValueEUR"]));
    expect(buyer.tracked.holders).toEqual(["500000001", "500000002"].map((nif) => ({ nif, holders: [{ holderId: 7, name: "Ana" }] })));
  });

  test.each([
    ["Sócio, 5 000 € por ano", "Sócio, […] por ano"],
    ["Consultor (€1.234,50/mês)", "Consultor ([…]/mês)"],
    ["Avença de 300 euros", "Avença de […]"],
    ["1 500 €", null],
    ["Prémio em euros", null],
    ["Eurodeputado desde 2019", "Eurodeputado desde 2019"],
    ["Centro 25 de Abril", "Centro 25 de Abril"],
  ])("declared text %p is published as %p", (text, wanted) => {
    expect(withoutAmounts(text)).toBe(wanted);
  });
});

describe("public rollups: the generator", () => {
  const HOLDER = 1855;
  const NIF = "513106006";
  let dir: string;
  let made: Snapshot;

  /** Two published declarations, and contracts written for this test. */
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "rollups-"));
    for (const folder of ["politicos/entries", "contratos", "base-entidades"]) mkdirSync(join(dir, "datasets", folder), { recursive: true });
    for (const id of [HOLDER, 66]) cpSync(join(ROOT, `datasets/politicos/entries/${id}.json`), join(dir, `datasets/politicos/entries/${id}.json`));
    const contract = (contractId: number, signingDate: string | null, contractValue: number) => JSON.stringify({
      contractId, signingDate, contractValue, year: 2024, procedureType: "Ajuste Direto Regime Geral", announcementNumber: null, object: "Estudo",
      buyer: { nif: "512074410", name: "Câmara" }, suppliers: [{ nif: NIF, name: "Consort4B" }], competitors: [],
    });
    const rows = [contract(1, "2024-02-01T00:00:00.000Z", 777001), contract(2, "2024-03-01T00:00:00.000Z", 777002), contract(3, null, 777003)];
    writeFileSync(join(dir, "datasets/contratos/contratos-2024.ndjson"), `${rows.join("\n")}\n`);
    writeFileSync(join(dir, "datasets/base-entidades/entidades.ndjson"), "");
    const run = Bun.spawnSync(["bun", join(ROOT, "src/analysis/build-rollups.ts")], { cwd: dir, stderr: "pipe", stdout: "pipe" });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    made = read(join(dir, "datasets/rollups"));
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("writes files that keep to the same rules", () => {
    checkSnapshot(made);
    expect(made.holders.map((h) => h.holderId).sort()).toEqual([HOLDER, 66]);
  });

  test("a holder gets the entity's counts and none of its money", () => {
    const { companies } = made.holders.find((h) => h.holderId === HOLDER)!;
    expect(companies.map((c) => [c.nif, c.exposure])).toEqual([[NIF, { contractCount: 3, firstYear: 2024, lastYear: 2024, byYear: [[2024, 3]] }]]);
    expect(companies[0]!.links.length).toBeGreaterThan(1);
    // The stated capital is in the source and stays there.
    expect(readFileSync(join(dir, `datasets/politicos/entries/${HOLDER}.json`), "utf8")).toContain("100000");
    expect(made.text.get(`politicos/${HOLDER}.json`)).not.toMatch(/100000|7770|2331006/);
    expect(made.index.p.map((row) => [row[0], row[3], row[6]])).toEqual([[HOLDER, null, 1], [66, null, 0]]);
  });

  test("the entity and the buyer keep theirs", () => {
    expect(made.index.e.find((e) => e[0] === NIF)![2]).toBe(2331006);
    expect(made.buyers.map((b) => b.tracked.totalValueEUR)).toEqual([2331006]);
    expect(made.stats.feeds.recentTrackedContracts.map((c) => [c.contractId, c.holderCount])).toEqual([[2, 1], [1, 1]]);
    expect(made.stats.viz.tierAPairs.map((p) => [p.holderId, p.companyNif])).toEqual([[HOLDER, NIF]]);
  });
});
