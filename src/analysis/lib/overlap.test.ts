import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import stats from "../../../datasets/rollups/stats.json";
import { chartCsv, chartProblem, type ChartProps } from "./explorer.ts";
import {
  declaredDay, holderTables, labelLines, officeSpans, OVERLAP_COLUMNS, overlapEntities, overlapRows, overlapViews, yearCounts,
} from "./overlap.ts";
import { field, tableProblem } from "./person-guard.ts";
import type { DeclaredLinkOut, HolderCompany, HolderRollup, OfficeOut } from "./publication.ts";

const AXIS = [2012, 2026] as const;
const UNTIL = "2026-12-05";
const DIR = join(import.meta.dir, "../../../datasets/rollups/politicos");
const load = (id: number | string): HolderRollup => JSON.parse(readFileSync(join(DIR, `${id}.json`), "utf8"));

const office = (startDate: string | null, endDate: string | null, over: Partial<OfficeOut> = {}): OfficeOut =>
  ({ role: "Vogal", entity: "Junta", board: null, startDate, endDate, natureTypeLabel: "Inicial", year: 2024, ...over });
const spans = (...offices: OfficeOut[]) => officeSpans(offices).map((s) => [s.start, s.end]);
const link = (over: Partial<DeclaredLinkOut> = {}): DeclaredLinkOut => ({ kind: "activity", declarationId: 1, ongoing: true, declaredRole: "Vogal", ...over });
const company = (nif: string, byYear: [number, number][], links = [link()], displayName = nif): HolderCompany => ({
  nif, displayName, links, tier: "C",
  exposure: byYear.length ? { contractCount: byYear.reduce((n, y) => n + y[1], 0), firstYear: byYear[0]![0], lastYear: byYear.at(-1)![0], byYear } : null,
});
const holder = (companies: HolderCompany[], offices: OfficeOut[] = []) => ({ companies, offices, eptUrl: "https://entidadetransparencia.pt/x" });
const marks = (h: ReturnType<typeof holder>) => overlapEntities(h, AXIS, UNTIL).flatMap((e) => e.marks);

describe("chart rows: overlap", () => {
  test("a declared day is the day in Lisbon", () => {
    expect(["2025-06-02T23:00:00.000Z", "2025-01-02T00:00:00Z", "2025-01-02", null].map(declaredDay)).toEqual(["2025-06-03", "2025-01-02", "2025-01-02", null]);
  });

  test("overlapping spans of one office become one, and a gap stays", () => {
    expect(spans(office("2020-01-01", "2021-01-01"), office("2020-06-01", "2022-01-01"), office("2022-01-01", "2022-05-01"))).toEqual([["2020-01-01", "2022-05-01"]]);
    expect(spans(office("2020-01-01", "2021-01-01"), office("2021-01-02", null))).toEqual([["2020-01-01", "2021-01-01"], ["2021-01-02", null]]);
    expect(spans(office("2020-01-01", null), office("2020-01-01", "2021-01-01"))).toEqual([["2020-01-01", "2021-01-01"]]);
  });

  /** The spans, after checking that they do not depend on the order of the declarations. */
  const inAnyOrder = (...offices: OfficeOut[]) => {
    const found = spans(...offices);
    for (let i = 1; i < offices.length; i++) expect(spans(...offices.slice(i), ...offices.slice(0, i))).toEqual(found);
    expect(spans(...[...offices].reverse())).toEqual(found);
    return found;
  };
  const same = (endDate: string | null, year: number, natureTypeLabel = "Inicial") => office("2020-01-01", endDate, { year, natureTypeLabel });

  test("same start, no cessation: the newest declaration decides, blank included", () => {
    expect(inAnyOrder(same("2020-01-01", 2024), same(null, 2026))).toEqual([["2020-01-01", null]]);
    expect(inAnyOrder(same(null, 2024), same("2026-01-01", 2026))).toEqual([["2020-01-01", "2026-01-01"]]);
    expect(inAnyOrder(same("2029-01-01", 2024), same("2026-01-01", 2026))).toEqual([["2020-01-01", "2026-01-01"]]);
  });

  test("same start: a cessation ends the office whatever a later declaration says", () => {
    expect(inAnyOrder(same("2024-06-06", 2024, "Cessação"), same(null, 2025, "Replace"), same(null, 2026, "Substituição"))).toEqual([["2020-01-01", "2024-06-06"]]);
    expect(inAnyOrder(same("2024-06-06", 2024, "Cessação"), same("2025-06-06", 2026, "Final"))).toEqual([["2020-01-01", "2024-06-06"]]);
    expect(inAnyOrder(same("2024-06-06", 2024, "Final"), same("2029-01-01", 2025, "Replace"))).toEqual([["2020-01-01", "2024-06-06"]]);
    expect(inAnyOrder(same("2024-06-06", 2024, "Cessação"), same("2024-05-05", 2025, "Cessação"))).toEqual([["2020-01-01", "2024-05-05"]]);
    expect(inAnyOrder(same("2024-06-06", 2024), same(null, 2025, "Cessação"))).toEqual([["2020-01-01", null]]);
  });

  test("same start and year: a replacement wins, then the declared end", () => {
    for (const replacement of ["Replace", "Substituição"]) {
      expect(inAnyOrder(same("2024-06-06", 2024), same(null, 2024, replacement))).toEqual([["2020-01-01", null]]);
      expect(inAnyOrder(same("2029-01-01", 2024, "ReElection"), same("2024-06-06", 2024, replacement))).toEqual([["2020-01-01", "2024-06-06"]]);
    }
    expect(inAnyOrder(same("2024-06-06", 2024, "Replace"), same(null, 2024, "Substituição"))).toEqual([["2020-01-01", "2024-06-06"]]);
    expect(inAnyOrder(same("2024-06-06", 2024), same(null, 2024, "ReElection"))).toEqual([["2020-01-01", "2024-06-06"]]);
  });

  test("joined spans end as the later one, unless a cessation ends the earlier one after it", () => {
    const first = (endDate: string | null, natureTypeLabel = "Inicial") => office("2020-01-01", endDate, { natureTypeLabel });
    const second = office("2020-06-01", "2021-01-01");
    expect(inAnyOrder(first("2023-01-01"), second)).toEqual([["2020-01-01", "2021-01-01"]]);
    expect(inAnyOrder(first("2023-01-01", "Cessação"), second)).toEqual([["2020-01-01", "2023-01-01"]]);
    expect(inAnyOrder(first("2020-07-01", "Cessação"), second)).toEqual([["2020-01-01", "2021-01-01"]]);
    expect(inAnyOrder(first("2023-01-01", "Cessação"), office("2020-06-01", null))).toEqual([["2020-01-01", null]]);
    // The cessation still counts after a span in between without an end.
    expect(inAnyOrder(first("2023-01-01", "Final"), office("2020-06-01", null), office("2020-09-01", "2021-01-01"))).toEqual([["2020-01-01", "2023-01-01"]]);
  });

  test.each([
    [6750, "2024-07-11", [null, null, null, null]],
    [5343, "2024-03-26", [null]],
    [5359, "2024-03-26", [null]],
    [5139, "2025-06-03", [null]],
    [5802, "2024-04-05", ["2025-06-05"]],
    [4964, "2024-04-02", ["2024-06-06"]],
    [3610, "2025-11-11", ["2026-04-30"]],
    [4207, "2024-07-15", ["2026-06-14"]],
    [8212, "2025-06-01", ["2026-09-14"]],
    [5009, "2022-03-30", ["2024-04-02"]],
  ])("published offices of EpT %p from %p end on %p", (id, start, ends) => {
    const { offices } = load(id);
    for (const declared of [offices, [...offices].reverse()]) {
      expect(officeSpans(declared).filter((s) => s.start === start).map((s) => s.end)).toEqual(ends);
    }
  });

  test("an office without an end takes that of a span that starts in it", () => {
    const open = office("2020-01-01", null, { year: 2022 });
    expect(spans(open, office("2020-06-01", "2023-01-01", { year: 2023 }))).toEqual([["2020-01-01", "2023-01-01"]]);
    expect(spans(open, office("2020-06-01", "2021-01-01", { year: 2021 }))).toEqual([["2020-01-01", "2021-01-01"]]);
    expect(spans(open, office("2020-06-01", "2023-01-01", { year: 2023 }), office("2024-01-01", null, { year: 2024 })))
      .toEqual([["2020-01-01", "2023-01-01"], ["2024-01-01", null]]);
  });

  test("another office or body, and an end before the start, are never joined", () => {
    expect(spans(office("2020-01-01", null), office("2020-01-01", null, { entity: "Câmara" }), office("2020-01-01", null, { role: "Presidente" }))).toHaveLength(3);
    expect(spans(office("2020-01-01", "2021-01-01"), office("2020-06-01", "2020-05-31"), office("2020-06-01", "2020-05-31")))
      .toEqual([["2020-01-01", "2021-01-01"], ["2020-06-01", "2020-05-31"]]);
  });

  test("published offices with overlaps and with a gap", () => {
    expect(officeSpans(load(5262).offices).map((s) => [s.start, s.end])).toEqual([["2023-09-15", "2024-03-26"], ["2024-05-01", null]]);
    expect(officeSpans(load(2052).offices).map((s) => [s.start, s.end])).toEqual([["2022-08-01", "2025-05-31"], ["2025-09-29", null]]);
  });

  test("a missing end is open on the right; a missing start is only said", () => {
    const [open, closed, early, undated, reversed] = marks(holder([company("500000001", [[2024, 1]], [
      link({ declaredStartDate: "2024-01-01" }),
      link({ declaredStartDate: "2024-07-01", declaredEndDate: "2025-12-31" }),
      link({ declaredStartDate: "2005-01-01", declaredEndDate: "2012-12-31" }),
      link({ declarationYear: 2024 }),
      link({ declaredStartDate: "2024-05-05", declaredEndDate: "2024-05-04" }),
    ])])).filter((m) => m.lane === "ligacao").sort((a, b) => ["2024-01-01", "2024-07-01", "2005-01-01", null, "2024-05-05"].indexOf(a.start) - ["2024-01-01", "2024-07-01", "2005-01-01", null, "2024-05-05"].indexOf(b.start));
    expect(open!.interval).toEqual({ from: 12 / 15, to: 1, openLeft: false, openRight: true });
    expect(open!.detail).toEndWith("sem data de fim");
    expect(closed!.interval).toEqual({ from: expect.closeTo((12 + 182 / 366) / 15, 9), to: expect.closeTo(14 / 15, 9), openLeft: false, openRight: false });
    expect(early!.interval).toEqual({ from: 0, to: expect.closeTo(1 / 15, 9), openLeft: true, openRight: false });
    expect([undated!.interval, undated!.start, undated!.end, undated!.detail]).toEqual([null, null, null, "Atividade: «Vogal» · sem datas declaradas"]);
    expect([reversed!.interval, reversed!.detail]).toEqual([null, "Atividade: «Vogal» · fim declarado antes do início"]);
  });

  test("entities go by number of contracts, name and number; those without contracts are not drawn", () => {
    const h = holder([company("500000004", [], [link()], "Zero"), company("500000003", [[2020, 2]], [link()], "Beta"), company("500000002", [[2020, 2]], [link()], "Alfa"), company("500000001", [[2020, 9]], [link()], "Zeta")]);
    expect(overlapEntities(h, AXIS, UNTIL).map((e) => e.name)).toEqual(["Zeta", "Alfa", "Beta"]);
    expect(holderTables(h, AXIS).entities.map((r) => [r.cells.entity, r.cells.contracts, r.cells.yearly == null])).toEqual([["Zeta", 9, false], ["Alfa", 2, false], ["Beta", 2, false], ["Zero", 0, true]]);
  });

  test("the same link declared twice keeps two rows with their own keys", () => {
    const twice = marks(holder([company("500000001", [[2026, 1]], [link(), link(), link({ declarationId: 2 })])]));
    expect(twice.filter((m) => m.lane === "ligacao")).toHaveLength(3);
    expect(new Set(twice.map((m) => m.key)).size).toBe(4);
    expect(twice.at(-1)).toMatchObject({ year: 2026, count: 1, partial: true, detail: "ano incompleto" });
  });

  test("a personal number is not a cell", () => {
    const h = holder([company("201000003", [[2020, 1]])]);
    expect(overlapRows(overlapEntities(h, AXIS, UNTIL), h.eptUrl).every((r) => r.cells.nif === null)).toBe(true);
    expect(holderTables(h, AXIS).entities[0]!.cells.nif).toBeNull();
  });

  test("two, four and all; each part is the start of the next", () => {
    const parts = (n: number) => {
      const h = holder(Array.from({ length: n }, (_, i) => company(`50000000${i}`, [[2020, 9 - i]])));
      return overlapViews(overlapEntities(h, AXIS, UNTIL), h.eptUrl, "2026").map((v) => [v.portion, v.extent, v.rows.length]);
    };
    expect(parts(1)).toEqual([[undefined, "1 entidade com contratos", 2]]);
    expect(parts(2)).toEqual([[undefined, "2 entidades com contratos", 4]]);
    expect(parts(3)).toEqual([["2", "2 de 3 entidades com contratos", 4], ["todas", "3 entidades com contratos", 6]]);
    expect(parts(5).map(([portion]) => portion)).toEqual(["2", "4", "todas"]);
  });

  test("years keep their zeroes, and one outside the axis is refused", () => {
    expect(yearCounts([[2024, 3], [2026, 1]], [2023, 2026])).toEqual({ from: 2023, to: 2026, counts: [0, 3, 0, 1] });
    expect(() => yearCounts([[2011, 1]], AXIS)).toThrow("ano fora do intervalo");
  });

  test("labels break between words and lose nothing", () => {
    const text = `Deputado · Assembleia da República ${"x".repeat(50)}`;
    const lines = labelLines(text, 40);
    expect(lines.every((l) => l.length <= 40)).toBe(true);
    expect(lines.join("").replaceAll(" ", "")).toBe(text.replaceAll(" ", ""));
  });

  test("every published titular: rows pass the guard, have their own keys, and their file has one line each", () => {
    const axis = stats.corpus.contractYears as unknown as readonly [number, number];
    const stamp = { sources: ["EpT", "BASE"], date: stats.generatedAt.slice(0, 10), until: stats.corpus.lastContractDate } as const;
    let charts = 0;
    for (const file of readdirSync(DIR)) {
      const h = load(file.slice(0, -5));
      const entities = overlapEntities(h, axis, stamp.until);
      const tables = holderTables(h, axis);
      const problems = [
        tableProblem({ caption: "C", empty: "E", columns: (["entity", "link", "detail", "startDate", "endDate", "declarationId", "contracts"] as const).map(field), rows: tables.links }),
        tableProblem({ caption: "C", empty: "E", columns: (["entity", "nif", "link", "contracts", "yearly"] as const).map(field), rows: tables.entities }),
        tableProblem({ caption: "C", empty: "E", columns: (["office", "body", "startDate", "endDate"] as const).map(field), rows: tables.offices }),
      ];
      expect([h.holderId, problems]).toEqual([h.holderId, [null, null, null]]);
      if (!entities.length) continue;
      charts++;
      const views = overlapViews(entities, h.eptUrl, "2026");
      const chart = { id: "sob", title: "Sobreposição temporal", extent: views[0]!.extent!, subject: h.name, stamp, file: "titular", unit: "uma linha", scope: "person", views } as unknown as ChartProps;
      expect([h.holderId, chartProblem(chart)]).toEqual([h.holderId, null]);
      const all = views.at(-1)!;
      expect(all.columns).toEqual(OVERLAP_COLUMNS);
      const wanted = entities.reduce((n, e) => n + e.marks.length, 0);
      expect([h.holderId, all.rows.length]).toEqual([h.holderId, wanted]);
      expect(chartCsv(all, stamp)).not.toMatch(/€|EUR\b/);
      for (const e of entities) expect(e.marks.reduce((n, m) => n + (m.count ?? 0), 0)).toBe(e.contracts);
    }
    expect(charts).toBe(2329);
  }, 60_000);
});
