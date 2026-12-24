import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import stats from "../../../datasets/rollups/stats.json";
import { chartCsv, chartProblem, type ChartProps } from "./explorer.ts";
import {
  declaredDay, holderTables, isReversed, labelLines, latestOffice, officeSpans, OVERLAP_COLUMNS, overlapEntities, overlapRows, overlapViews, yearCounts,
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

  const first = (endDate: string | null, year: number, natureTypeLabel = "Inicial") => office("2020-01-01", endDate, { year, natureTypeLabel });
  const second = (endDate: string | null, year: number, natureTypeLabel = "Inicial") => office("2020-06-01", endDate, { year, natureTypeLabel });

  test("a span that starts on the day the earlier one ends gives its own end", () => {
    for (const nature of ["Inicial", "Cessação"]) {
      expect(inAnyOrder(first("2020-06-01", 2026, nature), second(null, 2025))).toEqual([["2020-01-01", null]]);
      expect(inAnyOrder(first("2020-06-01", 2026, nature), second("2021-01-01", 2025))).toEqual([["2020-01-01", "2021-01-01"]]);
    }
  });

  test("overlap of two cessations: the later end, whatever their years", () => {
    expect(inAnyOrder(first("2023-01-01", 2024, "Cessação"), second("2021-01-01", 2025, "Cessação"))).toEqual([["2020-01-01", "2023-01-01"]]);
    expect(inAnyOrder(first("2021-01-01", 2025, "Final"), second("2023-01-01", 2024, "Cessação"))).toEqual([["2020-01-01", "2023-01-01"]]);
  });

  test("other overlaps: the end declared in the newer year, blank included", () => {
    expect(inAnyOrder(first("2023-01-01", 2025, "Cessação"), second(null, 2024))).toEqual([["2020-01-01", "2023-01-01"]]);
    expect(inAnyOrder(first("2023-01-01", 2024, "Cessação"), second(null, 2025))).toEqual([["2020-01-01", null]]);
    expect(inAnyOrder(first("2023-01-01", 2026), second("2020-06-01", 2025, "Cessação"))).toEqual([["2020-01-01", "2023-01-01"]]);
    expect(inAnyOrder(first(null, 2025), second("2021-01-01", 2024))).toEqual([["2020-01-01", null]]);
    expect(inAnyOrder(first(null, 2024), second("2021-01-01", 2025))).toEqual([["2020-01-01", "2021-01-01"]]);
    // A ceased span counts from its cessation, not from a later replacement without an end.
    expect(inAnyOrder(first("2023-01-01", 2024, "Cessação"), first(null, 2026, "Replace"), second(null, 2025))).toEqual([["2020-01-01", null]]);
  });

  test("overlap in the same year: the cessation, or else the later start", () => {
    expect(inAnyOrder(first("2023-01-01", 2024, "Cessação"), second(null, 2024))).toEqual([["2020-01-01", "2023-01-01"]]);
    expect(inAnyOrder(first(null, 2024), second("2021-01-01", 2024, "Cessação"))).toEqual([["2020-01-01", "2021-01-01"]]);
    expect(inAnyOrder(first("2023-01-01", 2024), second("2021-01-01", 2024))).toEqual([["2020-01-01", "2021-01-01"]]);
    expect(inAnyOrder(first("2023-01-01", 2024), second(null, 2024))).toEqual([["2020-01-01", null]]);
  });

  test("a joined span keeps the end, year and cessation that decided it for the next one", () => {
    const third = (endDate: string | null, year: number, natureTypeLabel = "Inicial") => office("2020-09-01", endDate, { year, natureTypeLabel });
    expect(inAnyOrder(first("2023-01-01", 2026, "Cessação"), second(null, 2024), third(null, 2025))).toEqual([["2020-01-01", "2023-01-01"]]);
    expect(inAnyOrder(first("2023-01-01", 2024, "Cessação"), second(null, 2025), third("2021-01-01", 2024, "Cessação"))).toEqual([["2020-01-01", null]]);
    expect(inAnyOrder(first("2020-08-01", 2026, "Cessação"), second(null, 2024), third(null, 2025))).toEqual([["2020-01-01", "2020-08-01"], ["2020-09-01", null]]);
  });

  test.each<[number, string, [string, string | null][]]>([
    // Vogal in two bodies, from the same day.
    [2121, "Vogal", [["2024-09-16", null], ["2024-09-16", "2026-07-27"]]],
    [4934, "Vogal", [["2024-06-25", "2025-03-18"]]],
    [5262, "Deputado", [["2023-09-15", "2024-03-26"], ["2024-05-01", "2025-06-02"]]],
    [5299, "Deputado", [["2019-10-25", "2025-06-02"]]],
    [5322, "Deputado", [["2024-03-27", "2025-03-25"]]],
    [5670, "Secretária de Estado Adjunta e da Justiça", [["2024-04-05", "2025-06-05"]]],
    [5800, "Chefe de Gabinete", [["2024-04-09", "2025-06-05"]]],
    [5837, "Deputado", [["2024-03-26", "2025-06-02"]]],
    [6281, "Presidente", [["2023-10-17", "2026-03-06"]]],
    [6292, "Chefe de Gabinete", [["2024-04-02", "2025-06-04"]]],
    [6465, "Deputado", [["2024-06-24", "2026-04-21"]]],
    [6914, "Vogal", [["2023-09-01", "2026-09-09"]]],
    [7189, "Vereador", [["2021-10-01", "2025-10-31"], ["2025-11-01", null]]],
    [7761, "Vereadora", [["2021-10-16", "2025-01-14"]]],
    // Unchanged: new terms stay open, and two cessations give the later end.
    [3592, "Presidente da Câmara Municipal", [["2024-07-15", null]]],
    [4103, "Presidente da Câmara Municipal", [["2021-10-16", null]]],
    [5950, "Membro", [["2023-06-18", null]]],
    [5626, "Deputado", [["2024-03-26", null]]],
    [5919, "Deputado", [["2024-03-26", null]]],
    [4963, "Secretário de Estado dos Negócios Estrangeiros e Cooperação", [["2020-12-15", "2024-04-01"]]],
  ])("published joined office of EpT %p, %s", (id, role, wanted) => {
    const { offices } = load(id);
    for (const declared of [offices, [...offices].reverse()]) {
      expect(officeSpans(declared).filter((s) => s.role === role).map((s) => [s.start, s.end])).toEqual(wanted);
    }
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

  test("an office without an end takes that of a newer declaration that starts in it", () => {
    const open = office("2020-01-01", null, { year: 2022 });
    expect(spans(open, office("2020-06-01", "2023-01-01", { year: 2023 }))).toEqual([["2020-01-01", "2023-01-01"]]);
    expect(spans(open, office("2020-06-01", "2021-01-01", { year: 2021 }))).toEqual([["2020-01-01", null]]);
    expect(spans(open, office("2020-06-01", "2023-01-01", { year: 2023 }), office("2024-01-01", null, { year: 2024 })))
      .toEqual([["2020-01-01", "2023-01-01"], ["2024-01-01", null]]);
  });

  test("another office or body, and an end before the start, are never joined", () => {
    expect(spans(office("2020-01-01", null), office("2020-01-01", null, { entity: "Câmara" }), office("2020-01-01", null, { role: "Presidente" }))).toHaveLength(3);
    expect(spans(office("2020-01-01", "2021-01-01"), office("2020-06-01", "2020-05-31"), office("2020-06-01", "2020-05-31")))
      .toEqual([["2020-01-01", "2021-01-01"], ["2020-06-01", "2020-05-31"]]);
  });

  test("same start: an end before it gives way to a usable or blank one, whatever its type and year", () => {
    for (const nature of ["Inicial", "Replace", "Final", "Cessação"]) {
      for (const year of [2023, 2024, 2025]) {
        expect(inAnyOrder(same("2019-12-31", year, nature), same(null, 2024))).toEqual([["2020-01-01", null]]);
        expect(inAnyOrder(same("2019-12-31", year, nature), same("2021-01-01", 2024))).toEqual([["2020-01-01", "2021-01-01"]]);
      }
    }
    // An end on the day of the start is usable.
    expect(inAnyOrder(same("2019-12-31", 2025, "Cessação"), same("2020-01-01", 2024))).toEqual([["2020-01-01", "2020-01-01"]]);
    // The usable ones still follow the type and year rule among themselves.
    expect(inAnyOrder(same("2019-12-31", 2026, "Cessação"), same("2021-01-01", 2024, "Cessação"), same(null, 2025, "Replace"))).toEqual([["2020-01-01", "2021-01-01"]]);
  });

  test("a usable declaration joins other starts as if the impossible one were not there", () => {
    expect(inAnyOrder(first("2019-12-31", 2026, "Cessação"), first("2021-01-01", 2024), second("2022-01-01", 2025))).toEqual([["2020-01-01", "2022-01-01"]]);
    expect(inAnyOrder(first("2021-01-01", 2024), second("2020-05-31", 2026, "Cessação"), second("2022-01-01", 2025))).toEqual([["2020-01-01", "2022-01-01"]]);
  });

  test("only impossible ends for a start: one line, chosen by type and year, never joined", () => {
    expect(inAnyOrder(same("2019-12-31", 2024, "Cessação"), same("2019-12-30", 2025))).toEqual([["2020-01-01", "2019-12-31"]]);
    expect(inAnyOrder(same("2019-12-31", 2024), same("2019-12-30", 2025))).toEqual([["2020-01-01", "2019-12-30"]]);
    expect(inAnyOrder(same("2019-12-31", 2024), same("2019-12-30", 2024, "Replace"))).toEqual([["2020-01-01", "2019-12-30"]]);
    const third = office("2020-09-01", "2023-01-01", { year: 2025 });
    expect(inAnyOrder(first(null, 2024), second("2020-05-31", 2026), third)).toEqual([["2020-01-01", "2023-01-01"], ["2020-06-01", "2020-05-31"]]);
    // The same start in another body is another office.
    expect(inAnyOrder(same("2019-12-31", 2024), office("2020-01-01", null, { entity: "Câmara" }))).toEqual([["2020-01-01", null], ["2020-01-01", "2019-12-31"]]);
  });

  const NOTE = "fim declarado antes do início";

  test("an impossible period is marked in Cargos and in the chart, and has no bar", () => {
    const offices = [office("2020-01-01", "2019-12-31"), office("2021-01-01", null, { role: "Presidente" })];
    for (const declared of [offices, [...offices].reverse()]) {
      const h = holder([company("500000001", [[2024, 1]])], declared);
      const tables = holderTables(h, AXIS);
      expect(tables.offices.map((r) => [r.cells.office, r.cells.note])).toEqual([["Presidente", undefined], ["Vogal", NOTE]]);
      expect(tables.officeColumns.map((c) => c.key)).toEqual(["office", "body", "startDate", "endDate", "note"]);
      expect(marks(h).filter((m) => m.lane === "cargo").map((m) => [m.detail, m.interval === null])).toEqual([[`Vogal · Junta · ${NOTE}`, true], ["Presidente · Junta · sem data de fim", false]]);
      const [row] = overlapRows(overlapEntities(h, AXIS, UNTIL), h.eptUrl);
      expect(row!.cells).toMatchObject({ detail: `Vogal · Junta · ${NOTE}`, startDate: "2020-01-01", endDate: "2019-12-31" });
    }
    expect(holderTables(holder([], [office("2020-01-01", null)]), AXIS).officeColumns.map((c) => c.key)).toEqual(["office", "body", "startDate", "endDate"]);
  });

  test("the header office starts last; an impossible period only when there is no other office", () => {
    const latest = (...offices: OfficeOut[]) => {
      const found = [offices, [...offices].reverse()].map((declared) => latestOffice(declared)).map((s) => s && [s.role, s.start, s.end]);
      expect(found[1]).toEqual(found[0]);
      return found[0];
    };
    const impossible = office("2024-01-01", "2023-12-31");
    expect(latest(impossible, office("2020-01-01", "2021-01-01", { role: "Presidente" }))).toEqual(["Presidente", "2020-01-01", "2021-01-01"]);
    expect(latest(impossible, office(null, null, { role: "Presidente" }))).toEqual(["Presidente", null, null]);
    expect(latest(impossible, office("2022-01-01", "2021-12-31", { role: "Presidente" }))).toEqual(["Vogal", "2024-01-01", "2023-12-31"]);
    // Not the one still running.
    expect(latest(office("2020-01-01", null, { role: "Presidente" }), office("2022-01-01", "2023-01-01"))).toEqual(["Vogal", "2022-01-01", "2023-01-01"]);
    expect(latest()).toBeUndefined();
  });

  test.each<[number, string, (string | null)[]]>([
    // Also declared with an impossible end, which is not shown. EpT 1108: the other body declares only that.
    [1108, "2024-06-06", ["2024-06-05", "2025-04-14"]],
    [1853, "2024-03-04", [null]],
    [4944, "2024-02-01", [null]],
    [5113, "2024-03-26", ["2025-06-02"]],
    [5116, "2024-03-26", [null]],
    [5170, "2024-03-26", ["2024-06-13"]],
    [5182, "2024-03-26", ["2025-07-02"]],
    [5201, "2024-04-06", [null]],
    [5244, "2024-03-26", ["2025-06-03"]],
    [5289, "2024-03-26", [null]],
    [5291, "2024-03-26", ["2025-06-03"]],
    [5292, "2024-03-26", ["2025-06-02"]],
    [5293, "2024-03-26", [null]],
    [5296, "2024-03-26", [null]],
    [6429, "2024-10-08", ["2025-03-31"]],
    [6584, "2024-07-26", ["2025-10-07"]],
    // Declared only with an impossible end: kept, not joined to another start.
    [21, "2024-02-09", ["2024-02-08"]],
    [1765, "2024-02-02", ["2023-12-23"]],
    [5108, "2024-03-26", ["2024-03-25"]],
    [5130, "2024-03-26", ["2024-03-25"]],
    [5354, "2024-03-26", ["2024-03-25"]],
  ])("published impossible ends of EpT %p from %p: %p", (id, start, ends) => {
    const { offices } = load(id);
    for (const declared of [offices, [...offices].reverse()]) {
      expect(officeSpans(declared).filter((s) => s.start === start).map((s) => s.end).sort()).toEqual(ends);
    }
  });

  test.each<[number, string, string, string | null]>([
    [1853, "Chefe de Gabinete", "2024-03-04", null],
    [5113, "Deputado", "2024-03-26", "2025-06-02"],
    [4151, "Deputado", "2024-03-26", "2024-06-24"],
    [5110, "Chefe de Gabinete", "2024-04-02", "2025-06-04"],
    [21, "Presidente", "2024-02-09", "2024-02-08"],
  ])("published header of EpT %p: %s, %p to %p", (id, role, start, end) => {
    expect(latestOffice(load(id).offices)).toMatchObject({ role, start, end });
  });

  test("every published titular: one line per office and start, in any order, and no avoidable impossible header", () => {
    for (const file of readdirSync(DIR)) {
      const { holderId, offices } = load(file.slice(0, -5));
      const found = officeSpans(offices);
      const starts = found.map((s) => JSON.stringify([s.role, s.body, s.start]));
      expect([holderId, starts.length]).toEqual([holderId, new Set(starts).size]);
      expect([holderId, officeSpans([...offices].reverse())]).toEqual([holderId, found]);
      const latest = latestOffice(offices);
      expect([holderId, !!latest && isReversed(latest)]).toEqual([holderId, found.length > 0 && found.every(isReversed)]);
    }
  }, 60_000);

  test("published offices with overlaps and with a gap", () => {
    expect(officeSpans(load(5262).offices).map((s) => [s.start, s.end])).toEqual([["2023-09-15", "2024-03-26"], ["2024-05-01", "2025-06-02"]]);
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
        tableProblem({ caption: "C", empty: "E", columns: tables.officeColumns, rows: tables.offices }),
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
