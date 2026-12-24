/** Entity pages and lists: what they draw, list and export, against the published files. */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Published entities at the edges of the rules. */
const ENTITIES = {
  501082522: "muitos contratos, adjudicantes e procedimentos",
  500032335: "seis adjudicantes, um só contrato com desconto",
  504134353: "ano, procedimento e adjudicante negativos",
  511025971: "um só contrato, a zero euros",
  500122261: "nenhum contrato lido, um na ficha do Portal BASE",
  500008574: "nenhum contrato",
  103783792: "número pessoal",
};
const SOLE_TRADER = "103783792";
const LISTS = ["/empresas/", "/empresas/pagina/2/"];

export const routes = [...LISTS, ...Object.keys(ENTITIES).map((nif) => `/empresas/${nif}/`)];

/** Every type in the published files, written out so that the mapping of the site is not its own proof. */
const GROUPS = [
  ["Ajuste direto", ["Ajuste Direto Regime Geral", "Ajuste direto simplificado", "Ajuste direto simplificado ao abrigo da Lei n.º 30/2021, de 21.05",
    "Ajuste Direto Regime Geral ao abrigo do artigo 7º da Lei n.º 30/2021, de 21.05"]],
  ["Consulta prévia", ["Consulta Prévia", "Consulta Prévia Simplificada", "Consulta prévia ao abrigo do artigo 7º da Lei n.º 30/2021, de 21.05"]],
  ["Concurso", ["Concurso público", "Concurso público simplificado", "Concurso limitado por prévia qualificação", "Concurso limitado por prévia qualificação simplificado"]],
  ["Outros", ["Ao abrigo de acordo-quadro (art.º 258.º)", "Ao abrigo de acordo-quadro (art.º 259.º)", "Contratação excluída II",
    "Setores especiais – isenção parte II", "Procedimento de negociação", "Serviços sociais e outros serviços específicos"]],
];
const BANDS = ["<0%", "0–2%", "2–5%", "5–10%", "10–20%", "20–40%", "40% ou mais"];
const MARK_NAMES = { "Ajuste direto": "ajuste-direto", "Consulta prévia": "consulta-previa", Concurso: "concurso", Outros: "outros" };
/** Words that would judge instead of describe. */
const JUDGING = /\b(risco|suspeit\w*|alerta|irregular\b|anómal\w*|concentraç\w*|dependên\w*|favorec\w*|conluio|tier|exposiç\w*|sinal)\b/i;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export default async function entidade(kit) {
  const { ROOT, CAPTURES, DIST, SIZES, THEMES, STATS, INDEX, MEASURES, ACCENT, AXIS, DATES, EXAMPLES, LAST_YEAR, origin, check, session, cents, parseCsv, download,
    contrastReport, targetReport, overflowReport, markColours } = kit;
  const fileOf = (nif) => JSON.parse(readFileSync(join(ROOT, `datasets/rollups/empresas/${nif}.json`), "utf8"));
  const buyerPages = new Set(INDEX.b.map(([nif]) => nif));
  const wholeOf = ({ activity }, key) => cents(activity.perYear.reduce((n, y) => n + y.supplier[key], 0));
  const pct = (part) => (part === null ? "—" : part > 0 && part < 0.0005 ? "<\u00a00,1%" : part.toLocaleString("pt-PT", { style: "percent", maximumFractionDigits: 1 }));
  const euros = (n) => n.toLocaleString("pt-PT", { style: "currency", currency: "EUR", minimumFractionDigits: Number.isInteger(n) ? 0 : 2 });
  const contracts = (n) => `${n.toLocaleString("pt-PT")} ${n === 1 ? "contrato" : "contratos"}`;

  /** [key, name, value, part, contracts] of every row, worked out here from the file. */
  function expected(entity, chart, key) {
    const { activity } = entity;
    if (chart === "anos") {
      return Array.from({ length: AXIS[1] - AXIS[0] + 1 }, (_, i) => AXIS[0] + i).map((year) => {
        const own = activity.perYear.find((y) => y.year === year)?.supplier;
        return { key: String(year), name: String(year), value: own?.[key] ?? 0 };
      });
    }
    let rows;
    if (chart === "proc") {
      rows = GROUPS.map(([name, types]) => {
        const own = Object.entries(activity.byProcedureType).filter(([type]) => types.includes(type)).map(([, a]) => a);
        return { key: MARK_NAMES[name], name, value: cents(own.reduce((n, a) => n + a[key], 0)), count: own.reduce((n, a) => n + a.count, 0) };
      }).filter((r) => r.count > 0);
    } else {
      const five = activity.topBuyers.toSorted((a, b) => b.valueEUR - a.valueEUR || a.name.localeCompare(b.name, "pt")).slice(0, 5);
      const others = activity.distinctBuyers - five.length;
      rows = five.map((b) => ({ key: b.nif, name: b.name, value: b[key] }));
      if (others) {
        rows.push({
          key: "outros", name: others === 1 ? "Outro adjudicante" : `Outros ${others.toLocaleString("pt-PT")} adjudicantes`,
          value: cents(wholeOf(entity, key) - five.reduce((n, b) => n + b[key], 0)),
        });
      }
    }
    const positive = rows.reduce((n, r) => n + Math.max(r.value, 0), 0);
    return rows.map((r) => ({ ...r, part: r.value > 0 ? r.value / positive : null }));
  }

  /** What a chart shows now: only the measure on screen. */
  const read = (page, id) => page.locator(`#${id}`).evaluate((figure) => {
    const seen = (selector) => [...figure.querySelectorAll(selector)].filter((e) => !e.closest("[hidden]"));
    const text = (selector) => seen(selector).map((e) => e.textContent.trim().replace(/[ \n]+/g, " "));
    return {
      marks: seen("[data-marca]").map((m) => {
        const plot = m.closest("svg")?.getBoundingClientRect();
        const box = (m.querySelector(".g-barra") ?? m).getBoundingClientRect();
        const rail = m.querySelector(".g-calha")?.getBoundingClientRect() ?? plot;
        const drawn = m instanceof SVGGraphicsElement ? m.getBBox() : null;
        return {
          key: m.dataset.marca, value: Number(m.dataset.valor), tip: m.dataset.tip, height: drawn?.height,
          width: (drawn?.width ?? box.width) / rail.width, from: ((drawn?.x ?? 0)) / rail.width,
        };
      }),
      references: seen("[data-referencia]").map((r) => Number(r.getAttribute("y1"))),
      table: seen("tbody tr").map((row) => Object.fromEntries([...row.cells].map((c) => [c.dataset.coluna, c.dataset.valor]))),
      shown: seen("tbody tr").map((row) => Object.fromEntries([...row.cells].map((c) => [c.dataset.coluna, c.innerText.trim()]))),
      legend: text(".g-legenda li"), sentence: text(".g-frase").join(" "), extent: text(".g-ambito").join(), source: text(".ds-fonte")[0], button: text("[data-exportar]").join(),
      pressed: figure.querySelector("[data-escolhe-medida][aria-pressed=true]")?.dataset.escolheMedida,
    };
  });

  const openTable = async (page, id) => {
    if (!(await page.locator(`#${id} details`).evaluate((e) => e.open))) await page.locator(`#${id} summary`).click();
    await page.waitForFunction((wanted) => new URL(location.href).searchParams.getAll("gt").includes(wanted), id);
  };
  const csvOf = async (page, id) => {
    await page.locator(`#${id} [data-exportar]:visible`).click();
    const dialog = page.locator(`#${id} dialog`);
    const scope = await dialog.innerText();
    const file = await download(page, () => dialog.getByRole("button", { name: "Descarregar CSV" }).click());
    await dialog.getByRole("button", { name: "Voltar ao gráfico" }).click();
    return { scope, name: file.name, rows: parseCsv(file.bytes.toString("utf8")) };
  };

  /** One chart in one measure: drawing = tip = table = file = published data. */
  async function checkChart(page, at, id, chart, entity, [measure, key, column]) {
    const wanted = expected(entity, chart, key);
    const values = wanted.map((r) => [r.key, r.value]);
    await openTable(page, id);
    const now = await read(page, id);
    const { scope, name, rows } = await csvOf(page, id);
    const names = { anos: "ano", proc: "procedimento", adj: "adjudicante" }[chart];
    const numbers = (all) => all.map((r) => [r[names], Number(r[column])]);
    const named = wanted.map((r) => [r.name, r.value]);
    check(`${at}: medida`, now.pressed === measure);
    check(`${at}: marcas = dados publicados`, same(now.marks.map((m) => [m.key, m.value]), values), [now.marks, values]);
    check(`${at}: tabela = marcas`, same(numbers(now.table), named), now.table);
    check(`${at}: CSV = marcas`, same(numbers(rows), named), rows);
    check(`${at}: CSV com fonte e datas`, rows.every((r) => r.fonte === "Portal BASE" && r.data_dos_dados === DATES[0] && r.contratos_ate === DATES[1]) && name.includes(measure), name);
    const amount = (r) => (measure === "valor" ? euros(r.value) : contracts(r.value));
    check(`${at}: a dica diz o nome, o valor e a parte`, now.marks.every((m, i) => [wanted[i].name, amount(wanted[i]), ...(chart === "anos" ? [] : [pct(wanted[i].part)])]
      .every((part) => m.tip.includes(part))), now.marks.map((m) => m.tip));
    check(`${at}: linhas anunciadas`, now.button === `Exportar CSV · ${wanted.length} ${wanted.length === 1 ? "linha" : "linhas"}` && scope.includes(measure === "valor" ? "Valor (€)" : "Contratos"), now.button);
    check(`${at}: frase com entidade, unidade e fonte`, now.sentence.includes(entity.canonicalName.replace(/\s+/g, " ")) && now.sentence.includes(measure === "valor" ? "em euros" : "Número de contratos") && now.source.includes("BASE"), now.sentence);
    check(`${at}: singular e plural`, !/(?<![\d,.\u00a0])1 (contratos|tipos|grupos|linhas|adjudicantes)\b/.test(`${now.sentence} ${now.extent} ${now.legend.join(" ")} ${scope} ${now.marks.map((m) => m.tip).join(" ")}`), [now.sentence, now.extent, now.legend]);
    if (chart === "anos") {
      const most = Math.max(...wanted.map((r) => r.value));
      check(`${at}: alturas em proporção, sem barra a zero ou menos`, now.marks.every((m) => Math.abs(m.height - (most > 0 ? (Math.max(m.value, 0) / most) * 148 : 0)) < 0.01), now.marks);
    } else {
      check(`${at}: larguras em proporção, sem barra a zero ou menos`, now.marks.every((m, i) => Math.abs(m.width - (wanted[i].part ?? 0)) < 0.0005), now.marks);
      check(`${at}: partes na tabela e no CSV`, wanted.every((r, i) => now.shown[i].parte === pct(r.part) && (r.part === null ? rows[i].parte === "" : Math.abs(Number(rows[i].parte) - r.part) < 1e-9)), now.shown);
      check(`${at}: diz de que são as percentagens quando há linhas a zero ou menos`, now.sentence.includes("As percentagens são da soma das linhas acima de zero.") ===
        (wanted.some((r) => r.value <= 0) && wanted.some((r) => r.value > 0)), now.sentence);
    }
    if (chart === "proc") {
      check(`${at}: segmentos lado a lado`, now.marks.every((m, i) => Math.abs(m.from - now.marks.slice(0, i).reduce((n, b) => n + b.width, 0)) < 0.0005), now.marks);
      check(`${at}: a legenda escreve a parte e os contratos de cada grupo`, same(now.legend, wanted.map((r) =>
        `${r.name}: ${r.part === null ? `${euros(r.value)}, sem barra` : pct(r.part)} · ${contracts(r.count)}`)), now.legend);
    }
    if (chart === "adj") {
      const others = entity.activity.distinctBuyers - 5;
      check(`${at}: a escolha está dita`, now.extent === (others <= 0 ? (wanted.length === 1 ? "um só adjudicante" : `todos os ${wanted.length}`) : `os 5 com maior valor e ${others === 1 ? "o restante" : "os restantes"}`) &&
        now.sentence.includes("a escolha é feita pelo valor") === (measure === "contratos" && others > 0), [now.extent, now.sentence]);
    }
    const colours = await page.evaluate(markColours, id);
    check(`${at}: marcas a 3:1, nenhuma com o marcador`, colours.count > 0 && colours.low.length === 0 && !colours.painted.includes(ACCENT), colours.low);
    return now.marks.map((m) => m.key);
  }

  /** The discount chart asks one question: it counts contracts and never becomes euros. */
  async function checkDiscounts(page, at, id, entity) {
    const { histogram } = entity.activity.discounts;
    const [sample, all] = [histogram, STATS.viz.discountBaseline].map((h) => h.reduce((n, c) => n + c, 0));
    await openTable(page, id);
    const now = await read(page, id);
    const { rows } = await csvOf(page, id);
    const listed = (r) => [r.desconto, Number(r.contratos), Number(r.contratos_referencia)];
    const wanted = BANDS.map((band, i) => [band, histogram[i], STATS.viz.discountBaseline[i]]);
    check(`${at}: marcas = ficheiro, a referência não conta como marca`, same(now.marks.map((m) => m.value), histogram) && now.references.length === BANDS.length, now.marks);
    check(`${at}: tabela e CSV = marcas`, same(now.table.map(listed), wanted) && same(rows.map(listed), wanted), rows);
    check(`${at}: a dica diz o mesmo`, now.marks.every((m, i) => m.tip === `${BANDS[i]} · ${contracts(histogram[i])} · ${pct(histogram[i] / sample)} · referência: ${contracts(wanted[i][2])}, ${pct(wanted[i][2] / all)}`), now.marks.map((m) => m.tip));
    const top = Math.max(...wanted.flatMap(([, n, of]) => [n / sample, of / all]));
    check(`${at}: barras e referência na mesma escala`, now.marks.every((m, i) => Math.abs(m.height - (histogram[i] / sample / top) * 128) < 0.01 &&
      Math.abs(168 - now.references[i] - (wanted[i][2] / all / top) * 128) < 0.01), [now.marks, now.references]);
    check(`${at}: amostra, peso de um contrato e referência`, now.extent === `${sample.toLocaleString("pt-PT")} de ${contracts(wholeOf(entity, "count"))}` &&
      now.sentence.includes(`Cada contrato pesa ${pct(1 / sample)}.`) && now.sentence.includes("todas as entidades declaradas") && (sample === 1) === now.sentence.includes("no único contrato"), [now.extent, now.sentence]);
    check(`${at}: sem medida e sem euros`, now.pressed === undefined && !(await page.locator(`#${id}`).innerHTML()).includes("€"));
  }

  const tableRows = (page, id) => page.locator(`#${id} tbody tr`).evaluateAll((all) => all.map((row) => Object.fromEntries([...row.cells].map((c) => [c.dataset.coluna, c.dataset.valor]))));

  /** Lists of the tabs: the rows of the file, and how many are left out. */
  async function checkLists(page, at, entity) {
    const { activity } = entity;
    const total = wholeOf(entity, "count");
    const sum = (key) => activity.perYear.reduce((n, y) => n + (key === "competitorCount" ? y[key] : y[key].count), 0);
    for (const [tab, id, list, count] of [
      ["fornecedor", "tabela-fornecedora", activity.supplierTop, total],
      ["adjudicante", "tabela-adjudicante", activity.buyerTop, sum("buyer")],
      ["concorrente", "tabela-concorrente", activity.competitorTop, sum("competitorCount")],
    ]) {
      if (count === 0) {
        check(`${at} ${tab}: sem separador vazio`, (await page.locator(`#tab-${tab}`).count()) === 0);
        continue;
      }
      check(`${at} ${tab}: o separador conta o total`, (await page.locator(`#tab-${tab} .ds-conta`).textContent()) === count.toLocaleString("pt-PT"));
      const rows = await tableRows(page, id);
      check(`${at} ${tab}: contratos = ficheiro, data em falta vazia`, same(rows.map((r) => [r.id, r.data, r.valor_eur, r.procedimento]),
        list.map((c) => [String(c.id), c.date ?? "", String(c.valueEUR), c.procedureType])), rows.slice(0, 2));
      check(`${at} ${tab}: cada número liga ao Portal BASE`, same(await page.locator(`#${id} [data-coluna=id] a`).evaluateAll((all) => all.map((a) => a.href)),
        list.map((c) => `https://www.base.gov.pt/Base4/pt/detalhe/?type=contratos&id=${c.id}`)));
      const note = await page.locator(`#${tab} .ds-nota`).textContent();
      const rest = count - list.length;
      check(`${at} ${tab}: diz o que fica de fora`, rest === 0 ? /^Está listado o único|^Estão listados todos/.test(note) : note.includes(`de ${count.toLocaleString("pt-PT")}. ${rest === 1 ? "O outro " : `Os outros ${rest.toLocaleString("pt-PT")} `}`), note);
    }
    if (total > 0) {
      const buyers = await tableRows(page, "tabela-adjudicantes");
      check(`${at}: adjudicantes = ficheiro`, same(buyers.map((r) => [r.nif, Number(r.contratos), Number(r.valor_eur)]), activity.topBuyers.map((b) => [b.nif, b.count, b.valueEUR])) &&
        (await page.locator("#tab-adjudicantes .ds-conta").textContent()) === activity.distinctBuyers.toLocaleString("pt-PT"), buyers);
      const links = await page.locator("#tabela-adjudicantes a").evaluateAll((all) => all.map((a) => a.pathname));
      check(`${at}: só liga a páginas que existem`, same(links, activity.topBuyers.filter((b) => buyerPages.has(b.nif)).map((b) => `/adjudicantes/${b.nif}/`)), links);
      const types = await tableRows(page, "tabela-procedimentos");
      check(`${at}: tipos de procedimento com o nome do Portal BASE`, same(types.map((r) => [r.tipo, Number(r.contratos), Number(r.valor_eur)]).toSorted(), Object.entries(activity.byProcedureType).map(([t, a]) => [t, a.count, a.valueEUR]).toSorted()) &&
        types.every((r) => GROUPS.find(([name]) => name === r.grupo)[1].includes(r.tipo)), types);
    }
    if (activity.perYear.length) {
      const years = await tableRows(page, "tabela-anos");
      check(`${at}: por ano = ficheiro`, same(years.map((r) => [r.ano, Number(r.contratos ?? 0), Number(r.valor_eur ?? 0), Number(r.adjudicante ?? 0)]),
        activity.perYear.map((y) => [String(y.year), y.supplier.count, y.supplier.valueEUR, y.buyer.count])), years);
    }
  }

  /** No line, caption, note or description with an amount also names a person. */
  async function checkNeutral(page, at, entity) {
    const names = entity.politicians.map((p) => p.name);
    const priced = await page.evaluate((holders) => [...document.querySelectorAll("tr, li, p, dt, dd, figcaption, caption, dl > div, meta, title, [data-tip], [data-ficheiros]")]
      .map((e) => [e.textContent, e.getAttribute("content"), e.getAttribute("data-tip")].filter(Boolean).join(" "))
      .filter((text) => /€|\beuros?\b|valor_eur/i.test(text) && holders.some((name) => text.includes(name))), names);
    check(`${at}: nenhum valor junto do nome de um titular`, names.length > 0 && priced.length === 0, priced.slice(0, 2));
    const panel = await page.locator("#politicos").innerHTML();
    check(`${at}: «Declarada por» sem dinheiro`, !/€|\beuros?\b|valor_eur/i.test(panel) && (await page.locator("#tabela-titulares tbody tr").count()) === names.length);
    const head = await page.locator("meta[name=description], meta[property^='og:'], title").evaluateAll((all) => all.map((m) => m.content ?? m.textContent).join(" "));
    check(`${at}: descrição sem dinheiro`, !/€|\beuros?\b/i.test(head), head);
    // What the site writes; names, objects and declared texts belong to their sources.
    const words = await page.evaluate(() => {
      const copy = document.querySelector("main").cloneNode(true);
      copy.querySelectorAll("tbody, h1, script").forEach((e) => e.remove());
      return copy.textContent;
    });
    check(`${at}: palavras neutras`, !JUDGING.test(words.replace("não constitui, por si, indício de ilegalidade", "")), words.match(JUDGING)?.[0]);
    check(`${at}: nada por calcular`, !/NaN|undefined|Infinity|\[object/.test(words));
  }

  async function checkEntity(size, theme, nif) {
    const s = await session(size, theme);
    const { page } = s;
    const at = `${s.label} entidade ${nif} (${ENTITIES[nif]})`;
    const entity = fileOf(nif);
    const total = wholeOf(entity, "count");
    await s.open(`/empresas/${nif}/`);
    await page.evaluate(() => document.fonts.ready);
    await checkNeutral(page, at, entity);
    await checkLists(page, at, entity);

    if (total === 0) {
      check(`${at}: nenhum gráfico, só a frase`, (await page.locator("main figure, main .g-svg").count()) === 0 &&
        (await page.locator("main .ds-nota").first().innerText()).startsWith("Não há contratos desta entidade como fornecedora"));
      check(`${at}: sem separadores de fornecedora`, (await page.locator("#tab-fornecedor, #tab-adjudicantes, #tab-procedimentos").count()) === 0);
    } else {
      const order = await page.evaluate(() => ["h1", "#g-anos", "#g-proc", "#g-adj", ".ds-stats", "[role=tablist]"].map((selector) => document.querySelector(`main ${selector}`))
        .every((e, i, all) => i === 0 || !!(all[i - 1].compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)));
      check(`${at}: identidade, três gráficos, resumo, separadores`, order);
      const buyers = [];
      for (const measure of MEASURES) {
        if (measure[0] !== "valor") await page.locator(`#g-proc [data-escolhe-medida=${measure[0]}]`).click();
        for (const chart of ["anos", "proc", "adj"]) {
          const keys = await checkChart(page, `${at} g-${chart} ${measure[0]}`, `g-${chart}`, chart, entity, measure);
          if (chart === "adj") buyers.push(keys);
        }
      }
      check(`${at}: os mesmos adjudicantes nas duas medidas`, same(buyers[0], buyers[1]), buyers);
      const stats = await page.locator(".ds-stats").first().innerText();
      check(`${at}: o resumo separa os contratos lidos da ficha do Portal BASE`, stats.includes(total.toLocaleString("pt-PT")) &&
        (!entity.lifetime || (stats.toLowerCase().includes("ficha no portal base") && stats.includes(entity.lifetime.supplierCount.toLocaleString("pt-PT")))), stats);
    }
    const discounts = !!entity.activity.discounts.histogram;
    check(`${at}: gráfico de desconto só com dados`, (await page.locator("#g-desc").count()) === Number(discounts));

    for (const tab of await page.locator("[role=tab]").evaluateAll((all) => all.map((e) => e.getAttribute("aria-controls")))) {
      await page.locator(`#tab-${tab}`).click();
      if (tab === "procedimentos" && discounts) await checkDiscounts(page, `${at} g-desc`, "g-desc", entity);
      const contrast = await page.evaluate(contrastReport);
      check(`${at} ${tab}: contraste AA`, contrast.count > 20 && contrast.low.length === 0, contrast);
      const targets = await page.evaluate(targetReport, "a, button, input, summary, select");
      check(`${at} ${tab}: alvos de 44 px`, targets.small.length === 0, targets);
      const overflow = await page.evaluate(overflowReport);
      check(`${at} ${tab}: nada sai do ecrã`, overflow.page <= 0 && overflow.out.length === 0, overflow);
      if (tab === "procedimentos") await page.screenshot({ path: join(CAPTURES, `entidade-${nif}-procedimentos-${size}-${theme}.png`), fullPage: true });
    }
    await s.context.close();
  }

  /** A sole trader's number is only in the page's own address. */
  function checkSoleTraders() {
    const own = INDEX.e.map(([nif]) => nif).filter((nif) => /^[1-4]/.test(nif));
    const leaks = own.filter((nif) => {
      const html = readFileSync(join(DIST, "empresas", nif, "index.html"), "utf8").replaceAll(`/empresas/${nif}/`, "");
      return html.includes(nif) || /data-copiar|type=entidades/.test(html);
    });
    check(`entidades com número pessoal: ${own.length} páginas sem o número`, own.length > 200 && leaks.length === 0, leaks.slice(0, 5));
  }

  const tipOf = (page) => page.evaluate(() => {
    const tip = document.querySelector("[data-dica]");
    const box = tip.getBoundingClientRect();
    const mark = document.querySelector("[data-lida]");
    const ring = document.querySelector(".g-anel");
    return {
      visible: !tip.hidden && box.width > 0, text: tip.textContent, inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
      figure: mark?.closest("figure").id, key: mark?.dataset.marca, fill: mark && getComputedStyle(mark).fill, ring: ring && getComputedStyle(ring).stroke,
    };
  });

  async function checkTips(size) {
    const s = await session(size, "light");
    const { page } = s;
    const at = `${s.label} entidade 504134353: dica`;
    await s.open("/empresas/504134353/?tab=procedimentos");
    for (const [id, last] of [["g-anos", LAST_YEAR], ["g-proc", "concurso"], ["g-adj", "501157280"], ["g-desc", "d6"]]) {
      const plot = page.locator(`#${id} [data-grafico]:visible`);
      const { marks } = await read(page, id);
      await plot.focus();
      await page.keyboard.press("End");
      const tip = await tipOf(page);
      check(`${at} ${id}: End lê a última marca`, tip.visible && tip.inside && tip.figure === id && tip.key === last && tip.text === marks.at(-1).tip && tip.fill !== ACCENT, tip);
      await page.keyboard.press("Home");
      check(`${at} ${id}: Home lê a primeira`, (await tipOf(page)).text === marks[0].tip);
      await page.keyboard.press("Escape");
      check(`${at} ${id}: Escape fecha`, !(await tipOf(page)).visible);
    }
    const bar = await page.locator("#g-proc [data-marca=ajuste-direto]:visible").evaluate((e) => {
      e.scrollIntoView({ block: "center" });
      const box = e.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    });
    await page.waitForTimeout(150);
    if (size === "phone") await page.touchscreen.tap(bar.x, bar.y);
    else await page.mouse.move(bar.x, bar.y);
    const tip = await tipOf(page);
    check(`${at} g-proc: o ponteiro lê o segmento`, tip.visible && tip.inside && tip.key === "ajuste-direto" && tip.ring === ACCENT, tip);
    await s.context.close();
  }

  async function checkAddress(size) {
    const s = await session(size, "light", { permissions: ["clipboard-read", "clipboard-write"] });
    const { page } = s;
    const at = `${s.label} entidade 500032335: endereço`;
    const state = (on = page) => on.evaluate(() => ({
      measures: [...document.querySelectorAll("[data-escolhe-medida][aria-pressed=true]")].map((e) => e.dataset.escolheMedida).join(),
      tab: document.querySelector("[role=tab][aria-selected=true]").getAttribute("aria-controls"),
      panel: document.querySelector("[role=tabpanel]:not([hidden])").id,
      tables: [...document.querySelectorAll("details[open]")].map((e) => e.closest("figure").id).join(),
      theme: document.documentElement.dataset.theme,
    }));
    const is = (now, measure, tab, table) => now.measures === [measure, measure, measure].join() && now.tab === tab && now.panel === tab && now.tables === table;
    await s.open("/empresas/500032335/");
    check(`${at}: valor, primeiro separador, tabelas fechadas`, is(await state(), "valor", "fornecedor", ""), await state());
    await page.locator("#g-adj [data-escolhe-medida=contratos]").click();
    await page.locator("#tab-procedimentos").click();
    await openTable(page, "g-desc");
    check(`${at}: medida, separador e tabela`, is(await state(), "contratos", "procedimentos", "g-desc"), await state());
    await page.reload();
    check(`${at}: recarregar mantém tudo`, is(await state(), "contratos", "procedimentos", "g-desc"), await state());
    for (const id of ["g-desc", "g-proc"]) {
      if (id === "g-proc") await openTable(page, id);
      await page.locator(`#${id} [data-copiar-ligacao]`).click();
      await page.locator(`#${id}`).getByRole("button", { name: "Ligação copiada" }).waitFor();
      const link = await page.evaluate(() => navigator.clipboard.readText());
      const other = await session(size, null);
      await other.page.goto(link, { waitUntil: "load" });
      await other.page.waitForTimeout(300);
      const now = await state(other.page);
      const top = await other.page.evaluate((wanted) => document.getElementById(wanted).getBoundingClientRect().top - document.querySelector(".topo").getBoundingClientRect().bottom, id);
      check(`${at}: a ligação de ${id} abre no gráfico, com a mesma vista e o tema de quem abre`, is(now, "contratos", "procedimentos", id) && now.theme === "dark" && top >= -1 && top < 60, [link, now, top]);
      await other.context.close();
    }
    await page.goBack();
    check(`${at}: recuar repõe a tabela anterior`, is(await state(), "contratos", "procedimentos", "g-desc"), await state());
    await page.goBack();
    await page.goBack();
    check(`${at}: recuar repõe o separador`, is(await state(), "contratos", "fornecedor", ""), await state());
    await page.goBack();
    check(`${at}: recuar repõe a medida`, is(await state(), "valor", "fornecedor", ""), await state());
    for (const old of ["politicos", "por-ano", "procedimentos", "adjudicante", "concorrente"]) {
      await s.open("/about/");
      await s.open(`/empresas/500032335/#${old}`);
      check(`${at}: #${old} antigo abre o separador`, (await state()).panel === old);
    }
    await s.open("/empresas/501082522/");
    const values = () => page.locator("#tabela-fornecedora [data-coluna=valor_eur][data-valor]").evaluateAll((all) => all.map((e) => Number(e.dataset.valor)));
    await page.locator("#tabela-fornecedora th[data-coluna=valor_eur] button").click();
    await page.locator("#tabela-fornecedora th[data-coluna=valor_eur] button").click();
    const sorted = (await values()).slice(0, 100);
    check(`${at}: a lista ordena por preço`, sorted.length === 100 && sorted.every((v, i) => i === 0 || v >= sorted[i - 1]), sorted.slice(0, 5));
    await s.context.close();
  }

  /** The files keep the title, the measure, the written parts and the source. */
  async function checkImages(size) {
    const s = await session(size, "dark");
    const { page } = s;
    await s.open("/empresas/504134353/?tab=procedimentos");
    for (const [id, words] of [
      ["g-proc", ["[ Procedimentos ]", "Valor (€)", "Ajuste direto: 100%", "Concurso: -240 000 €, sem barra", "BASE"]],
      ["g-desc", ["[ Desconto face ao preço base ]", "desconto, em %", "20–40", "referência: todas as entidades declaradas", "BASE"]],
    ]) {
      const at = `${s.label} imagem ${id}`;
      const svg = (await download(page, () => page.locator(`#${id} [data-imagem=svg]`).click())).bytes.toString("utf8");
      const text = svg.replace(/<\/text><text[^>]*>/g, " ").replace(/\s+/g, " ");
      check(`${at}: SVG com o que está à vista`, words.every((w) => text.includes(w)), text.replace(/base64,[^)]+/g, "").slice(-900));
      check(`${at}: SVG sem nada por resolver`, !/var\(|class=|<script/.test(svg) && !/url\((?!data:|['"]?#)/.test(svg));
      const png = await download(page, () => page.locator(`#${id} [data-imagem=png]`).click());
      writeFileSync(join(CAPTURES, `entidade-${id}-${size}.png`), png.bytes);
      check(`${at}: PNG`, png.bytes.subarray(1, 4).toString() === "PNG" && png.bytes.length > 10_000);
    }
    await s.context.close();
  }

  /** Lists: one row per entity of the index, with its contracts per year, zero euros included. */
  async function checkLists100(size, theme) {
    const s = await session(size, theme);
    const { page } = s;
    const place = INDEX.e.findIndex(([nif]) => nif === "511025971");
    const last = Math.ceil(INDEX.e.length / 100);
    for (const n of [1, 2, Math.floor(place / 100) + 1, last]) {
      const at = `${s.label} lista de entidades, página ${n}`;
      const response = await s.open(n === 1 ? "/empresas/" : `/empresas/pagina/${n}/`);
      const wanted = INDEX.e.slice((n - 1) * 100, n * 100);
      const rows = await page.locator("#entidades tbody tr").evaluateAll((all) => all.map((row) => {
        const cell = (key) => row.querySelector(`[data-coluna=${key}]`);
        const svg = cell("por_ano").querySelector("svg");
        return {
          href: cell("entidade").querySelector("a").pathname, nif: cell("nif").dataset.valor, contracts: Number(cell("contratos").dataset.valor), value: cell("valor_eur").dataset.valor,
          label: svg?.getAttribute("aria-label") ?? null, seen: !!svg && svg.getBoundingClientRect().width > 80 && svg.checkVisibility(),
          years: [...cell("por_ano").querySelectorAll("[data-ano-contado]")].map((b) => Number(b.dataset.anoContado)),
          caption: !!cell("por_ano").querySelector(".g-mini-anos")?.checkVisibility(),
        };
      }));
      check(`${at}: as entidades do índice, por ordem`, response.status() === 200 && same(rows.map((r) => r.href), wanted.map(([nif]) => `/empresas/${nif}/`)), rows.length);
      const wrong = rows.filter((r, i) => {
        const nif = wanted[i][0];
        const entity = fileOf(nif);
        const total = wholeOf(entity, "count");
        const years = entity.activity.perYear.filter((y) => y.supplier.count > 0).map((y) => y.year);
        const shown = /^[5-9]/.test(nif) ? nif : "";
        if (r.nif !== shown || r.contracts !== total || !same(r.years, years)) return true;
        if (total === 0) return r.label !== null || r.value !== "";
        return !r.seen || !r.label.startsWith(`${AXIS.join("–")}: ${contracts(total)}, máximo de `) || Number(r.value) !== wholeOf(entity, "valueEUR") || r.caption !== (size === "phone");
      });
      check(`${at}: contratos por ano = ficheiros, também a zero euros`, wrong.length === 0, wrong.slice(0, 2));
      if (wanted.some(([nif]) => nif === "511025971")) check(`${at}: 511025971, um contrato a zero euros, tem a sua barra`, rows.find((r) => r.nif === "511025971").years.length === 1);
      const links = await page.locator("nav[aria-label='Paginação'] a").evaluateAll((all) => all.map((a) => a.pathname));
      const address = (to) => (to === 1 ? "/empresas/" : `/empresas/pagina/${to}/`);
      check(`${at}: páginas vizinhas`, same(links, [n > 1 && address(n - 1), n < last && address(n + 1)].filter(Boolean)), links);
    }
    await s.context.close();
  }

  async function checkGalleryCases(size, theme) {
    const s = await session(size, theme);
    const { page } = s;
    await s.open("/design/");
    for (const [suffix] of EXAMPLES) {
      for (const nif of ["501082522", "504134353", "511025971"]) {
        for (const measure of MEASURES) {
          const id = `g-proc-${nif}-${suffix}`;
          await page.locator(`#${id} [data-escolhe-medida=${measure[0]}]`).click();
          await checkChart(page, `${s.label} galeria ${id} ${measure[0]}`, id, "proc", fileOf(nif), measure);
        }
      }
      for (const nif of ["501082522", "500032335"]) await checkDiscounts(page, `${s.label} galeria ${nif} ${suffix}`, `g-desc-${nif}-${suffix}`, fileOf(nif));
      const series = await page.locator(`#tabela-series-${suffix} tbody tr`).evaluateAll((all) => all.map((row) => row.querySelectorAll("[data-ano-contado]").length));
      check(`${s.label} galeria ${suffix}: séries das listas`, same(series, [15, 1, 0]), series);
    }
    const overflow = await page.evaluate(overflowReport);
    check(`${s.label} galeria: nada sai do ecrã`, overflow.page <= 0 && overflow.out.length === 0, overflow);
    await page.locator("#procedimentos").screenshot({ path: join(CAPTURES, `procedimentos-${size}-${theme}.png`) });
    await s.context.close();
  }

  check("entidades: um ficheiro por página", readdirSync(join(ROOT, "datasets/rollups/empresas")).length === INDEX.e.length);
  checkSoleTraders();
  check("entidades: o caso de número pessoal existe", INDEX.e.some(([nif]) => nif === SOLE_TRADER));
  for (const size of Object.keys(SIZES)) {
    for (const theme of THEMES) {
      for (const nif of Object.keys(ENTITIES)) await checkEntity(size, theme, nif);
      await checkLists100(size, theme);
      await checkGalleryCases(size, theme);
    }
    await checkTips(size);
    await checkAddress(size);
    await checkImages(size);
  }
}
