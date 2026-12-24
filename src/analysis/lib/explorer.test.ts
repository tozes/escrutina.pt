import { describe, expect, test } from "bun:test";
import company from "../../../datasets/rollups/empresas/501082522.json";
import corrected from "../../../datasets/rollups/empresas/504134353.json";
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
    for (const valueEUR of [NaN, Infinity, -Infinity, null, "5"]) expect(run({ valueEUR })).toThrow("valor inválido");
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
    expect(() => rows(2, 0.29)).toThrow("não fecham o total");
    expect(() => shareRows(parts, { count: 1, valueEUR: 0.3, distinct: 3 }, "contratos", noun)).toThrow("passam o total");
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

describe("chart rows: corrections below zero", () => {
  const yearly = corrected.activity.perYear.map((y) => ({ year: y.year, ...y.supplier }));
  const net = {
    count: yearly.reduce((n, y) => n + y.count, 0),
    valueEUR: yearly.reduce((n, y) => n + y.valueEUR, 0),
    distinct: corrected.activity.distinctBuyers,
  };
  const summary = (rows: ReturnType<typeof shareRows>["rows"]) => rows.map((r) => [r.key, r.value, r.share]);

  test("published entity 504134353: a year keeps its net value", () => {
    const { rows } = yearRows(yearly, [2012, 2026], "valor", stamp.until);
    expect(rows.find((r) => r.key === "2015")).toMatchObject({ value: -240000, cells: { valor_eur: -240000 } });
    expect(rows.reduce((n, r) => n + r.value, 0)).toBe(37886.5);
    expect(yearRows(yearly, [2012, 2026], "contratos", stamp.until).rows.find((r) => r.key === "2015")!.value).toBe(1);
  });

  test("published entity 504134353: shares are of the positive buyers, the other keeps its row", () => {
    const { rows } = shareRows(corrected.activity.topBuyers, net, "valor", noun);
    expect(summary(rows)).toEqual([
      ["505120151", 180000, 180000 / 228375],
      ["600078299", 48375, 48375 / 228375],
      ["501157280", -190488.5, null],
    ]);
    expect(rows.reduce((n, r) => n + r.value, 0)).toBe(net.valueEUR);
    expect(chartCsv({ ...text, ...shareRows(corrected.activity.topBuyers, net, "valor", noun) }, stamp)).toContain(",501157280,-190488.5,,");
    // Its contracts are still contracts: by count, every buyer has a bar.
    expect(summary(shareRows(corrected.activity.topBuyers, net, "contratos", noun).rows))
      .toEqual([["505120151", 5, 5 / 11], ["600078299", 1, 1 / 11], ["501157280", 5, 5 / 11]]);
  });

  test("an entity with nothing above zero has no shares", () => {
    const parts = [part("500000001", "A", 1, -5), part("500000002", "B", 1, -0.5), part("500000003", "C", 1, 0)];
    const { rows } = shareRows(parts, { count: 3, valueEUR: -5.5, distinct: 3 }, "valor", noun);
    expect(summary(rows)).toEqual([
      ["500000003", 0, null], ["500000002", -0.5, null], ["500000001", -5, null],
    ]);
  });

  test("the others keep one row with their joint net, whatever its sign", () => {
    const parts = [60, 50, 40, 30, 20, 10, -1].map((v, i) => part(`50000000${i}`, `N${i}`, 1, v));
    const rest = (distinct: number, valueEUR: number) => {
      const { rows } = shareRows(parts, { count: distinct, valueEUR, distinct }, "valor", noun);
      expect(rows.slice(0, 5).map((r) => r.key)).toEqual(parts.slice(0, 5).map((p) => p.nif));
      return rows.slice(5).map((r) => [r.cells.adjudicante, r.value, r.share]);
    };
    // The sixth and the negative one; with two not given that add 5, lose 4, cancel them or pass them.
    expect(rest(7, 209)).toEqual([["Outros 2", 9, 9 / 209]]);
    expect(rest(9, 214)).toEqual([["Outros 4", 14, 14 / 214]]);
    expect(rest(9, 205)).toEqual([["Outros 4", 5, 5 / 205]]);
    expect(rest(9, 200)).toEqual([["Outros 4", 0, null]]);
    expect(rest(9, 190)).toEqual([["Outros 4", -10, null]]);
  });

  test("13 buyers, 10 given, 2 above zero: five and the other 8, in both measures", () => {
    const parts = Array.from({ length: 10 }, (_, i) => part(`50000000${i}`, `N${i}`, 1, i < 2 ? 100 : 0));
    const five = parts.slice(0, 5).map((p) => p.nif);
    for (const measure of ["valor", "contratos"] as const) {
      const { rows } = shareRows(parts, { count: 13, valueEUR: 200, distinct: 13 }, measure, noun);
      expect(rows.map((r) => r.key)).toEqual([...five, "outros"]);
      expect(rows[5]).toMatchObject(measure === "valor" ? { value: 0, share: null } : { value: 8, share: 8 / 13 });
      expect(rows[5]!.cells.adjudicante).toBe("Outros 8");
    }
  });

  test("the legend names only what the rows draw", () => {
    const labels = (values: number[], distinct: number, valueEUR: number, measure: "valor" | "contratos" = "valor") =>
      shareRows(values.map((v, i) => part(`50000000${i}`, `N${i}`, 1, v)), { count: distinct, valueEUR, distinct }, measure, noun)
        .legend.map((l) => l.label);
    const [own, rest, one, none] = ["parte do valor", "restantes, em conjunto", "o restante", "sem barra: zero ou menos"] as const;
    expect(labels([5, 4], 2, 9)).toEqual([own]);
    expect(labels([5, 4], 4, 10)).toEqual([own, rest]);
    expect(labels([5, 4], 3, 10)).toEqual([own, one]);
    expect(labels([5, -4], 2, 1)).toEqual([own, none]);
    expect(labels([5, 4], 3, 9)).toEqual([own, one, none]);
    expect(labels([0], 1, 0)).toEqual([none]);
    expect(labels([0], 1, 0, "contratos")).toEqual(["parte dos contratos"]);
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

  test("parts are the first rows of the whole, each one longer, without measures", () => {
    const keyed = ["a", "b", "c"].map((key) => ({ key, cells: { entity: key } }));
    const part = (portion: string | undefined, rows: typeof keyed, over: object = {}) => ({ ...text, portion, columns: [field("entity")], rows, ...over });
    const check = (...views: object[]) => chartProblem({ ...frame, scope: "person", views } as unknown as ChartProps);
    expect(check(part("1", keyed.slice(0, 1)), part("todas", keyed))).toBeNull();
    for (const views of [
      [part("1", keyed.slice(1, 2)), part("todas", keyed)],
      [part("3", keyed), part("todas", keyed)],
      [part("1", keyed.slice(0, 1)), part("1", keyed)],
      [part(undefined, keyed.slice(0, 1)), part("todas", keyed)],
      [part("a b", keyed.slice(0, 1)), part("todas", keyed)],
      [part("1", keyed.slice(0, 1), { measure: "valor" }), part("todas", keyed)],
    ]) expect(check(...views)).toBe("partes inválidas");
    expect(check(part("1", keyed.slice(0, 1), { extent: " " }), part("todas", keyed))).toBe("texto em falta");
    expect(check(part("1", keyed.slice(0, 1), { extent: "5 €" }), part("todas", keyed))).toBe("marca de moeda");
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
