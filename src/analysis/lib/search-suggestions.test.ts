import { describe, expect, test } from "bun:test";
import published from "../../../datasets/rollups/search-index.json";
import { SUGGESTION_LIMIT, parseSearchIndex, suggest } from "./search-suggestions.ts";

const base = { v: 2, generatedAt: "2026-12-16T16:24:49.903Z", p: [], e: [], b: [], a: [] };
const small = parseSearchIndex({
  ...base,
  p: [
    [7, "Ana Porto", null, null, 1, "A", 1],
    [12, "Rui Portela", "Vogal", null, 1, "A", 1],
    [9, "Rui Portela", "Vogal", null, 1, null, 0],
  ],
  e: [
    ["501000001", "Porto Editora", 1, 1, null],
    ["501000002", "Águas do Porto", 9e9, 1, null],
    ["201000003", "Oficina Porto", 1, 1, null],
  ],
  b: [["501000001", "Porto Editora", 1, 1]],
}, "2026-12-16");

describe("search suggestions", () => {
  test("ranks by match, kind, name and number, never by money", () => {
    expect(suggest(small, "porto").map((s) => s.key)).toEqual([
      "e501000001", "a501000001", "p7", "e501000002", "e201000003",
    ]);
    expect(suggest(small, "PORTELA").map((s) => s.key)).toEqual(["p9", "p12"]);
    expect(suggest(small, "aguas  do").map((s) => s.key)).toEqual(["e501000002"]);
  });

  test("people show office and EpT number; personal tax numbers stay out", () => {
    expect(suggest(small, "ana porto")[0]!.detail).toBe("Cargo não indicado · titular EpT 7");
    expect(suggest(small, "oficina")[0]!.detail).toBe("Entidade");
    expect(suggest(small, "201000003").every((s) => s.kind === "externa")).toBe(true);
  });

  test("numbers match a NIF prefix, or offer Portal BASE", () => {
    expect(suggest(small, "501 000 002").map((s) => s.key)).toEqual(["e501000002"]);
    expect(suggest(small, "15356148").map((s) => s.href)).toEqual([
      "https://www.base.gov.pt/Base4/pt/detalhe/?type=contratos&id=15356148",
    ]);
    expect(suggest(small, "999999999")).toHaveLength(2);
    expect(suggest(small, "   ")).toEqual([]);
    expect(suggest(small, "zzz")).toEqual([]);
  });

  test("the published homonyms stay distinguishable and money-free", () => {
    const index = parseSearchIndex(published, published.generatedAt.slice(0, 10));
    for (const [name, ids] of [["José Luís Pereira Carneiro", [4968, 6029]], ["Marina Sola Gonçalves", [5011, 6034]]] as const) {
      const found = suggest(index, name);
      expect(found.map((s) => s.href)).toEqual(ids.map((id) => `/politicos/${id}/`));
      expect(new Set(found.map((s) => s.detail)).size).toBe(2);
    }
    expect(suggest(index, "a")).toHaveLength(SUGGESTION_LIMIT);
    expect(JSON.stringify(suggest(index, "José Luís Pereira Carneiro"))).not.toMatch(/[€]|\d{8}/);
  });

  const malformed: unknown[] = [
    null, [], {}, "x", { ...base, v: 1 }, { ...base, v: "2" }, { ...base, generatedAt: null }, { ...base, generatedAt: "ontem" },
    { ...base, p: undefined }, { ...base, e: {} }, { ...base, b: [5] },
    { ...base, p: [["7", "Ana", null]] }, { ...base, p: [[7, null, null]] }, { ...base, p: [[7, "Ana", 5]] },
    { ...base, e: [[501000001, "X"]] },
  ];
  test("refuses anything but a complete v2 index", () => {
    for (const raw of malformed) expect(() => parseSearchIndex(raw, "2026-12-16")).toThrow("índice inválido");
  });

  // One cell of an otherwise valid published index at a time.
  const broken = (key: "p" | "e" | "b" | "a", change: (row: unknown[]) => unknown[]) => ({
    ...published, [key]: (published[key] as unknown[][]).map((row, i) => (i === 1 ? change(row) : row)),
  });
  const cell = (at: number, value: unknown) => (row: unknown[]) => row.map((old, i) => (i === at ? value : old));
  test.each<[string, unknown]>([
    ["no alias array", { ...published, a: undefined }],
    ["a three-cell holder", broken("p", (row) => row.slice(0, 3))],
    ["a holder without its class", broken("p", (row) => row.slice(0, 5))],
    ["a holder without its suppliers", broken("p", (row) => row.slice(0, 6))],
    ["an amount in the reserved cell", broken("p", cell(3, 17801668))],
    ["a zero in the reserved cell", broken("p", cell(3, 0))],
    ["a text count of suppliers", broken("p", cell(6, "3"))],
    ["a negative count of suppliers", broken("p", cell(6, -1))],
    ["the earlier version", { ...published, v: 1 }],
    ["an entity without its class", broken("e", (row) => row.slice(0, 4))],
    ["a buyer without its count", broken("b", (row) => row.slice(0, 3))],
    ["half an alias pair", broken("a", (row) => row.slice(0, 1))],
    ["a negative holder", broken("p", cell(0, -4968))],
    ["holder zero", broken("p", cell(0, 0))],
    ["a negative alias", broken("a", cell(1, -985))],
    ["a text count", broken("p", cell(4, "bad"))],
    ["a negative count", broken("e", cell(3, -1))],
    ["a fractional count", broken("b", cell(3, 1.5))],
    ["an endless count", broken("p", cell(4, Infinity))],
    ["a text amount", broken("e", cell(2, "5"))],
    ["a numeric class", broken("p", cell(5, 1))],
    ["a NIF that is a path", broken("e", cell(0, "../about"))],
  ])("refuses the published index with %s", (_, raw) => {
    expect(() => parseSearchIndex(raw, published.generatedAt.slice(0, 10))).toThrow("índice inválido");
  });

  test("extra fields, extra cells and unknown classes are harmless", () => {
    const raw = { ...broken("p", (row) => [...row.slice(0, 5), "Z", row[6], "novo"]), explorer: {} };
    const day = published.generatedAt.slice(0, 10);
    expect(parseSearchIndex(raw, day)).toEqual(parseSearchIndex(published, day));
  });

  test("refuses an index from another day than the page", () => {
    expect(parseSearchIndex(base, "2026-12-16").generatedAt).toBe(base.generatedAt);
    for (const day of ["2020-01-01", "2026-12-17", ""]) {
      expect(() => parseSearchIndex(base, day)).toThrow("índice de outra data");
    }
  });
});
