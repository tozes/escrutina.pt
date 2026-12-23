/**
 * Renders the real ds components, so a component that stopped calling the guard
 * would fail here, and checks the style sources they share.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { plugin } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { transform } from "@astrojs/compiler";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { field } from "../../src/analysis/lib/person-guard";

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

describe("design system: one source of style", () => {
  const styles = files("**/*.{css,astro}");

  test("literal colours live in tokens.css only", () => {
    expect(styles.length).toBeGreaterThan(20);
    const literal = /#[0-9a-f]{3,8}\b(?=\s*[;,)"'])|\b(?:rgb|hsl|oklch)a?\(/i;
    expect(styles.filter(([f, css]) => f !== "styles/tokens.css" && literal.test(css.replace(/href="#[^"]*"/g, ""))).map(([f]) => f)).toEqual([]);
  });

  test("the accent is defined once and used for focus and the searched term only", () => {
    const all = styles.map(([, css]) => css).join("\n");
    expect(all.match(/--accent:/g)).toHaveLength(1);
    const rules = all.match(/[^{}]+\{[^{}]*var\(--accent\)[^{}]*\}/g)!.map((r) => r.split("{")[0]!.replace(/\/\*.*?\*\//gs, "").trim());
    expect(rules).toEqual([".ds-termo", ":focus-visible"]);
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
