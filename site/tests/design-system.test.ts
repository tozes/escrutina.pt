/**
 * Renders the real ds components, so a component that stopped calling the guard
 * would fail here, and checks the style sources they share.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { plugin } from "bun";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { transform } from "@astrojs/compiler";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import corrected from "../../datasets/rollups/empresas/504134353.json";
import { discountChart, procedureChart } from "../../src/analysis/lib/entity";
import { shareRows, yearRows, type Part } from "../../src/analysis/lib/explorer";
import { overlapEntities } from "../../src/analysis/lib/overlap";
import { field } from "../../src/analysis/lib/person-guard";
import { formatExactEUR, formatShare, ofContracts } from "../src/lib/ui";

const SRC = join(import.meta.dir, "../src");
const stamp = { sources: ["EpT", "BASE"], date: "2026-12-16", until: "2026-12-05" };
const SCOPES = ["person", "case", "declaration"];

let container: Awaited<ReturnType<typeof AstroContainer.create>>;

beforeAll(async () => {
  plugin({
    name: "astro",
    setup(build) {
      build.onLoad({ filter: /\.astro$/ }, async ({ path }) => {
        const { code } = await transform(readFileSync(path, "utf8"), {
          filename: path,
          internalURL: "astro/compiler-runtime",
          resultScopedSlot: true,
          // Without it the compiler emits metadata calls Astro no longer has.
          resolvePath: async (specifier) => specifier,
        });
        return { contents: code, loader: "ts" };
      });
    },
  });
  container = await AstroContainer.create();
});
afterAll(() => plugin.clearAll());

async function render(name: string, props: Record<string, unknown>): Promise<string> {
  const { default: component } = await import(join(SRC, `components/ds/${name}.astro`));
  return container.renderToString(component, { props });
}

const files = (pattern: string) => [...new Bun.Glob(pattern).scanSync(SRC)].sort().map((f) => [f, readFileSync(join(SRC, f), "utf8")] as const);

describe("design system: rendered components", () => {
  test.each(SCOPES)("%s: StatPanel, DataTable and Note refuse money and render counts", async (scope) => {
    const count = { ...field("contracts"), value: 1234567, period: { from: 2012, to: 2026 } };
    const stats = await render("StatPanel", { scope, stamp, items: [count] });
    expect(stats).toContain("1\u00a0234\u00a0567");
    expect(stats).toContain("2012–2026");
    expect(stats).toContain("16\u00a0dez\u00a02026");
    await expect(render("StatPanel", { scope, stamp, items: [{ ...count, note: "5 €" }] })).rejects.toThrow("marca de moeda");

    const table = {
      id: "t", scope, stamp, caption: "Entidades", empty: "Nenhuma entidade.",
      columns: [field("entity"), field("link"), field("contracts")], rows: [],
    };
    expect(await render("DataTable", table)).toContain("Nenhuma entidade.");
    const rows = [{ cells: { entity: "SIC", link: "Gestão", contracts: 127 } }];
    expect(await render("DataTable", { ...table, rows })).toContain('data-valor="127"');
    await expect(render("DataTable", { ...table, columns: [{ ...field("contracts"), label: "Valor (€)" }] })).rejects.toThrow("marca de moeda");

    expect(await render("Note", { scope, text: ["Uma linha.", ["Outra."]] })).toContain("<p>Outra.</p>");
    await expect(render("Note", { scope, text: "em euros" })).rejects.toThrow("marca de moeda");
  });

  test("figures do not render without a source and a date", async () => {
    await expect(render("SourceStamp", { sources: [], date: "2026-12-16" })).rejects.toThrow("fonte em falta");
    await expect(render("SourceStamp", { sources: ["BASE"], date: "ontem" })).rejects.toThrow("data dos dados inválida");
    await expect(render("StatPanel", { scope: "organisation", items: [] })).rejects.toThrow("fonte em falta");
  });

  test("the copy button carries the identifier alone", async () => {
    const pill = await render("IdPill", { value: 501082522, label: "NIF 501082522" });
    expect(pill).toContain('data-copiar="501082522"');
  });

  test("the disclaimer is the agreed text", async () => {
    expect(await render("Disclaimer", {})).toContain(
      "Uma ligação declarada e um contrato da mesma entidade podem coexistir sem qualquer irregularidade: a coincidência não constitui, por si, indício de ilegalidade.",
    );
  });
});

describe("design system: charts", () => {
  const frame = { id: "anos", group: "escuro", title: "Contratos por ano", extent: "2024–2026", subject: "SIC", stamp, file: "entidade-1", unit: "um ano" };
  const words = { sentence: "Contratos da entidade.", filter: "Nenhum.", order: "Por ano", legend: [{ mark: "serie", label: "contratos" }] };
  const measures = ["valor", "contratos"] as const;
  const series = [{ year: 2024, count: 3, valueEUR: 1234.5 }, { year: 2026, count: 1, valueEUR: 10 }];
  const years = { ...frame, views: measures.map((measure) => ({ ...words, measure, ...yearRows(series, [2024, 2026], measure, "2026-12-05") })) };
  const parts = Array.from({ length: 6 }, (_, i) => ({ nif: `50000000${i}`, name: `Câmara <${i}>`, count: i + 1, valueEUR: 60 - i }));
  const whole = { count: 364, valueEUR: 1000, distinct: 40 };
  const noun = { key: "adjudicante", label: "Adjudicante", rest: (n: number) => `Outros ${n}` };
  const shares = { ...frame, id: "adj", views: measures.map((measure) => ({ ...words, measure, ...shareRows(parts, whole, measure, noun) })) };

  test.each([["YearBars", years], ["ShareBars", shares]] as const)("%s does not render without a source and a date", async (name, props) => {
    expect(await render(name, props)).toContain("16\u00a0dez\u00a02026");
    await expect(render(name, { ...props, stamp: undefined })).rejects.toThrow("fonte em falta");
    await expect(render(name, { ...props, stamp: { ...stamp, sources: [] } })).rejects.toThrow("fonte em falta");
    await expect(render(name, { ...props, stamp: { ...stamp, date: "" } })).rejects.toThrow("data dos dados inválida");
  });

  test("years: a zero keeps its place, value first, the open year is hollow", async () => {
    const html = await render("YearBars", years);
    expect([...html.matchAll(/data-escolhe-medida="(\w+)"/g)].map((m) => m[1])).toEqual(["valor", "contratos"]);
    expect(html).toContain('data-tip="2025 · 0 contratos"');
    expect(html).toContain('data-tip="2026 · 1 contrato · ano incompleto"');
    expect(html.match(/class="g-parcial"/g)).toHaveLength(2);
    expect(html).toContain("Exportar CSV · 3 linhas");
  });

  test("shares: widths are the unrounded ratio, with no minimum", async () => {
    const html = await render("ShareBars", shares);
    expect(html).toContain(`width="${(1 / 364) * 100}%"`);
    expect(html).toContain(`width="${(2 / 364) * 100}%"`);
    expect(html).not.toContain("data-imagem");
    expect(html.split("data-ficheiros>")[1]!.split("</script>")[0]).not.toContain("<");
  });

  const published = corrected.activity;
  const byYear = published.perYear.map((y) => ({ year: y.year, ...y.supplier }));
  const negative = [{ year: 2024, count: 1, valueEUR: -5 }, { year: 2025, count: 1, valueEUR: -10 }];
  const loss = [{ nif: "500000001", name: "A", count: 1, valueEUR: -5 }, { nif: "500000002", name: "B", count: 1, valueEUR: -10 }];
  test.each([
    ["504134353", byYear, published.topBuyers, { count: 11, valueEUR: 37886.5, distinct: 3 }, "2015 · -240", "-190", [180000 / 228375, 48375 / 228375, 0]],
    ["nothing above zero", negative, loss, { count: 2, valueEUR: -15, distinct: 2 }, "2024 · -5", "-10", [0, 0]],
  ] as const)("corrections below zero, %s: no bar, the real value in tip and table", async (_, series, buyers, total, tip, cell, widths) => {
    const range = [series[0]!.year, 2026] as const;
    const drawn = await render("YearBars", { ...years, views: [{ ...words, measure: "valor", ...yearRows(series, range, "valor", "2026-12-05") }] });
    const listed = await render("ShareBars", { ...shares, views: [{ ...words, measure: "valor", ...shareRows(buyers, total, "valor", noun) }] });
    for (const html of [drawn, listed]) expect(html).not.toMatch(/NaN|Infinity|(?:width|height)="-/);
    const below = [...drawn.matchAll(/<rect[^>]*height="([^"]+)"[^>]*data-valor="-[^>]*data-tip="([^"]+)"/g)];
    expect(below.map((m) => m[1])).toEqual(series.filter((y) => y.valueEUR < 0).map(() => "0"));
    expect(below[0]![2]).toStartWith(tip);
    expect([...listed.matchAll(/g-barra[^>]*width="([\d.]+)%"/g)].map((m) => Number(m[1]) / 100)).toEqual(widths.map((w) => expect.closeTo(w, 9)));
    for (const tag of ["td", "li"]) expect(listed).toMatch(new RegExp(`<${tag}[^>]*data-valor="${cell}`));
  });

  const ENTITIES = join(import.meta.dir, "../../datasets/rollups/empresas");
  const activityOf = (nif: string) => {
    const { activity } = JSON.parse(readFileSync(join(ENTITIES, `${nif}.json`), "utf8"));
    const supplied: { count: number; valueEUR: number }[] = activity.perYear.map((y: any) => y.supplier);
    const add = (key: "count" | "valueEUR") => supplied.reduce((n, y) => n + y[key], 0);
    return { buyers: activity.topBuyers as Part[], total: { count: add("count"), valueEUR: add("valueEUR"), distinct: activity.distinctBuyers as number } };
  };
  /** The same rows as read from the drawing, the table and the file: [NIF, value]. */
  const readShares = async (nif: string, measure: (typeof measures)[number]) => {
    const { buyers, total } = activityOf(nif);
    const html = await render("ShareBars", { ...shares, views: [{ ...words, measure, ...shareRows(buyers, total, measure, noun) }] });
    const column = measure === "valor" ? "valor_eur" : "contratos";
    const plot = [...html.matchAll(/<li data-marca="([^"]+)" data-valor="([^"]+)" data-tip="([^"]+)"[^]*?class="g-barra[^>]*width="([^"]+)%"/g)];
    const table = [...html.matchAll(/data-coluna="nif"[^>]*?data-valor(?:="([^"]*)")?[^]*?data-coluna="(?:valor_eur|contratos)"[^>]*data-valor="([^"]+)"/g)];
    const { csv } = Object.values(JSON.parse(html.split("data-ficheiros>")[1]!.split("</script>")[0]!))[0] as { csv: string };
    const [head, ...lines] = csv.trimEnd().split("\r\n").map((line) => [...line.matchAll(/(?:^|,)("(?:[^"]|"")*"|[^,]*)/g)].map((m) => m[1]!));
    return {
      html,
      buyers,
      total: total.distinct,
      plot: plot.map((m) => [m[1]!, Number(m[2])] as const),
      tips: plot.map((m) => m[3]!),
      widths: plot.map((m) => Number(m[4])),
      table: table.map((m) => [m[1] || "outros", Number(m[2])] as const),
      csv: lines.map((l) => [l[head!.indexOf("nif")] || "outros", Number(l[head!.indexOf(column)])] as const),
    };
  };

  test.each([
    ["512073821", [["600012662", 191.55], ["600085902", 0], ["600087018", 0]], [100, 0, 0]],
    ["511025971", [["671001310", 0]], [0]],
    ["504134353", [["505120151", 180000], ["600078299", 48375], ["501157280", -190488.5]], [(180000 / 228375) * 100, (48375 / 228375) * 100, 0]],
    ["500851875", [["600037100", 75000], ["500051070", 75000], ["503148768", 35603.89], ["501621288", 32624.02], ["501617582", 6000], ["outros", 0]], null],
  ] as const)("shares of published entity %s: a buyer at zero or below is drawn, tabled and exported once", async (nif, rows, widths) => {
    const read = await readShares(nif, "valor");
    expect(read.plot).toEqual(rows as any);
    expect(read.table).toEqual(read.plot);
    expect(read.csv).toEqual(read.plot);
    if (widths) expect(read.widths).toEqual(widths.map((w) => expect.closeTo(w, 9)));
    rows.forEach(([key, value], i) => {
      if (value > 0) return;
      const name = key === "outros" ? "Outros 1" : read.buyers.find((b) => b.nif === key)!.name;
      expect(read.tips[i]).toBe(`${name} · ${formatExactEUR(value)} · —`);
      expect(read.html).toContain(`<span class="g-nome">${name} · ${formatExactEUR(value)}</span>`);
      expect(read.widths[i]).toBe(0);
    });
    expect(read.html.includes("Nenhum valor acima de zero")).toBe(nif === "511025971");
  });

  test.each([
    ["500851875", ["600037100", "500051070", "503148768", "501621288", "501617582", "outros"]],
    ["503122165", ["509822932", "501510150", "503767336", "501626123", "509822940", "outros"]],
    ["511025971", ["671001310"]],
    ["504134353", ["505120151", "600078299", "501157280"]],
  ])("shares of published entity %s name the same buyers in both measures", async (nif, keys) => {
    for (const measure of measures) {
      const { plot, table, csv } = await readShares(nif, measure);
      for (const rows of [plot, table, csv]) expect(rows.map(([key]) => key)).toEqual(keys);
    }
  });

  test("shares of every published entity: drawing, table and file have the same rows, and both measures the same names", async () => {
    let checked = 0;
    for (const file of readdirSync(ENTITIES)) {
      const nif = file.replace(".json", "");
      if (!activityOf(nif).buyers.length) continue;
      const named: string[][] = [];
      for (const measure of measures) {
        const { html, plot, table, csv, widths, total } = await readShares(nif, measure);
        const at = `${nif} ${measure}`;
        expect([at, table]).toEqual([at, plot]);
        expect([at, csv]).toEqual([at, plot]);
        expect([at, plot.length > 0, /NaN|Infinity/.test(html)]).toEqual([at, true, false]);
        plot.forEach(([, value], i) => expect([at, widths[i]! > 0]).toEqual([at, value > 0]));
        const drawn = widths.reduce((n, w) => n + w, 0);
        expect([at, drawn]).toEqual([at, expect.closeTo(plot.some(([, v]) => v > 0) ? 100 : 0, 6)]);
        // Nobody is left out, and nobody is counted twice.
        const others = Number(html.match(/>Outros (\d+)</)?.[1] ?? 0);
        expect([at, plot.filter(([key]) => key !== "outros").length + others]).toEqual([at, total]);
        expect([at, plot.length]).toEqual([at, Math.min(total, 6)]);
        named.push(plot.map(([key]) => key));
        checked++;
      }
      expect([nif, named[1]]).toEqual([nif, named[0]]);
    }
    expect(checked).toBeGreaterThan(3000);
  }, 120_000);

  const entity = (nif: string) => {
    const { canonicalName: name, activity } = JSON.parse(readFileSync(join(ENTITIES, `${nif}.json`), "utf8"));
    return { nif, name, stamp: { ...stamp, sources: ["BASE" as const] }, activity };
  };

  test("procedures: patterns and ink, no warning; the legend writes part and contracts; no bar at zero or below", async () => {
    const html = await render("ProcedureMix", procedureChart(entity("501082522")));
    const parts = [...html.matchAll(/<rect class="g-segmento([^"]*)"(?: style="([^"]*)")? x="([\d.]+)%" y="0" width="([\d.]+)%"[^>]*data-marca="([^"]+)"/g)];
    expect(parts.map((m) => [m[5], m[1]!.trim(), m[2]?.replace(/#g-proc-\w+-/, "#")]).slice(0, 4)).toEqual([
      ["ajuste-direto", "g-segundo", undefined], ["consulta-previa", "", "fill: url(#riscas)"], ["concurso", "g-serie", undefined], ["outros", "", "fill: url(#pontos)"],
    ]);
    expect(Number(parts[3]![3]) + Number(parts[3]![4])).toBeCloseTo(100, 9);
    expect(html).toContain("<span>Ajuste direto: 59,5% · 285 contratos</span>");
    const corrected = await render("ProcedureMix", procedureChart(entity("504134353")));
    expect(corrected).toContain("<span>Concurso: -240\u00a0000\u00a0€, sem barra · 1 contrato</span>");
    expect(corrected).toMatch(/x="100%" y="0" width="0%"[^>]*data-marca="concurso" data-valor="-240000"/);
    const zero = await render("ProcedureMix", procedureChart(entity("511025971")));
    expect(zero).toContain("Nenhum valor acima de zero");
    for (const each of [html, corrected, zero]) expect(each).not.toMatch(/NaN|Infinity|width="-/);
  });

  test("discounts: counts and parts beside a reference that is not a mark, never euros", async () => {
    const props = discountChart(entity("500032335"), [0, 0.02, 0.05, 0.1, 0.2, 0.4], [52, 3158, 1010, 1157, 1837, 2028, 6273])!;
    const html = await render("DiscountBars", props);
    expect([...html.matchAll(/data-marca="d\d" data-valor="(\d+)"/g)].map((m) => Number(m[1]))).toEqual([0, 0, 0, 0, 0, 1, 0]);
    expect(html.match(/data-referencia=/g)).toHaveLength(7);
    expect(html).toContain('data-tip="20–40% · 1 contrato · 100% · referência: 2028 contratos, 13,1%"');
    expect(html).not.toMatch(/€|data-escolhe-medida|NaN/);
  });

  test("counts agree in number", async () => {
    expect([0, 1, 2, 12345].map(ofContracts)).toEqual(["dos 0 contratos", "do 1 contrato", "dos 2 contratos", "dos 12\u00a0345 contratos"]);
    const { html } = await readShares("511025971", "valor");
    expect(html).toMatch(/<strong[^>]*>1 linha<\/strong>, é um ano/);
    expect(await render("ShareBars", shares)).toMatch(/<strong[^>]*>6 linhas<\/strong>, cada uma é um ano/);
  });

  test("a share below the decimal shown is said to be small, not zero", () => {
    expect([0, 0.0004, 0.0005, 1 / 364, null].map(formatShare)).toEqual(["0%", "<\u00a00,1%", "0,1%", "0,3%", "—"]);
  });

  test("overlap: a line per row, undated links in words, every part from one table and one file", async () => {
    const link = { kind: "activity", declarationId: 9, ongoing: true, declaredRole: "Vogal" };
    const companies = Array.from({ length: 5 }, (_, i) => ({
      nif: `50000000${i}`, displayName: `Empresa ${i}`, tier: "B" as const,
      links: [link, { ...link, declaredStartDate: "2024-01-01" }, { ...link, declaredStartDate: "2024-01-01", declaredEndDate: "2025-12-31" }],
      exposure: { contractCount: 10 - i, firstYear: 2026, lastYear: 2026, byYear: [[2026, 10 - i]] as [number, number][] },
    }));
    const props = {
      subject: "Ana (EpT 7)", stamp, file: "titular-7", axis: [2012, 2026], eptUrl: "https://entidadetransparencia.pt/x",
      entities: overlapEntities({ companies, offices: [], eptUrl: "" }, [2012, 2026], "2026-12-05"),
    };
    const html = await render("OverlapChart", props);
    expect(html.match(/data-marca=/g)).toHaveLength(5 * 4);
    expect(html.match(/<tr role="row">/g)).toHaveLength(5 * 4 + 1);
    expect(html.match(/class="g-periodo"/g)).toHaveLength(5 * 2);
    expect([html.match(/data-lado="inicio"/g), html.match(/data-lado="fim"/g)].map((m) => m!.length)).toEqual([10, 5]);
    expect(html.match(/· sem datas\s*<\/text>|sem datas declaradas<\/text>/g)).toHaveLength(5);
    expect(html).toContain("não mede influência nem causa");
    expect(html).toContain("Mostrar 5 entidades com contratos");
    const files = JSON.parse(html.split("data-ficheiros>")[1]!.split("</script>")[0]!);
    expect(Object.entries(files).map(([part, f]: any) => [part, f.rows, f.lines?.length])).toEqual([["2", 8, undefined], ["4", 16, undefined], ["todas", 20, 21]]);
    await expect(render("OverlapChart", { ...props, stamp: { ...stamp, date: "" } })).rejects.toThrow("data dos dados inválida");
    await expect(render("OverlapChart", { ...props, subject: "Ana, 5 €" })).rejects.toThrow("marca de moeda");
  });

  test("sparkline: a total and a peak in words, and no bar for a zero", async () => {
    const html = await render("Sparkline", { from: 2024, to: 2026, counts: [3, 0, 1] });
    expect(html).toContain('aria-label="2024–2026: 4 contratos, máximo de 3 em 2024"');
    expect(html.match(/data-ano-contado/g)).toHaveLength(2);
    expect(await render("Sparkline", { from: 2024, to: 2025, counts: [0, 0] })).toContain('aria-label="2024–2025: 0 contratos"');
  });

  test("ids belong to one example", async () => {
    const ids = (html: string) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]!);
    const [dark, light] = [ids(await render("YearBars", years)), ids(await render("YearBars", { ...years, group: "claro" }))];
    expect(dark).toContain("g-anos-escuro");
    expect(new Set([...dark, ...light]).size).toBe(dark.length + light.length);
  });
});

test("design system: the gallery shows every component", () => {
  const seen = new Set<string>();
  const visit = (path: string) => {
    if (seen.has(path)) return;
    seen.add(path);
    for (const [, next] of readFileSync(path, "utf8").matchAll(/^import \w+ from "(\.[^"]+\.astro)";/gm)) visit(join(path, "..", next!));
  };
  visit(join(SRC, "pages/design.astro"));
  const all = files("components/ds/*.astro").map(([f]) => join(SRC, f));
  expect(all.length).toBeGreaterThan(15);
  expect(all.filter((f) => !seen.has(f))).toEqual([]);
});

/** Selectors of the rules that paint something with the accent. */
const accentRules = (css: string) =>
  [...css.matchAll(/([^{}]+)\{[^{}]*var\(--accent\)[^{}]*\}/g)].map((m) => m[1]!.replace(/\/\*.*?\*\//gs, "").trim());

describe("design system: one source of style", () => {
  const styles = files("**/*.{css,astro}");

  test("literal colours live in tokens.css only", () => {
    expect(styles.length).toBeGreaterThan(20);
    const literal = /#[0-9a-f]{3,8}\b(?=\s*[;,)"'])|\b(?:rgb|hsl|oklch)a?\(/i;
    expect(styles.filter(([f, css]) => f !== "styles/tokens.css" && literal.test(css.replace(/href="#[^"]*"/g, ""))).map(([f]) => f)).toEqual([]);
  });

  test("the accent is defined once, for focus, the searched term and the value being read", () => {
    const all = styles.map(([, css]) => css).join("\n");
    expect(all.match(/--accent:/g)).toHaveLength(1);
    expect(accentRules(all)).toEqual([".g-anel", ".g-ano-fundo", "li[data-lida] .g-calha", ".ds-termo", ":focus-visible"]);
  });

  test("a data mark painted with the accent is caught", () => {
    expect(accentRules(".g-serie { fill: var(--accent); }")).toEqual([".g-serie"]);
    for (const [file, markup] of files("components/ds/*.astro")) expect([file, markup.includes("--accent")]).toEqual([file, false]);
  });

  test("selected filters and tabs invert ink and paper", () => {
    const css = readFileSync(join(SRC, "styles/ds.css"), "utf8");
    expect(css).toMatch(/\.ds-chip\[aria-pressed="true"\] \{ background: var\(--tinta\);[^}]*color: var\(--papel\)/);
    expect(css).toMatch(/\.ds-tabs button\[aria-selected="true"\] \{[^}]*border-bottom-color: var\(--tinta\)/);
  });

  test("fonts are local", () => {
    const all = files("**/*.{css,astro,ts}").map(([, text]) => text).join("\n");
    expect(all).not.toMatch(/fonts\.(googleapis|gstatic)/);
    for (const [, file] of all.matchAll(/url\("(\/fonts\/[^"]+)"\)/g)) {
      expect(Bun.file(join(SRC, "../public", file!)).size).toBeGreaterThan(1000);
    }
  });
});
