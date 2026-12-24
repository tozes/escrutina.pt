import { describe, expect, test } from "bun:test";
import published from "../../../datasets/rollups/search-index.json";
import {
  FIELDS,
  assertDataTable,
  assertNote,
  assertStatPanel,
  factProblem,
  field,
  isDataDate,
  linkLabel,
  projectCaseFacts,
  stampProblem,
  tableProblem,
  textProblem,
  type DataTableProps,
  type FieldKey,
  type ProtectedFact,
  type ProtectedField,
  type StatPanelProps,
} from "./person-guard.ts";

const stamp = { sources: ["EpT", "BASE"], date: "2026-12-16", until: "2026-12-05" } as const;
const SCOPES = ["person", "case", "declaration"] as const;
const SIGNED = ["EUR-5", "EUR\u22125", "USD+100", "EUR－５"];

/** The same text through each protected component. */
const throughComponents = (scope: (typeof SCOPES)[number], text: string) => [
  () => assertNote({ scope, text }),
  () => assertStatPanel({ scope, stamp, items: [{ ...field("holder"), value: text }] }),
  () => assertDataTable({ id: "t", caption: "C", empty: "E", stamp, scope, columns: [field("entity")], rows: [{ cells: { entity: text } }] }),
];

describe("design system: money guard on text", () => {
  test.each([
    "Total: 5 €", "$100", "£5", "¥", "₿ 1", "Total: ＄5",
    "12 ARS", "USD 1 000", "1 000 CHF", "100 EUR", "100eur", "EUR100", "1.234,50 usd", "Chf 5", "valor em gbp 5",
    "12\u00a0ARS", "USD\u202f1\u202f000", "EUR \u22125", "EUR 10M", "１２ ＡＲＳ",
    "EUR-5", "EUR\u22125", "USD+100", "EUR－５", "USD＋１００", "eur-5M", "EUR +5", "Total (12 ARS)", "٣ EUR",
    "euro", "Euros", "EUROS", "(euros)", "10 m€", "10 M€", "3 mil €", "mil\u00a0€", "3\u202fmil\u202f€",
    "EUR\u00a0100", "euros—brutos", "euros\u2212brutos",
  ])("refuses the marker in %p", (text) => {
    expect(textProblem(text)).toBe("marca de moeda");
  });

  test.each([
    "eurodeputado", "Eurodeputada", "centro", "central", "percentagem", "Neuro", "europeu", "Usdeira",
    "Presidente da Câmara Municipal", "Assembleia da República - XVII Legislatura",
    "Lei n.º 52/2019", "não mede influência nem causa",
  ])("lets the ordinary words %p through", (text) => {
    expect(textProblem(text)).toBeNull();
  });

  test.each([
    "ARS Norte", "All2BC", "António Bob Moura Santos", "SIC", "EUR", "usd", "Chf", "valor em gbp",
    "2 Arsenais", "Barsa 12", "Bób 2", "Top, 10 vogais", "B2 All", "1.º Bob",
  ])("takes a currency code away from a number as a word: %p", (text) => {
    expect(textProblem(text)).toBeNull();
  });

  test("no published name or office is refused for a currency code", () => {
    const { p, e, b } = published as unknown as Record<"p" | "e" | "b", unknown[][]>;
    const texts = [...p.flatMap((t) => [t[1], t[2]]), ...[...e, ...b].map((t) => t[1])].filter((t) => t !== null);
    expect(texts.length).toBeGreaterThan(10_000);
    expect(texts.filter((t) => textProblem(t) === "marca de moeda")).toEqual([]);
  });

  test.each(["690 000", "690\u00a0000", "1.234,50", "12%", "−5", "(45)", "2012–2026", "٣", "½"])(
    "refuses the bare figure %p",
    (text) => expect(textProblem(text)).toBe("algarismos sem tipo"),
  );

  test("leaves unmarked prose and written-out currencies to reviewers", () => {
    expect(textProblem("Total pago: 690 000")).toBeNull();
    expect(textProblem("dez mil libras")).toBeNull();
  });

  test("checks nested text leaf by leaf, and refuses what is not text", () => {
    expect(textProblem(["Deputado", ["XVII Legislatura", ["12 EUR"]]])).toBe("marca de moeda");
    expect(textProblem(["Total", ["690 000"]])).toBe("algarismos sem tipo");
    expect(textProblem(["Deputado", ["XVII Legislatura"]])).toBeNull();
    for (const bad of ["", " \u00a0", [], ["ok", ""], null, undefined, 5, {}, "a\0b"]) {
      expect(textProblem(bad)).not.toBeNull();
    }
  });
});

describe("design system: closed vocabulary", () => {
  const values: Record<string, unknown> = {
    count: 0, date: "2026", identifier: "501082522", name: "Ana", office: "Vogal",
    link: "Gestão", source: "Portal BASE", note: "Contagem",
    lane: "Ligação declarada", series: { from: 2024, to: 2026, counts: [3, 0, 1] },
  };

  test("every known field is accepted as published, and no label carries a marker", () => {
    for (const key of Object.keys(FIELDS) as FieldKey[]) {
      const known = field(key);
      const value = known.kind === "identifier" && key !== "nif" ? "5204" : values[known.kind];
      expect([key, factProblem({ ...known, value })]).toEqual([key, null]);
      expect(textProblem(known.label)).toBeNull();
    }
  });

  test("key, kind and label must match as one", () => {
    const value = 3;
    const contracts = field("contracts");
    expect(factProblem({ ...contracts, value })).toBeNull();
    expect(factProblem({ ...contracts, label: "Titulares", value })).toBe("campo fora do vocabulário");
    expect(factProblem({ ...contracts, kind: "date", value: "2026" })).toBe("campo fora do vocabulário");
    expect(factProblem({ ...contracts, key: "holders", value })).toBe("campo fora do vocabulário");
    expect(factProblem({ key: "total", kind: "count", label: "Total", value })).toBe("campo fora do vocabulário");
    expect(factProblem({ key: "toString", kind: "count", label: "Total", value })).toBe("campo fora do vocabulário");
    expect(factProblem({ ...contracts, label: "Contratos (€)", value })).toBe("marca de moeda");
  });

  test("figures are whole, countable and typed", () => {
    for (const value of [0, 1, 157289]) expect(factProblem({ ...field("contracts"), value })).toBeNull();
    for (const value of [-1, 1.5, NaN, Infinity, "3", null, undefined, 2 ** 60]) {
      expect(factProblem({ ...field("contracts"), value })).toBe("contagem inválida");
    }
  });

  test("a series has one count for each of its years", () => {
    const check = (value: unknown) => factProblem({ ...field("yearly"), value });
    expect(check({ from: 2025, to: 2026, counts: [1, 2] })).toBeNull();
    for (const counts of [[1], [1, 2, 3]]) expect(check({ from: 2025, to: 2026, counts })).toBe("período inválido");
    for (const counts of [[1, -2], [1, 2.5], [1, "2"], "12"]) expect(check({ from: 2025, to: 2026, counts })).toBe("contagem inválida");
    expect(check({ from: 2025, to: 2026, counts: [1, 2], valueEUR: 5 })).toBe("campo desconhecido");
    expect(factProblem({ ...field("lane"), value: "Suspeita" })).toBe("faixa desconhecida");
  });

  test("a published name may have a code or the word beside a number, not an amount", () => {
    for (const key of ["entity", "holder", "body"] as const) {
      const check = (value: string) => factProblem({ ...field(key), value });
      for (const name of ["ASSOCIAÇÃO ALL 4 INTEGRITY", "Euro360"]) expect(check(name)).toBeNull();
      for (const amount of ["SIC, 5 €", "SIC 100 EUR", "5 euros", "EUR-5", "SIC EUR100"]) expect(check(amount)).toBe("marca de moeda");
    }
    expect(factProblem({ ...field("detail"), value: "ALL 4" })).toBe("marca de moeda");
  });

  test("dates exist and identifiers have their shape", () => {
    for (const ok of ["2026", "2026-02", "2024-02-29"]) expect(isDataDate(ok)).toBe(true);
    for (const bad of ["2026-02-30", "2025-02-29", "2026-13", "26", "2026-1-1", "16/12/2026", "", 2026, null]) {
      expect(isDataDate(bad)).toBe(false);
    }
    expect(factProblem({ ...field("holderId"), value: "4968" })).toBeNull();
    expect(factProblem({ ...field("contractId"), value: "15 356" })).toBe("identificador inválido");
    expect(factProblem({ ...field("nif"), value: "501082522" })).toBeNull();
    // A personal tax number.
    expect(factProblem({ ...field("nif"), value: "201082522" })).toBe("identificador inválido");
  });

  test("a count may say its years; notes are checked; extra fields are not carried", () => {
    const fact = { ...field("contracts"), value: 3 };
    expect(factProblem({ ...fact, period: { from: 2012, to: 2026 } })).toBeNull();
    expect(factProblem({ ...fact, period: { from: 2026, to: 2012 } })).toBe("período inválido");
    expect(factProblem({ ...fact, period: "2012–2026" })).toBe("período inválido");
    expect(factProblem({ ...field("year"), value: "2026", period: { from: 2012, to: 2026 } })).toBe("período sem contagem");
    expect(factProblem({ ...fact, note: "como fornecedora" })).toBeNull();
    expect(factProblem({ ...fact, note: ["como fornecedora", ["12 000 EUR"]] })).toBe("marca de moeda");
    expect(factProblem({ ...fact, valueEUR: 12 })).toBe("campo desconhecido");
  });

  test("link classes keep their public names and unknown ones are not guessed", () => {
    expect(["A", "B", "C", "D", null].map(linkLabel)).toEqual([
      "Participação social", "Gestão", "Atividade", "Não classificada", "Não classificada",
    ]);
    expect(factProblem({ ...field("link"), value: "tier A" })).toBe("tipo de ligação desconhecido");
  });
});

describe("design system: projected case facts", () => {
  const before = { ...field("contracts"), value: 145 };
  const after = { ...field("extractedDate"), value: "2026-05-03" };

  test("a fact that fails is left out whole and its neighbours stay", () => {
    const marked = { ...field("holders"), label: "Titulares (€)", value: 2 };
    expect(projectCaseFacts([before, marked, after])).toEqual([before, after]);
  });

  test.each(["ARS Norte", "All2BC", "António Bob Moura Santos"])("the holder %p stays with its neighbours", (value) => {
    const facts = [before, { ...field("holder"), value }, after];
    expect(projectCaseFacts(facts)).toEqual(facts as ProtectedFact[]);
    expect(projectCaseFacts([before, { ...field("holder"), value: "12 ARS" }, after])).toEqual([before, after]);
  });

  test.each(SIGNED)("the holder %p is left out and its neighbours stay", (value) => {
    expect(projectCaseFacts([before, { ...field("holder"), value }, after])).toEqual([before, after]);
  });

  test("nothing throws, not even when every fact fails", () => {
    const bad = [null, undefined, 5, "€", [], {}, { ...before, value: "145 €" }, { ...before, note: "12 €" }];
    expect(projectCaseFacts(bad)).toEqual([]);
    expect(projectCaseFacts([])).toEqual([]);
  });
});

describe("design system: component props", () => {
  const table = (over: object) =>
    ({ id: "t", caption: "Entidades", empty: "Sem linhas", stamp, columns: [field("entity"), field("contracts")], rows: [], ...over });

  test.each([...SCOPES])("%s: stats, notes and tables refuse money", (scope) => {
    const stats = (items: unknown) => () => assertStatPanel({ scope, stamp, items } as StatPanelProps);
    expect(stats([{ ...field("contracts"), value: 0 }])).not.toThrow();
    expect(stats([{ ...field("contracts"), value: 1 }, { ...field("contracts"), label: "Valor (€)", value: 1 }])).toThrow("marca de moeda");
    expect(stats([{ label: "Contratos", value: "3" }])).toThrow("campo fora do vocabulário");

    expect(() => assertNote({ scope, text: "Contagem de contratos." })).not.toThrow();
    expect(() => assertNote({ scope, text: ["Contagem", ["5 €"]] })).toThrow("marca de moeda");

    const data = (over: object) => () => assertDataTable(table({ scope, ...over }) as unknown as DataTableProps);
    const row = (cells: object, hrefs?: object) => ({ rows: [{ cells, ...(hrefs && { hrefs }) }] });
    expect(data(row({ entity: "SIC", contracts: 127 }, { entity: "/empresas/501940626/" }))).not.toThrow();
    expect(data(row({ entity: "SIC", contracts: null }))).not.toThrow();
    expect(data(row({ entity: ["SIC", ["14 M€"]], contracts: 127 }))).toThrow("marca de moeda");
    expect(data(row({ entity: "690 000", contracts: 127 }))).toThrow("algarismos sem tipo");
    expect(data(row({ entity: "SIC", contracts: "127" }))).toThrow("contagem inválida");
    expect(data(row({ entity: "SIC", valueEUR: 5 }))).toThrow("campo desconhecido");
    expect(data(row({ entity: "SIC" }, { entity: "javascript:alert(1)" }))).toThrow("endereço inválido");
    expect(data({ caption: "Entidades, em euros" })).toThrow("marca de moeda");
    expect(data({ empty: "0 €" })).toThrow("marca de moeda");
  });

  test.each(SCOPES.flatMap((s) => ["ARS Norte", "All2BC", "António Bob Moura Santos"].map((n) => [s, n] as const)))(
    "%s: stats, notes and tables take the name %p",
    (scope, name) => {
      for (const accept of throughComponents(scope, name)) expect(accept).not.toThrow();
      for (const refuse of throughComponents(scope, `${name}: 12 ARS`)) expect(refuse).toThrow("marca de moeda");
    },
  );

  test.each(SCOPES.flatMap((s) => SIGNED.map((n) => [s, n] as const)))(
    "%s: stats, notes and tables refuse the signed amount %p",
    (scope, amount) => {
      for (const refuse of throughComponents(scope, amount)) expect(refuse).toThrow("marca de moeda");
    },
  );

  test.each([...SCOPES])("%s: an empty table is held to the same columns", (scope) => {
    const columns = (second: object) => () =>
      assertDataTable(table({ scope, columns: [field("entity"), second] }) as unknown as DataTableProps);
    expect(columns(field("contracts"))).not.toThrow();
    expect(columns({ key: "contracts", kind: "count", label: "Valor (€)" })).toThrow("marca de moeda");
    expect(columns({ key: "contracts", kind: "count", label: "Valor EUR" })).toThrow("campo fora do vocabulário");
    expect(columns({ key: "contracts", kind: "count", label: "Valor" })).toThrow("campo fora do vocabulário");
    expect(columns({ key: "value", kind: "count", label: "Contratos" })).toThrow("campo fora do vocabulário");
  });

  test("the message says why without quoting the data", () => {
    const secret = "Fulano recebeu 5 €";
    try {
      assertNote({ scope: "person", text: secret });
      throw new Error("aceite");
    } catch (error) {
      expect(String(error)).toContain("marca de moeda");
      expect(String(error)).not.toContain("Fulano");
    }
  });

  test("organisations keep their contract values; an unknown scope is refused", () => {
    const items = [{ label: "Valor", value: "5 €" }];
    expect(() => assertStatPanel({ scope: "organisation", stamp, items })).not.toThrow();
    expect(() => assertStatPanel({ scope: "titular", stamp, items } as unknown as StatPanelProps)).toThrow("âmbito desconhecido");
  });

  test("figures need a known source and a real date", () => {
    expect(stampProblem(stamp)).toBeNull();
    for (const bad of [null, {}, { ...stamp, sources: [] }, { ...stamp, sources: ["  "] }, { ...stamp, date: "" }, { ...stamp, until: "2026-02-30" }]) {
      expect(stampProblem(bad)).not.toBeNull();
    }
    expect(tableProblem({ caption: "Entidades", empty: "Sem linhas", columns: [], rows: [] })).toBe("tabela inválida");
  });

  // `bun run typecheck` fails if any of these starts to compile.
  test("the prop types refuse the same mistakes", () => {
    const wrong = [
      // @ts-expect-error a label from another field
      { key: "contracts", kind: "count", label: "Titulares" } satisfies ProtectedField,
      // @ts-expect-error a field outside the vocabulary
      { key: "value", kind: "count", label: "Valor" } satisfies ProtectedField,
      // @ts-expect-error a formatted figure
      { ...field("contracts"), value: "127" } satisfies ProtectedFact,
      // @ts-expect-error a period on something that is not a count
      { ...field("year"), value: "2026", period: { from: 2012, to: 2026 } } satisfies ProtectedFact,
      // @ts-expect-error free stats under a protected scope
      { scope: "person", stamp, items: [{ label: "Valor", value: "5" }] } satisfies StatPanelProps,
      // @ts-expect-error a table without a source
      { id: "t", caption: "C", empty: "E", scope: "case", columns: [field("entity")], rows: [] } satisfies DataTableProps,
      // @ts-expect-error a cell for an unknown column
      { id: "t", caption: "C", empty: "E", stamp, scope: "declaration", columns: [], rows: [{ cells: { value: 1 } }] } satisfies DataTableProps,
    ];
    expect(wrong).toHaveLength(7);
  });
});
