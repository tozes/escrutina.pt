import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { caseSummary, caseText, isSafePassage, omissionNotice, OMITTED, safeText, type CaseSource } from "./case-summary.ts";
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

  test.each(["o dobro do anterior", "o preço de base", "0,8 % abaixo do tecto", "no valor de 5 mil", "merece escrutínio", "49% do volume"])("%p is not shown", (text) => {
    expect(isSafePassage(text)).toBe(false);
  });
  test.each(["Maior contrato individual da empresa", "um volume especial de contratos", "Mercado de Valores Mobiliários", "Secretário de Estado do Orçamento", "maioritariamente concursos", "50% de participação social", "Termina mandato autárquico"])("%p is shown", (text) => {
    expect(isSafePassage(text)).toBe(true);
  });

  test("a sentence that points at what was cut goes with it", () => {
    for (const next of ["Este enquadramento é relevante.", "Nesse período mudou.", "O objeto destes contratos é igual."]) {
      expect(safeText(`Foi vogal. Ganhou 5 €. ${next} Saiu em 2024.`)).toBe(`Foi vogal. ${OMITTED} Saiu em 2024.`);
      expect(safeText(`Foi vogal. ${next}`)).toBe(`Foi vogal. ${next}`);
    }
    expect(safeText("Ganhou 5 €. A empresa está em Ovar.")).toBe(`${OMITTED} A empresa está em Ovar.`);
  });

  test("a paragraph or a note left out whole leaves its mark", () => {
    const [first] = published;
    const contractId = first!.contracts.supplier[0]!.contractId;
    const text = caseText({ ...first!, editorial: { narrative: "Foi vogal.\n\nGanhou 5 €.\n\nSaiu.", notableContracts: [{ contractId, annotation: "Por 5 €." }] } });
    expect(text.narrative).toEqual(["Foi vogal.", OMITTED, "Saiu."]);
    expect(text.notes.map((n) => n.text)).toEqual([OMITTED]);
    expect(text.omitted).toEqual({ passages: true, dates: false, questions: false });
  });

  test("the notice names what is left out, and only that", () => {
    const none = { passages: false, dates: false, questions: false };
    expect(omissionNotice(none)).toBeNull();
    const all = omissionNotice({ passages: true, dates: true, questions: true })!;
    for (const said of ["montantes ou preços", "juízo", OMITTED, "algumas datas da cronologia e algumas perguntas"]) expect(all).toContain(said);
    expect(omissionNotice({ ...none, passages: true })).not.toMatch(/datas|perguntas/);
    const dates = omissionNotice({ ...none, dates: true })!;
    expect([dates.includes("algumas datas"), dates.includes("perguntas"), dates.includes(OMITTED)]).toEqual([true, false, false]);
  });

  test("published cases: what is cut, and what stays", () => {
    const [alvaiazere, territorio] = published.map(caseText);
    expect([alvaiazere!.omitted, territorio!.omitted]).toEqual([{ passages: true, dates: true, questions: true }, { passages: true, dates: true, questions: false }]);
    expect(alvaiazere!.narrative.slice(2)).toEqual([OMITTED, OMITTED]);
    expect(territorio!.narrative.slice(2, 4)).toEqual([OMITTED, OMITTED]);
    expect(alvaiazere!.notes[0]!.text).toStartWith(`${OMITTED} Maior contrato individual da Odraude em 15 anos, adjudicado`);
    expect(territorio!.notes[0]!.text).toBe(`Maior contrato individual. ${OMITTED}`);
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
  });
});
