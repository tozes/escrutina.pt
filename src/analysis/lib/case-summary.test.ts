import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { caseSummary, caseText, isSafePassage, OMITTED, safeText, type CaseSource } from "./case-summary.ts";
import { hasCurrencyMarker } from "./person-guard.ts";

const DIR = join(import.meta.dir, "../../../findings");
const cases = readdirSync(DIR).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(DIR, f), "utf8")) as CaseSource);
const published = cases.filter((c) => c.status === "published");

describe("case summary", () => {
  test("leaves out whole sentences about money and marks each run once", () => {
    expect(safeText("Foi presidente. Ganhou 5 €. Vale o dobro. Regressou em 2024.")).toBe(`Foi presidente. ${OMITTED} Regressou em 2024.`);
    expect(safeText("O Dr. Silva da Lda. Beta foi vogal.")).toBe("O Dr. Silva da Lda. Beta foi vogal.");
    for (const none of ["Total: 5 €.", "", null, undefined]) expect(safeText(none)).toBeNull();
  });

  test.each(["O maior contrato da empresa", "0,8 % abaixo do tecto", "no valor de 5 mil", "merece escrutínio", "49% do volume"])("%p is not shown", (text) => {
    expect(isSafePassage(text)).toBe(false);
  });
  test.each(["maioritariamente concursos", "50% de participação social", "Termina mandato autárquico"])("%p is shown", (text) => {
    expect(isSafePassage(text)).toBe(true);
  });

  test("a title about money gives way to the two names", () => {
    const [first] = published;
    const titled = (title: string) => caseSummary({ ...first!, editorial: { title } }).title;
    expect(titled("Uma construtora")).toBe("Uma construtora");
    expect(titled("A empresa dos 5 milhões de euros")).toBe(`${first!.politico.name} e ${first!.company.entidade!.canonicalName}`);
  });

  test("no case, published or not, says an amount", () => {
    expect(published).toHaveLength(2);
    for (const c of cases) {
      const said = JSON.stringify([caseSummary(c), caseText(c)]);
      expect([c.findingId, hasCurrencyMarker(said), /valor|contractValue/i.test(said)]).toEqual([c.findingId, false, false]);
    }
    expect(published.every((c) => hasCurrencyMarker(JSON.stringify(c.editorial)))).toBe(true);
  });

  test("counts the cited rows, and says when BASE numbers repeat", () => {
    const facts = published.map(caseSummary).map((s) => [s.contracts, s.uniqueContracts, s.buyers, s.years, s.extractedDate, s.reviewedDate]);
    expect(facts).toEqual([[145, 145, 36, [2012, 2026], "2026-05-03", "2026-04-23"], [124, 123, 59, [2016, 2026], "2026-04-23", "2026-04-26"]]);
    for (const c of published) expect(caseText(c).omitted).toBe(true);
  });
});
