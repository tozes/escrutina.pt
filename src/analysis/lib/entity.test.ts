import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { chartProblem, type ChartProps } from "./explorer.ts";
import {
  buyersChart,
  buyerTable,
  contractTable,
  discountBands,
  discountChart,
  listScope,
  partsOf,
  procedureChart,
  procedureGroup,
  procedureRows,
  procedureTypes,
  publicNif,
  sumAmounts,
  suppliedTotal,
  supplierSeries,
  yearsChart,
  yearTable,
  type EntityActivity,
  type EntityContract,
  type EntitySubject,
} from "./entity.ts";
import type { Amount } from "./explorer.ts";
import { hasCurrencyMarker } from "./person-guard.ts";
import { isPersonalNif, type SiteStats } from "./publication.ts";

const ROLLUPS = join(import.meta.dir, "../../../datasets/rollups");
const read = (path: string) => JSON.parse(readFileSync(join(ROLLUPS, path), "utf8"));
type Activity = EntityActivity & {
  supplierTop: EntityContract[];
  buyerTop: EntityContract[];
  competitorTop: EntityContract[];
  supplierNotShown: Amount;
  buyerNotShown: Amount;
};
interface Entity {
  nif: string;
  canonicalName: string | null;
  declaredNames: string[];
  politicians: { name: string }[];
  lifetime: { supplierCount: number } | null;
  activity: Activity;
}
const entities: Entity[] = readdirSync(join(ROLLUPS, "empresas")).sort().map((f) => read(`empresas/${f}`));
const byNif = new Map(entities.map((e) => [e.nif, e]));
const stats: SiteStats = read("stats.json");
const { contractYears: axis, lastContractDate: until } = stats.corpus;
const { discountBucketBounds: bounds, discountBaseline: baseline } = stats.viz;
const stamp = { sources: ["BASE"], date: stats.generatedAt.slice(0, 10), until } as const;
const pages = new Set<string>(["505120151"]);

const subjectOf = (e: Entity): EntitySubject => ({ nif: e.nif, name: e.canonicalName ?? e.declaredNames[0]!, stamp, activity: e.activity });
const subject = (nif: string) => subjectOf(byNif.get(nif)!);
const suppliers = entities.filter((e) => suppliedTotal(e.activity).count > 0);
const cents = (n: number) => Math.round(n * 100);
const sumOf = (rows: readonly { value: number }[]) => rows.reduce((n, r) => n + cents(r.value), 0) / 100;
const summary = (rows: readonly { key: string; value: number; share?: number | null }[]) => rows.map((r) => [r.key, r.value, r.share]);

describe("entity: the whole published snapshot", () => {
  test("years, procedures, buyers and lists of every supplier add up to its contracts", () => {
    expect([entities.length, suppliers.length]).toEqual([5746, 1886]);
    for (const e of suppliers) {
      const { activity, nif } = e;
      const whole = suppliedTotal(activity);
      const charts = [yearsChart(subjectOf(e), axis, until), procedureChart(subjectOf(e)), buyersChart(subjectOf(e), pages)];
      for (const chart of charts) {
        expect([nif, chart.id, chartProblem({ ...chart, scope: "organisation" } as ChartProps)]).toEqual([nif, chart.id, null]);
        const [byValue, byCount] = chart.views;
        expect([nif, chart.id, sumOf(byValue!.rows), sumOf(byCount!.rows)]).toEqual([nif, chart.id, whole.valueEUR, whole.count]);
        expect([nif, byCount!.rows.map((r) => r.key)]).toEqual([nif, byValue!.rows.map((r) => r.key)]);
      }
      const listed = sumAmounts([...activity.supplierTop.map((c) => ({ count: 1, valueEUR: c.valueEUR! })), activity.supplierNotShown]);
      expect([nif, listed]).toEqual([nif, whole]);
      const buyers = charts[2]!.views[0]!.rows.length;
      expect([nif, buyers]).toEqual([nif, Math.min(activity.distinctBuyers, 6)]);
    }
  });

  test("an entity known only to the BASE registry has no contracts here", () => {
    const registryOnly = entities.filter((e) => e.lifetime?.supplierCount && suppliedTotal(e.activity).count === 0);
    expect(registryOnly).toHaveLength(92);
    expect(registryOnly.map((e) => e.nif)).toEqual(expect.arrayContaining(["500122261", "503001490"]));
    for (const e of registryOnly) expect([e.nif, supplierSeries(e.activity, axis)]).toEqual([e.nif, null]);
  });

  test("no published row has a personal number, and an entity with one has no priced activity", () => {
    const personal = entities.filter((e) => isPersonalNif(e.nif));
    expect(personal.length).toBeGreaterThan(200);
    expect(personal.filter((e) => e.activity.perYear.length > 0).map((e) => e.nif)).toEqual([]);
    const numbers = entities.flatMap(({ activity: a }) => [...a.supplierTop, ...a.buyerTop, ...a.competitorTop].map((c) => c.otherPartyNif).concat(a.topBuyers.map((b) => b.nif ?? undefined)));
    expect(numbers.filter((n) => n && isPersonalNif(n))).toEqual([]);
  });

  test("no other party or entity name is a holder's, beside its amounts", () => {
    const holders = new Set((read("search-index.json").p as [number, string][]).map(([, name]) => name.toLocaleLowerCase("pt")));
    const named = entities.flatMap(({ activity: a, canonicalName, declaredNames }) => [
      ...(a.perYear.length ? [canonicalName, ...declaredNames] : []),
      ...[...a.supplierTop, ...a.buyerTop, ...a.competitorTop].map((c) => c.otherPartyName),
      ...a.topBuyers.map((b) => b.name),
    ]);
    expect(named.filter((n) => n && holders.has(n.toLocaleLowerCase("pt")))).toEqual([]);
    expect(entities.flatMap((e) => e.declaredNames).filter((n) => /\p{Sc}/u.test(n))).toEqual([]);
  });

  test("a discount chart for each entity with a sample, and only for those", () => {
    const drawn = entities.flatMap((e) => discountChart(subjectOf(e), bounds, baseline) ?? []);
    expect([drawn.length, drawn.filter((c) => c.extent.startsWith("1 de ")).length]).toEqual([437, 129]);
    for (const chart of drawn) {
      expect(chartProblem({ ...chart, scope: "organisation" } as ChartProps)).toBeNull();
      const { rows, sentence, columns } = chart.views[0]!;
      expect(rows.reduce((n, r) => n + r.share, 0)).toBeCloseTo(1, 9);
      expect(rows.reduce((n, r) => n + r.reference, 0)).toBeCloseTo(1, 9);
      expect(hasCurrencyMarker(sentence) || columns.some((c) => c.type === "eur")).toBe(false);
    }
  });
});

describe("entity: procedures", () => {
  const GROUPS: Record<string, string> = {
    "Ajuste Direto Regime Geral": "ajuste-direto",
    "Ajuste direto simplificado": "ajuste-direto",
    "Ajuste direto simplificado ao abrigo da Lei n.º 30/2021, de 21.05": "ajuste-direto",
    "Ajuste Direto Regime Geral ao abrigo do artigo 7º da Lei n.º 30/2021, de 21.05": "ajuste-direto",
    "Consulta Prévia": "consulta-previa",
    "Consulta Prévia Simplificada": "consulta-previa",
    "Consulta prévia ao abrigo do artigo 7º da Lei n.º 30/2021, de 21.05": "consulta-previa",
    "Concurso público": "concurso",
    "Concurso público simplificado": "concurso",
    "Concurso limitado por prévia qualificação": "concurso",
    "Concurso limitado por prévia qualificação simplificado": "concurso",
    "Ao abrigo de acordo-quadro (art.º 258.º)": "outros",
    "Ao abrigo de acordo-quadro (art.º 259.º)": "outros",
    "Contratação excluída II": "outros",
    "Setores especiais – isenção parte II": "outros",
    "Procedimento de negociação": "outros",
    "Serviços sociais e outros serviços específicos": "outros",
  };

  test("every published type has its group", () => {
    const types = new Set(entities.flatMap((e) => Object.keys(e.activity.byProcedureType)));
    expect([...types].sort()).toEqual(Object.keys(GROUPS).sort());
    for (const type of types) expect([type, procedureGroup(type)]).toEqual([type, GROUPS[type]!] as any);
  });

  test("an unknown type is drawn with the others and keeps its name in the table", () => {
    const types = { "Diálogo concorrencial": { count: 1, valueEUR: 5 }, "Pré-concurso": { count: 1, valueEUR: 4 }, "Concurso público": { count: 1, valueEUR: 1 } };
    expect(procedureRows(types, { count: 3, valueEUR: 10 }, "valor").rows.map((r) => [r.key, r.value])).toEqual([["concurso", 1], ["outros", 9]]);
    expect(procedureTypes(types).rows.map((r) => [r.cells.tipo, r.cells.grupo, r.cells.parte]))
      .toEqual([["Diálogo concorrencial", "Outros", 0.5], ["Pré-concurso", "Outros", 0.4], ["Concurso público", "Concurso", 0.1]]);
  });

  test("fixed order, and a net of zero or less keeps its row without a part", () => {
    const rows = (nif: string, at: 0 | 1) => summary(procedureChart(subject(nif)).views[at]!.rows);
    expect(rows("501082522", 0).map(([key]) => key)).toEqual(["ajuste-direto", "consulta-previa", "concurso", "outros"]);
    expect(rows("504134353", 0)).toEqual([["ajuste-direto", 277886.5, 1], ["concurso", -240000, null]]);
    expect(rows("504134353", 1)).toEqual([["ajuste-direto", 10, 10 / 11], ["concurso", 1, 1 / 11]]);
    const { views } = procedureChart(subject("511025971"));
    expect(views.map((v) => v.rows.map((r) => [r.value, r.share]))).toEqual([[[0, null]], [[1, 1]]]);
    expect(views[0]!.legend[0]!.mark).toBe("vazia");
    expect(views[0]!.sentence).not.toContain("percentagens");
    expect(rows("509720382", 0).filter(([, value]) => (value as number) < 0).map(([, , share]) => share)).toEqual([null]);
    expect(procedureChart(subject("504134353")).views.map((v) => v.sentence.includes("soma das linhas acima de zero"))).toEqual([true, false]);
  });

  test("refuses procedures that do not close the total", () => {
    const types = { "Concurso público": { count: 1, valueEUR: 5 } };
    expect(() => procedureRows(types, { count: 2, valueEUR: 5 }, "valor")).toThrow("não fecham o total");
    expect(() => procedureRows(types, { count: 1, valueEUR: 5.01 }, "contratos")).toThrow("não fecham o total");
    expect(() => procedureRows({ x: { count: 1, valueEUR: NaN } }, { count: 1, valueEUR: 5 }, "valor")).toThrow("não fecham o total");
  });

  test("parts are of the sum above zero", () => {
    expect(partsOf([3, 1, 0, -2])).toEqual([0.75, 0.25, null, null]);
    expect(partsOf([0, -1])).toEqual([null, null]);
  });
});

describe("entity: words and numbers", () => {
  test("one more buyer than the five is said in the singular", () => {
    const six = suppliers.filter((e) => e.activity.distinctBuyers === 6);
    expect(six).toHaveLength(58);
    for (const e of six) {
      const chart = buyersChart(subjectOf(e), pages);
      expect([chart.extent, chart.unit]).toEqual(["os 5 com maior valor e o restante", "um adjudicante"]);
      for (const { rows, filter, order } of chart.views) {
        expect([rows.at(-1)!.cells.adjudicante, /restantes/.test(filter + order)]).toEqual(["Outro adjudicante", false]);
      }
    }
    const many = buyersChart(subject("501082522"), pages);
    expect(many.views[1]!.rows.at(-1)!.cells.adjudicante).toBe("Outros 159 adjudicantes");
    expect(many.views.map((v) => v.sentence.includes("a escolha é feita pelo valor"))).toEqual([false, true]);
    expect(buyersChart(subject("511025971"), pages).extent).toBe("um só adjudicante");
  });

  test("one contract is one contract", () => {
    const one = subject("511025971");
    for (const { views } of [yearsChart(one, axis, until), procedureChart(one), buyersChart(one, pages)]) {
      expect(views[0]!.sentence).toStartWith("Soma do preço contratual, em euros, do 1 contrato em que");
      expect(views[1]!.sentence).toStartWith("Número de contratos, num total de 1, em que");
    }
    expect(procedureChart(one).extent).toBe("1 tipo, em 1 grupo");
    expect(yearsChart(one, axis, until).views.map((v) => v.sentence.includes("não tem barra"))).toEqual([true, false]);
  });

  test("what a capped list leaves out", () => {
    const words = ["contrato", "contratos", "de maior valor"] as const;
    const others = { one: "tem o valor de X", many: "somam X" };
    expect(listScope(1, 1, words, others)).toBe("Está listado o único contrato.");
    expect(listScope(7, 7, words, others)).toBe("Estão listados todos os 7 contratos.");
    expect(listScope(100, 101, words, others)).toBe("Estão listados os 100 contratos de maior valor, de 101. O outro tem o valor de X.");
    expect(listScope(100, 364, words, others)).toBe("Estão listados os 100 contratos de maior valor, de 364. Os outros 264 somam X.");
    expect(() => listScope(2, 1, words, others)).toThrow("mais linhas do que o total");
  });

  test("only an organisation's own number is shown", () => {
    expect(["501082522", "600037100", "103783792", "299999990", "000000000", "50108252", "", null, undefined].map(publicNif))
      .toEqual(["501082522", "600037100", null, null, null, null, null, null, null]);
  });

  test("a sole trader's number is in no row, key, link, name or file", () => {
    const person = "207487510";
    const amount = { count: 1, valueEUR: 10 };
    const activity: EntityActivity = {
      perYear: [{ year: 2020, supplier: { count: 3, valueEUR: 30 }, buyer: { count: 0, valueEUR: 0 }, competitorCount: 0 }],
      byProcedureType: { "Concurso público": { count: 3, valueEUR: 30 } },
      topBuyers: [{ ...amount, nif: person, name: "Ana" }, { ...amount, nif: null, name: "Rui" }, { ...amount, nif: "505120151", name: "Zita" }],
      distinctBuyers: 3,
      discounts: { withAnuncioCount: 1, histogram: [0, 1, 0, 0, 0, 0, 0] },
    };
    const own = { nif: person, name: "Ana", stamp, activity };
    const known = new Set([person, "505120151"]);
    const row: EntityContract = { id: 7, otherPartyNif: person, otherPartyName: "Ana" };
    const all = [
      yearsChart(own, axis, until), procedureChart(own), buyersChart(own, known), discountChart(own, bounds, baseline), buyerTable(activity, known),
      contractTable([row], "Adjudicante", known), contractTable([row], "Fornecedora", known),
    ];
    expect(JSON.stringify(all)).not.toContain(person);
    const chart = buyersChart(own, known);
    expect([chart.subject, chart.file]).toEqual(["Ana", "entidade"]);
    expect(chart.views[0]!.rows.map((r) => [r.cells.nif, r.hrefs?.adjudicante])).toEqual([[null, undefined], [null, undefined], ["505120151", "/adjudicantes/505120151/"]]);
  });
});

describe("entity: discounts", () => {
  test("bands follow the published bounds", () => {
    expect(discountBands(bounds)).toEqual(["<0%", "0–2%", "2–5%", "5–10%", "10–20%", "20–40%", "40% ou mais"]);
  });

  test("sample, weight of a contract and matched announcements", () => {
    const many = discountChart(subject("501082522"), bounds, baseline)!;
    expect(many.extent).toBe("16 de 364 contratos");
    expect(many.views[0]!.sentence).toContain("nos 16 contratos em que a entidade Universidade Católica Portuguesa é fornecedora");
    expect(many.views[0]!.sentence).toContain("Cada contrato pesa 6,3%.");
    expect(many.views[0]!.rows.map((r) => r.value)).toEqual([0, 5, 2, 2, 2, 1, 4]);
    expect(many.views[0]!.sentence).not.toContain("Com preço base publicado");
    const one = subject("500032335");
    expect(discountChart(one, bounds, baseline)!.views[0]!.sentence).toContain("no único contrato em que");
    const more = { ...one, activity: { ...one.activity, discounts: { ...one.activity.discounts, withAnuncioCount: 3 } } };
    expect(discountChart(more, bounds, baseline)!.views[0]!.sentence).toContain("Com preço base publicado há 3 contratos.");
  });

  test("no sample, no chart; bands that do not match are refused", () => {
    const one = subject("500032335");
    const withHistogram = (histogram?: number[]) => ({ ...one, activity: { ...one.activity, discounts: { withAnuncioCount: 0, ...(histogram && { histogram }) } } });
    expect(discountChart(withHistogram(), bounds, baseline)).toBeNull();
    expect(discountChart(withHistogram([0, 0, 0, 0, 0, 0, 0]), bounds, baseline)).toBeNull();
    expect(() => discountChart(withHistogram([1]), bounds, baseline)).toThrow("escalões");
    expect(() => discountChart(one, bounds, bounds.map(() => 0).concat(0))).toThrow("escalões");
  });
});

describe("entity: lists", () => {
  test("a contract without a signing date has an empty date", () => {
    const undated = entities.filter((e) => e.activity.supplierTop.some((c) => !c.date));
    expect(undated).toHaveLength(171);
    const list = byNif.get("500008191")!.activity.supplierTop;
    const { rows } = contractTable(list, "Adjudicante", pages);
    expect(rows.map((r) => r.cells.data)).toEqual(list.map((c) => c.date ?? null));
    expect(rows.filter((r) => r.cells.data === null).length).toBeGreaterThan(0);
    expect(rows[0]!.hrefs!.id).toBe(`https://www.base.gov.pt/Base4/pt/detalhe/?type=contratos&id=${list[0]!.id}`);
  });

  test("amended price and discount have a column only when there is one", () => {
    const keys = (list: EntityContract[]) => contractTable(list, "Fornecedora", pages).columns.map((c) => c.key).slice(7);
    expect(keys([{ id: 1 }])).toEqual([]);
    expect(keys([{ id: 1 }, { id: 2, valueAmendedEUR: 0, discountPct: 0 }])).toEqual(["modificado_eur", "desconto"]);
  });

  test("contracts at zero euros still have their year; none at all has no series", () => {
    const zero = supplierSeries(byNif.get("511025971")!.activity, axis)!;
    expect([zero.from, zero.to, zero.counts.length, zero.counts.reduce((a, b) => a + b, 0)]).toEqual([2012, 2026, 15, 1]);
    expect(supplierSeries(byNif.get("500122261")!.activity, axis)).toBeNull();
    // Only a competitor in those years.
    const idle = { count: 0, valueEUR: 0 };
    expect(supplierSeries({ perYear: [{ year: 2020, supplier: idle, buyer: idle, competitorCount: 4 }] }, axis)).toBeNull();
    expect(() => supplierSeries({ perYear: [{ year: 2011, supplier: { count: 1, valueEUR: 1 }, buyer: idle, competitorCount: 0 }] }, axis)).toThrow("fora do intervalo");
  });

  test("the year table has a column for each role the entity had", () => {
    const keys = (nif: string) => yearTable(byNif.get(nif)!.activity).columns.map((c) => c.key);
    expect(keys("500032335")).toEqual(["ano", "contratos", "valor_eur", "adjudicante", "adjudicante_eur", "concorrente"]);
    expect(keys("511025971").slice(0, 3)).toEqual(["ano", "contratos", "valor_eur"]);
    expect(yearTable(byNif.get("504134353")!.activity).rows.find((r) => r.cells.ano === "2015")!.cells.valor_eur).toBe(-240000);
  });
});
