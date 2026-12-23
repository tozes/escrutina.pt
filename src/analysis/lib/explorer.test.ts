import { describe, expect, test } from "bun:test";
import company from "../../../datasets/rollups/empresas/501082522.json";
import { chartCsv, chartProblem, shareRows, yearRows, type ChartProps, type ChartView, type Part } from "./explorer.ts";
import { field } from "./person-guard.ts";

const stamp = { sources: ["BASE"], date: "2026-12-16", until: "2026-12-05" } as const;
const supplied = company.activity.perYear.map((y) => ({ year: y.year, ...y.supplier }));
const buyers = company.activity.topBuyers as Part[];
const whole = {
  count: supplied.reduce((n, y) => n + y.count, 0),
  valueEUR: supplied.reduce((n, y) => n + y.valueEUR, 0),
  distinct: company.activity.distinctBuyers,
};
const noun = { key: "adjudicante", label: "Adjudicante", rest: (n: number) => `Outros ${n}` };
const part = (nif: string, name: string, count: number, valueEUR: number): Part => ({ nif, name, count, valueEUR });

describe("chart rows: years", () => {
  const series = [{ year: 2024, count: 2, valueEUR: 10.55 }, { year: 2026, count: 1, valueEUR: 0 }];

  test("every year of the range is a row and a gap is a zero", () => {
    const { rows, columns } = yearRows(series, [2023, 2026], "contratos", "2026-12-05");
    expect(rows.map((r) => [r.key, r.value, r.partial])).toEqual([["2023", 0, false], ["2024", 2, false], ["2025", 0, false], ["2026", 1, true]]);
    expect(rows[3]!.cells).toEqual({ ano: "2026", contratos: 1, periodo: "incompleto" });
    expect(columns.map((c) => c.key)).toEqual(["ano", "contratos", "periodo"]);
    expect(yearRows(series, [2023, 2026], "valor", "2026-12-05").rows[1]!.cells.valor_eur).toBe(10.55);
  });

  test("a year is complete only once the data reaches its last day", () => {
    const partial = (until: string) => yearRows(series, [2024, 2026], "valor", until).rows.filter((r) => r.partial).map((r) => r.key);
    expect(partial("2026-12-31")).toEqual([]);
    expect(partial("2026-12-30")).toEqual(["2026"]);
    expect(partial("2025-06-30")).toEqual(["2025", "2026"]);
  });

  test("refuses what it would have to guess", () => {
    const run = (over: object, range: [number, number] = [2024, 2026], until = "2026-12-05") => () =>
      yearRows([{ year: 2024, count: 1, valueEUR: 1, ...over }], range, "valor", until);
    expect(run({})).not.toThrow();
    expect(run({ year: 2011 })).toThrow("fora do intervalo");
    expect(run({ year: NaN })).toThrow("fora do intervalo");
    for (const valueEUR of [NaN, Infinity, -1, "5"]) expect(run({ valueEUR })).toThrow("valor inválido");
    for (const count of [1.5, -1, null]) expect(run({ count })).toThrow("contagem inválida");
    expect(run({}, [2026, 2024])).toThrow("anos inválidos");
    for (const until of ["", "2026", "2026-02-30"]) expect(run({}, [2024, 2026], until)).toThrow("data dos dados inválida");
    expect(() => yearRows([series[0]!, series[0]!], [2024, 2026], "valor", "2026-12-05")).toThrow("ano repetido");
  });
});

describe("chart rows: shares", () => {
  test("published buyers: five by value and the remainder close the whole", () => {
    const byValue = shareRows(buyers, whole, "valor", noun).rows;
    const byCount = shareRows(buyers, whole, "contratos", noun).rows;
    expect(byValue.map((r) => r.key)).toEqual([...buyers.slice(0, 5).map((b) => b.nif), "outros"]);
    expect(byCount.map((r) => r.key)).toEqual(byValue.map((r) => r.key));
    expect(byCount.slice(0, 5).map((r) => r.value)).toEqual(buyers.slice(0, 5).map((b) => b.count));
    expect(byValue.at(-1)!.cells).toMatchObject({ adjudicante: `Outros ${whole.distinct - 5}`, nif: null });
    for (const [rows, total] of [[byValue, whole.valueEUR], [byCount, whole.count]] as const) {
      expect(rows.reduce((n, r) => n + r.value, 0)).toBeCloseTo(total, 2);
      expect(rows.reduce((n, r) => n + r.share!, 0)).toBeCloseTo(1, 9);
    }
  });

  test("ratios are not rounded: 1/364 is not 2/364", () => {
    const parts = [part("500000001", "A", 1, 9), part("500000002", "B", 2, 8)];
    const { rows } = shareRows(parts, { count: 364, valueEUR: 100, distinct: 9 }, "contratos", noun);
    expect(rows.map((r) => r.share)).toEqual([1 / 364, 2 / 364, 361 / 364]);
  });

  test("the remainder is exact to the cent and absent when nobody is left", () => {
    const parts = [part("500000001", "A", 1, 0.1), part("500000002", "B", 1, 0.2)];
    const rows = (distinct: number, valueEUR: number, count = 2) => shareRows(parts, { count, valueEUR, distinct }, "valor", noun).rows;
    expect(rows(3, 0.6).at(-1)).toMatchObject({ key: "outros", value: 0.3, rest: true });
    expect(rows(2, 0.3).map((r) => r.key)).toEqual(["500000002", "500000001"]);
    expect(() => rows(2, 0.31)).toThrow("não fecham o total");
    expect(() => rows(3, 0.29)).toThrow("passam o total");
    expect(() => rows(1, 0.3)).toThrow("total de nomes inválido");
  });

  test("ties go by name, then number, whatever the order received", () => {
    const parts = [part("500000003", "Évora", 1, 5), part("500000002", "Faro", 1, 5), part("500000001", "Faro", 1, 5)];
    for (const given of [parts, [...parts].reverse()]) {
      expect(shareRows(given, { count: 3, valueEUR: 15, distinct: 3 }, "valor", noun).rows.map((r) => r.key))
        .toEqual(["500000003", "500000001", "500000002"]);
    }
  });

  test("a whole of zero has no shares, not invented ones", () => {
    const parts = [part("500000001", "A", 1, 0)];
    expect(shareRows(parts, { count: 1, valueEUR: 0, distinct: 1 }, "valor", noun).rows[0]!.share).toBeNull();
    expect(shareRows(parts, { count: 1, valueEUR: 0, distinct: 1 }, "contratos", noun).rows[0]!.share).toBe(1);
  });
});

const text = { sentence: "Contratos da entidade.", filter: "Nenhum.", order: "Por ano", legend: [{ mark: "serie", label: "contratos" }] } as const;
const frame = { id: "anos", title: "Contratos por ano", extent: "2012–2026", subject: "Entidade", stamp, file: "entidade-1", unit: "um ano" } as const;
const open: ChartProps = {
  ...frame,
  scope: "organisation",
  views: (["valor", "contratos"] as const).map((measure) => ({ ...text, measure, ...yearRows([{ year: 2024, count: 3, valueEUR: 7.5 }], [2024, 2026], measure, stamp.until) })),
};

describe("design system: chart frame", () => {
  const problem = (over: object) => chartProblem({ ...open, ...over } as ChartProps);
  const view = (over: object) => problem({ views: [{ ...open.views[0], ...over }] });

  test("needs a source, a real date and its words", () => {
    expect(problem({})).toBeNull();
    for (const bad of [undefined, { ...stamp, sources: [] }, { ...stamp, sources: [" "] }]) expect(problem({ stamp: bad })).toMatch("fonte");
    for (const date of ["", "ontem", "2026-02-30"]) expect(problem({ stamp: { ...stamp, date } })).toBe("data dos dados inválida");
    for (const key of ["title", "extent", "subject", "unit"]) expect(problem({ [key]: " \u00a0" })).toBe("texto em falta");
    for (const key of ["sentence", "filter", "order"]) expect(view({ [key]: "" })).toBe("texto em falta");
    for (const bad of [{ id: "" }, { id: "g anos" }, { file: "../x" }, { group: "" }]) expect(problem(bad)).toBe("nome inválido");
  });

  test("needs keyed rows, columns, two named measures and known marks", () => {
    const rows = open.views[0]!.rows;
    expect(view({ rows: [] })).toBe("sem linhas");
    expect(view({ rows: [rows[0], rows[0]] })).toBe("linhas sem chave própria");
    expect(view({ columns: [] })).toBe("colunas inválidas");
    expect(view({ legend: [] })).toBe("legenda inválida");
    expect(view({ legend: [{ mark: "accent", label: "x" }] })).toBe("legenda inválida");
    expect(problem({ views: [] })).toBe("sem linhas");
    expect(problem({ views: [open.views[0], open.views[0]] })).toBe("medidas inválidas");
    expect(problem({ views: [open.views[0], { ...open.views[1], measure: undefined }] })).toBe("medidas inválidas");
  });

  test.each(["person", "case", "declaration"] as const)("%s: a chart takes counts and refuses money", (scope) => {
    const rows = [{ key: "2024", cells: { year: "2024", contracts: 3 } }];
    const safe = { ...frame, scope, views: [{ ...text, columns: [field("year"), field("contracts")], rows }] };
    const check = (over: object, inView: object = {}) => chartProblem({ ...safe, ...over, views: [{ ...safe.views[0], ...inView }] } as ChartProps);
    expect(check({})).toBeNull();
    expect(check({ title: "Total em euros" })).toBe("marca de moeda");
    expect(check({}, { sentence: "Total: 5 €" })).toBe("marca de moeda");
    expect(check({}, { legend: [{ mark: "serie", label: "12 EUR" }] })).toBe("marca de moeda");
    expect(check({}, { columns: [{ key: "valor_eur", label: "Valor", type: "eur" }] })).toBe("campo fora do vocabulário");
    expect(check({}, { rows: [{ key: "2024", cells: { year: "2024", contracts: 3.5 } }] })).toBe("contagem inválida");
    expect(check({}, { measure: "valor" })).toBe("medida num gráfico com pessoas");
  });

  // `bun run typecheck` fails if any of these starts to compile.
  test("the prop types refuse the same mistakes", () => {
    const { stamp: _, ...undated } = { ...frame, scope: "organisation" as const, views: [] };
    const wrong = [
      // @ts-expect-error a chart without a source and date
      undated satisfies ChartProps,
      // @ts-expect-error a mark that is not in the kit
      { ...frame, scope: "organisation", views: [{ ...text, columns: [], rows: [], legend: [{ mark: "accent", label: "x" }] }] } satisfies ChartProps,
      // @ts-expect-error an amount on a person's chart
      { ...frame, scope: "person", views: [{ ...text, columns: [{ key: "valor_eur", label: "Valor", type: "eur" }], rows: [] }] } satisfies ChartProps,
    ];
    expect(wrong).toHaveLength(3);
  });
});

describe("chart rows: CSV", () => {
  const file = (cells: Record<string, string | number | null>) =>
    chartCsv({ ...text, columns: Object.keys(cells).map((key) => ({ key, label: key, type: "text" })), rows: [{ key: "a", cells }] } as ChartView, stamp);

  test("one line per row, unrounded, with source and dates", () => {
    const rows = yearRows([{ year: 2025, count: 3, valueEUR: 551984.97 }], [2025, 2026], "valor", stamp.until);
    expect(chartCsv({ ...text, ...rows }, stamp).split("\r\n")).toEqual([
      "ano,valor_eur,periodo,fonte,data_dos_dados,contratos_ate",
      "2025,551984.97,completo,Portal BASE,2026-12-16,2026-12-05",
      "2026,0,incompleto,Portal BASE,2026-12-16,2026-12-05",
      "",
    ]);
  });

  test("quotes delimiters, quotes and line breaks, and disarms formulas", () => {
    expect(file({ a: 'Obras, "SA"', b: "duas\nlinhas", c: null, d: 0 }).split("\r\n")[1])
      .toBe('"Obras, ""SA""","duas\nlinhas",,0,Portal BASE,2026-12-16,2026-12-05');
    expect(file({ a: "=1+1", b: "@x", c: -5 })).toContain("\r\n'=1+1,'@x,-5,");
  });
});
