/**
 * Browser checks against the built site (site/dist). Serves it locally, visits
 * the delivered screens in both themes at desktop and phone width, saves
 * captures in build/explorer/ and exits 1 on any failure.
 *
 *   CHROME=/path/to/chrome node site/tests/explorer.mjs
 */
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const DIST = join(ROOT, "site/dist");
const CAPTURES = join(ROOT, "build/explorer");
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const THEMES = ["dark", "light"];
const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".json": "application/json", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png",
};
const LEGACY = [
  "/", "/politicos/", "/politicos/pagina/2/", "/politicos/5204/",
  "/empresas/", "/empresas/501082522/", "/adjudicantes/", "/adjudicantes/501442600/", "/findings/",
];
const DELIVERED = ["/design/", "/about/"];
const ENTITY = JSON.parse(readFileSync(join(ROOT, "datasets/rollups/empresas/501082522.json"), "utf8"));
const STATS = JSON.parse(readFileSync(join(ROOT, "datasets/rollups/stats.json"), "utf8"));
const INDEX = JSON.parse(readFileSync(join(ROOT, "datasets/rollups/search-index.json"), "utf8"));

let passed = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) passed++;
  else {
    failures.push(name);
    console.error(`FALHOU ${name}${detail === "" ? "" : `: ${JSON.stringify(detail)}`}`);
  }
}

/** Replaces the generation time of the served index; null serves the real one. */
let indexTime = null;

function serve() {
  const server = createServer((request, response) => {
    let file = resolve(join(DIST, decodeURIComponent(new URL(request.url, "http://x").pathname)));
    if (file !== DIST && !file.startsWith(DIST + sep)) return response.writeHead(403).end();
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    if (!existsSync(file)) return response.writeHead(404).end();
    if (indexTime && file === join(DIST, "search-index.json")) {
      response.writeHead(200, { "Content-Type": TYPES[".json"], "Cache-Control": "max-age=3600" });
      return response.end(JSON.stringify({ ...INDEX, generatedAt: indexTime }));
    }
    response.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(response);
  });
  return new Promise((done) => server.listen(0, "127.0.0.1", () => done(server)));
}

/* ──────────── In-page measurements ──────────── */

/** Text below AA against the colour painted behind it. */
function contrastReport() {
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (color) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, under) => top.slice(0, 3).map((c, i) => c * top[3] + under[i] * (1 - top[3]));
  const luminance = (rgb) => {
    const [r, g, b] = rgb.map((c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const backdrop = (element) =>
    element ? over(rgba(getComputedStyle(element).backgroundColor), backdrop(element.parentElement)) : [255, 255, 255];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  const low = [];
  while (walker.nextNode()) {
    const element = walker.currentNode.parentElement;
    if (!walker.currentNode.data.trim() || seen.has(element) || !element.checkVisibility()) continue;
    if (element.closest("script, style, .sr-only")) continue;
    seen.add(element);
    const style = getComputedStyle(element);
    const under = backdrop(element);
    const ink = element instanceof SVGElement ? style.fill : style.color;
    const [x, y] = [luminance(over(rgba(ink), under)), luminance(under)];
    const ratio = (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
    const size = parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    if (ratio < (large ? 3 : 4.5)) low.push([walker.currentNode.data.trim().slice(0, 30), +ratio.toFixed(2)]);
  }
  return { count: seen.size, low };
}

function targetReport(selector) {
  const all = [...document.querySelectorAll(selector)].filter((e) => e.checkVisibility() && !e.matches(".saltar"));
  const small = all
    .map((e) => [e.textContent.trim().slice(0, 30) || e.getAttribute("aria-label") || e.id, e.getBoundingClientRect()])
    .filter(([, box]) => box.width < 43.9 || box.height < 43.9)
    .map(([name, box]) => [name, Math.round(box.width), Math.round(box.height)]);
  return { count: all.length, small };
}

/** Anything that sticks out of the window, scroll containers aside. */
function overflowReport() {
  const width = document.documentElement.clientWidth;
  const inScroller = (e) => {
    for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
      if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowX)) return true;
    }
    return false;
  };
  const out = [...document.querySelectorAll("body *")]
    .filter((e) => e.checkVisibility() && !e.closest(".sr-only, .saltar") && !inScroller(e))
    .filter((e) => {
      const box = e.getBoundingClientRect();
      return box.width > 0 && (box.right > width + 1 || box.left < -1);
    })
    .map((e) => e.className || e.tagName);
  return { page: document.documentElement.scrollWidth - width, out: out.slice(0, 5) };
}

/* ──────────── Sessions ──────────── */

const server = await serve();
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
mkdirSync(CAPTURES, { recursive: true });

async function session(size, theme, options = {}) {
  const context = await browser.newContext({
    viewport: SIZES[size],
    hasTouch: size === "phone",
    // The opposite of the first-visit theme: the system must not decide.
    colorScheme: "light",
    reducedMotion: "reduce",
    ...options,
  });
  if (theme) {
    await context.addInitScript((value) => {
      if (!localStorage.getItem("theme")) localStorage.setItem("theme", value);
    }, theme);
  }
  const page = await context.newPage();
  const label = `${size} ${theme ?? "primeira visita"}`;
  page.on("pageerror", (error) => check(`${label}: sem erros de página`, false, String(error)));
  page.on("request", (request) => {
    const url = request.url();
    if (!url.startsWith(origin) && !/^(data|blob):/.test(url)) {
      check(`${label}: sem pedidos externos`, false, url);
    }
  });
  return { page, context, label, open: (path) => page.goto(origin + path, { waitUntil: "load" }) };
}

const themeOf = (page) => page.evaluate(() => document.documentElement.dataset.theme);
const combobox = (page) => page.getByRole("combobox");

/* ──────────── Shell and delivered surfaces ──────────── */

async function checkFonts({ page, context, label }, path) {
  const cdp = await context.newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  await page.evaluate(() => document.fonts.ready);
  const { root } = await cdp.send("DOM.getDocument");
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "body *" });
  const used = new Set();
  const foreign = new Set();
  for (const nodeId of nodeIds) {
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    for (const font of fonts) (font.isCustomFont ? used : foreign).add(font.familyName);
  }
  check(`${label} ${path}: só letras do sítio`, foreign.size === 0, [...foreign]);
  for (const family of ["Arvo", "IBM Plex Sans", "IBM Plex Mono"]) {
    check(`${label} ${path}: ${family} desenhada`, [...used].some((f) => f.startsWith(family)), [...used]);
  }
}

async function checkSurface(size, theme, path) {
  const s = await session(size, theme);
  const { page, label } = s;
  const response = await s.open(path);
  await page.evaluate(() => document.fonts.ready);
  const at = `${label} ${path}`;
  check(`${at}: responde 200`, response.status() === 200, response.status());
  check(`${at}: tema`, (await themeOf(page)) === theme);
  check(`${at}: uma pesquisa`, (await page.locator("[role=combobox], [role=searchbox], [type=search]").count()) === 1);
  const contrast = await page.evaluate(contrastReport);
  check(`${at}: contraste AA`, contrast.count > 20 && contrast.low.length === 0, contrast);
  const targets = await page.evaluate(targetReport, "a, button, input, summary, select");
  check(`${at}: alvos de 44 px`, targets.count > 10 && targets.small.length === 0, targets);
  const overflow = await page.evaluate(overflowReport);
  check(`${at}: nada sai do ecrã`, overflow.page <= 0 && overflow.out.length === 0, overflow);
  await page.screenshot({ path: join(CAPTURES, `${path.replaceAll("/", "")}-${size}-${theme}.png`), fullPage: true });
  if (path === "/design/") await checkFonts(s, path);
  await s.context.close();
}

async function checkLegacyRoutes(size) {
  const s = await session(size, "light");
  for (const path of LEGACY) {
    const response = await s.open(path);
    const at = `${s.label} ${path}`;
    check(`${at}: responde 200`, response.status() === 200, response.status());
    check(`${at}: uma pesquisa`, (await s.page.locator("[role=combobox], [role=searchbox], [type=search]").count()) === 1);
    const shell = await s.page.evaluate(targetReport, ".topo a, .topo button, .topo input, .rodape a");
    check(`${at}: alvos da moldura`, shell.count > 5 && shell.small.length === 0, shell);
    const footer = await s.page.locator(".rodape").innerText();
    check(`${at}: aviso no rodapé`, footer.includes("não constitui, por si, indício de ilegalidade"));
    const header = await s.page.locator(".topo").boundingBox();
    check(`${at}: cabeçalho dentro do ecrã`, header.x === 0 && header.width === SIZES[size].width, header);
    const { page: sideways } = await s.page.evaluate(overflowReport);
    check(`${at}: sem deslocamento lateral`, sideways <= 0, sideways);
  }
  await s.open("/");
  await s.page.screenshot({ path: join(CAPTURES, `inicio-${size}-light.png`) });
  await s.context.close();
}

/** A duplicate holder number still leads to the page that has the record. */
async function checkAlias() {
  const s = await session("desktop", "dark");
  const [alias, canonical] = INDEX.a[0];
  await s.open(`/politicos/${alias}/`);
  await s.page.waitForURL(new RegExp(`/politicos/${canonical}/?$`));
  check("titular: n.º duplicado abre a ficha única", (await combobox(s.page).count()) === 1);
  await s.context.close();
}

async function checkUnlisted() {
  const s = await session("desktop", "dark");
  await s.open("/design/");
  check("/design/: noindex", (await s.page.locator('meta[name=robots][content="noindex"]').count()) === 1);
  for (const path of [...LEGACY, ...DELIVERED]) {
    await s.open(path);
    check(`${path}: não aponta para /design/`, (await s.page.locator('a[href^="/design"]').count()) === 0);
  }
  await s.context.close();
}

async function checkNavigation() {
  const s = await session("desktop", "dark");
  await s.open("/empresas/501082522/");
  const links = await s.page.locator(".nav a").evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute("href")]));
  const wanted = [
    ["Titulares", "/politicos/"], ["Entidades", "/empresas/"], ["Adjudicantes", "/adjudicantes/"],
    ["Casos", "/findings/"], ["Metodologia", "/about/"],
  ];
  check("menu: destinos", JSON.stringify(links) === JSON.stringify(wanted), links);
  check("menu: página atual", (await s.page.locator(".nav a[aria-current=page]").innerText()) === "Entidades");
  await s.page.keyboard.press("Tab");
  check("teclado: saltar para o conteúdo", await s.page.locator(".saltar").evaluate((e) => e === document.activeElement));
  const reached = new Set();
  for (let i = 0; i < 12; i++) {
    await s.page.keyboard.press("Tab");
    reached.add(await s.page.evaluate(() => document.activeElement.textContent.trim() || document.activeElement.id));
  }
  for (const name of [...wanted.map(([label]) => label), "pesquisa"]) check(`teclado: chega a ${name}`, reached.has(name), [...reached]);
  await s.context.close();
}

async function checkPhoneMenu(theme) {
  const s = await session("phone", theme);
  const { page, label } = s;
  await s.open("/about/");
  const button = page.getByRole("button", { name: "Menu" });
  const menu = page.locator("#menu");
  check(`${label} menu: começa fechado`, !(await menu.isVisible()));
  await button.tap();
  check(`${label} menu: abre`, (await menu.isVisible()) && (await button.getAttribute("aria-expanded")) === "true");
  const boxes = await menu.locator("a, button").evaluateAll((all) =>
    all.map((e) => e.getBoundingClientRect()).map(({ left, right, top, bottom, height }) => ({ left, right, top, bottom, height })));
  check(`${label} menu: numa coluna dentro do ecrã`, boxes.length === 6 && boxes.every((b, i) =>
    b.left >= 0 && b.right <= 390 && b.bottom <= 844 && b.height >= 44 && b.left === boxes[0].left &&
    (i === 0 || b.top >= boxes[i - 1].bottom - 1)), boxes);
  await page.screenshot({ path: join(CAPTURES, `menu-phone-${theme}.png`) });
  check(`${label} menu: sem deslocamento lateral`, (await page.evaluate(overflowReport)).page <= 0);
  await page.keyboard.press("Escape");
  check(`${label} menu: Escape fecha e devolve o foco`,
    !(await menu.isVisible()) && (await button.evaluate((e) => e === document.activeElement)));
  await button.press("Enter");
  const wanted = menu.getByRole("link", { name: "Entidades" });
  const onWanted = () => wanted.evaluate((e) => e === document.activeElement);
  for (let i = 0; i < 6 && !(await onWanted()); i++) await page.keyboard.press("Tab");
  check(`${label} menu: Tab chega às ligações`, await onWanted());
  await page.keyboard.press("Enter");
  await page.waitForURL("**/empresas/");
  check(`${label} menu: ligação ativada pelo teclado`, true);
  await s.context.close();
}

async function checkAnchors(size) {
  const s = await session(size, "dark");
  const { page, label } = s;
  await s.open("/about/");
  const hashes = await page.locator(".indice a").evaluateAll((all) => all.map((a) => a.getAttribute("href")));
  check(`${label} metodologia: tem índice`, hashes.length >= 5, hashes);
  const clear = (hash) => page.evaluate((id) => {
    const heading = document.getElementById(id).getBoundingClientRect();
    const header = document.querySelector(".topo").getBoundingClientRect();
    return heading.top >= header.bottom && heading.bottom <= innerHeight;
  }, hash.slice(1));
  for (const hash of hashes) {
    await page.locator(`.indice a[href="${hash}"]`).click();
    check(`${label} metodologia ${hash}: título à vista`, await clear(hash));
    await s.open("/");
    await s.open(`/about/${hash}`);
    await page.evaluate(() => document.fonts.ready);
    check(`${label} metodologia ${hash}: à vista ao abrir`, await clear(hash));
  }
  await s.context.close();
}

/* ──────────── Theme ──────────── */

async function checkTheme(size) {
  const s = await session(size, null);
  const { page, label } = s;
  // The theme present when the body starts to exist is the first one painted.
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      window.firstTheme = document.documentElement.dataset.theme;
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  const first = () => page.evaluate(() => window.firstTheme);
  const toggle = async () => {
    if (size === "phone") await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("button", { name: /Mudar para o tema/ }).click();
    if (size === "phone") await page.keyboard.press("Escape");
  };
  await s.open("/");
  check(`${label} tema: escuro à chegada`, (await first()) === "dark" && (await themeOf(page)) === "dark");
  await toggle();
  check(`${label} tema: muda para claro`, (await themeOf(page)) === "light");
  await s.open("/politicos/5204/");
  check(`${label} tema: claro noutra página, sem clarão`, (await first()) === "light");
  await page.reload();
  check(`${label} tema: claro depois de recarregar`, (await first()) === "light");

  await page.evaluate(() => {
    document.documentElement.dataset.theme = "dark";
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: false }));
  });
  check(`${label} tema: um carregamento normal não reaplica`, (await themeOf(page)) === "dark");
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  check(`${label} tema: página restaurada da cache reaplica o guardado`, (await themeOf(page)) === "light");
  check(`${label} tema: o botão acompanha`, (await page.locator(".tema-texto").textContent()) === "Mudar para o tema escuro");
  await s.context.close();

  const blocked = await session(size, null);
  await blocked.page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get: () => { throw new Error("bloqueado"); } });
  });
  await blocked.open("/about/");
  check(`${blocked.label} tema: escuro sem armazenamento`, (await themeOf(blocked.page)) === "dark");
  await blocked.context.close();
}

/** A real Back when the browser keeps the page; the event above covers the rest. */
async function checkBackNavigation() {
  const s = await session("desktop", null);
  const { page } = s;
  await s.open("/about/");
  await page.evaluate(() => (window.kept = true));
  await s.open("/empresas/");
  await page.getByRole("button", { name: /Mudar para o tema claro/ }).click();
  await page.goBack({ waitUntil: "load" });
  check("tema: claro ao voltar atrás", (await themeOf(page)) === "light");
  console.log(`cache de retrocesso real: ${(await page.evaluate(() => window.kept === true)) ? "sim" : "não"}`);
  await s.context.close();
}

/* ──────────── Search ──────────── */

const searchState = (page) => page.evaluate(() => {
  const input = document.querySelector("[role=combobox]");
  const id = input.getAttribute("aria-activedescendant");
  const selected = [...document.querySelectorAll("[role=option][aria-selected=true]")];
  return {
    expanded: input.getAttribute("aria-expanded"),
    focused: document.activeElement === input,
    query: input.value,
    active: id,
    activeText: id ? document.getElementById(id)?.innerText.replace(/\s+/g, " ") : null,
    agree: selected.length === (id ? 1 : 0) && (!id || selected[0].id === id),
    status: document.querySelector(".pesquisa [role=status]").textContent,
    options: document.querySelectorAll("[role=option]").length,
    path: location.pathname,
  };
});

async function type(page, query) {
  await combobox(page).fill(query);
  await page.locator("[role=option], .pesquisa-aviso:not([hidden])").first().waitFor();
}

async function checkHomonyms(size, theme) {
  for (const pair of [[4968, 6029], [5011, 6034]]) {
    const [name, office] = INDEX.p.find(([id]) => id === pair[0]).slice(1);
    const texts = new Set();
    for (const id of pair) {
      const s = await session(size, theme);
      const { page } = s;
      const at = `${s.label} EpT ${id}`;
      await s.open("/adjudicantes/");
      await type(page, name);
      let state = await searchState(page);
      check(`${at}: nada escolhido à partida`, state.active === null && state.options === 2, state);
      for (let i = 0; i < 2 && state.active !== `pesquisa-p${id}`; i++) {
        await page.keyboard.press("ArrowDown");
        state = await searchState(page);
      }
      check(`${at}: opção com nome, cargo e n.º`,
        [name, office, `titular EpT ${id}`].every((part) => state.activeText?.includes(part)), state);
      check(`${at}: anúncio com nome, cargo e n.º`,
        [name, office, `titular EpT ${id}`].every((part) => state.status.includes(part)), state);
      check(`${at}: realce e anúncio de acordo`, state.agree && state.focused, state);
      texts.add(state.activeText);
      const clipped = await page.locator("[role=option] span").evaluateAll((all) =>
        all.filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > innerWidth).length);
      check(`${at}: identidade por inteiro`, clipped === 0, clipped);
      const contrast = await page.evaluate(contrastReport);
      check(`${at}: contraste na lista`, contrast.low.filter(([t]) => /EpT|Deputado/.test(t)).length === 0, contrast.low);
      const colours = await page.locator("[role=option], [role=option] *").evaluateAll((all) =>
        all.map((e) => getComputedStyle(e).backgroundColor));
      check(`${at}: nome sem marcador`, !colours.includes("rgb(255, 224, 102)"));
      if (id === pair[0]) await page.screenshot({ path: join(CAPTURES, `pesquisa-${id}-${size}-${theme}.png`) });
      await page.keyboard.press("Enter");
      await page.waitForURL(`**/politicos/${id}/`);
      check(`${at}: Enter abre a ficha certa`, (await page.locator("h1").innerText()).includes(name));
      await s.context.close();
    }
    check(`${size} ${theme} ${pair}: opções distintas`, texts.size === 2, [...texts]);
  }
}

async function checkKeyboard(size) {
  const s = await session(size, "dark");
  const { page, label } = s;
  const expectClosed = async (name, query) => {
    const state = await searchState(page);
    check(`${label} pesquisa: ${name}`,
      state.expanded === "false" && state.active === null && state.agree && state.focused &&
      state.query === query && state.path === "/about/" && !(await page.locator(".pesquisa-painel").isVisible()), state);
  };
  await s.open("/about/");
  await page.keyboard.press("/");
  check(`${label} pesquisa: barra dá o foco`, (await searchState(page)).focused);
  await page.keyboard.type("a/b");
  check(`${label} pesquisa: barra escreve-se no campo`, (await searchState(page)).query === "a/b");

  await type(page, "porto");
  let state = await searchState(page);
  check(`${label} pesquisa: lista cheia sem escolha`, state.options === 8 && state.active === null && state.expanded === "true", state);
  await page.keyboard.press("Enter");
  await expectClosed("Enter sem escolha só fecha", "porto");

  await page.keyboard.press("ArrowDown");
  check(`${label} pesquisa: seta reabre`, (await searchState(page)).expanded === "true");
  await page.keyboard.press("End");
  state = await searchState(page);
  check(`${label} pesquisa: End vai à última`, state.status.endsWith("8 de 8") && state.agree, state);
  const inView = () => page.evaluate(() => {
    const box = document.querySelector(".pesquisa-painel").getBoundingClientRect();
    const option = document.querySelector("[role=option][aria-selected=true]").getBoundingClientRect();
    return option.top >= box.top - 1 && option.bottom <= Math.min(box.bottom, innerHeight) + 1;
  });
  check(`${label} pesquisa: a última fica à vista`, await inView());
  const scrolls = await page.locator(".pesquisa-painel").evaluate((e) => e.scrollHeight - e.clientHeight);
  check(`${label} pesquisa: a lista desliza`, scrolls > 60, scrolls);
  await page.locator(".pesquisa-painel").evaluate((e) => (e.scrollTop = 0));
  await page.waitForFunction(() => !document.querySelector("[role=combobox]").hasAttribute("aria-activedescendant"));
  check(`${label} pesquisa: escolha fora de vista é limpa`, (await searchState(page)).agree);
  await page.keyboard.press("Enter");
  await expectClosed("Enter com escolha fora de vista só fecha", "porto");

  // Enter in the same task as the scroll, before any scroll event.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
  await page.evaluate(() => {
    document.querySelector(".pesquisa-painel").scrollTop = 0;
    document.querySelector("[role=combobox]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await expectClosed("Enter imediato após deslizar só fecha", "porto");

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  state = await searchState(page);
  check(`${label} pesquisa: Home vai à primeira`, state.status.endsWith("1 de 8") && state.agree, state);
  await page.keyboard.press("ArrowUp");
  check(`${label} pesquisa: seta para cima dá a volta`, (await searchState(page)).status.endsWith("8 de 8"));
  await page.keyboard.press("Backspace");
  state = await searchState(page);
  check(`${label} pesquisa: editar limpa a escolha`, state.active === null && state.agree && state.query === "port", state);

  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Tab");
  check(`${label} pesquisa: sair mantém só os controlos`, (await page.evaluate(() => document.activeElement.className)) === "pesquisa-botao");
  await page.keyboard.press("Shift+Tab");
  state = await searchState(page);
  check(`${label} pesquisa: voltar ao campo limpa a escolha`, state.focused && state.active === null && state.agree && state.expanded === "true", state);
  await page.keyboard.press("Escape");
  await expectClosed("Escape fecha", "port");

  const long = "Universidade ".repeat(20).trim();
  await type(page, long);
  check(`${label} pesquisa: aviso sem resultados`, (await page.locator(".pesquisa-aviso").innerText()).startsWith("Sem resultados"));
  const overflow = await page.evaluate(overflowReport);
  check(`${label} pesquisa: aviso longo cabe`, overflow.page <= 0 && overflow.out.length === 0, overflow);
  await page.screenshot({ path: join(CAPTURES, `pesquisa-vazia-${size}.png`) });

  await type(page, "porto");
  const option = page.locator("[role=option]").nth(2);
  const href = await option.getAttribute("href");
  await option.click();
  await page.waitForURL(`**${href}`);
  check(`${label} pesquisa: o rato abre a linha`, true);
  await s.context.close();
}

async function checkNetwork(size) {
  const s = await session(size, "light");
  const { page, label } = s;
  let mode = "fail";
  let requests = 0;
  let release;
  const held = new Promise((done) => (release = done));
  await page.route("**/search-index.json", async (route) => {
    requests++;
    if (mode === "fail") return route.fulfill({ status: 503, body: "" });
    if (mode === "malformed") return route.fulfill({ json: { v: 2, generatedAt: INDEX.generatedAt, p: "x" } });
    if (mode === "held") await held;
    return route.continue();
  });
  const notice = page.locator(".pesquisa-aviso");
  await s.open("/about/");
  await type(page, "porto");
  check(`${label} índice: falha é avisada`, (await notice.innerText()).includes("Não foi possível ler"));
  check(`${label} índice: falha não são zero resultados`, !(await notice.innerText()).includes("Sem resultados"));
  mode = "malformed";
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await notice.getByText("Não foi possível ler").waitFor();
  check(`${label} índice: conteúdo inválido é avisado`, (await searchState(page)).options === 0);
  mode = "ok";
  await combobox(page).evaluate((e) => (e.value = "Marina Sola"));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  check(`${label} índice: tentar de novo pelo teclado`, await page.getByRole("button", { name: "Tentar de novo" }).evaluate((e) => e === document.activeElement));
  await page.keyboard.press("Enter");
  await page.locator("[role=option]").first().waitFor();
  const state = await searchState(page);
  check(`${label} índice: nova tentativa usa a pesquisa atual`, state.options === 2 && state.focused, state);
  const before = requests;
  await type(page, "lisboa");
  await type(page, "braga");
  check(`${label} índice: um só pedido com sucesso`, requests === before, requests);

  mode = "held";
  await s.open("/about/");
  await combobox(page).fill("porto");
  await notice.getByText("A carregar").waitFor();
  await page.keyboard.press("Escape");
  release();
  await page.waitForResponse("**/search-index.json").catch(() => {});
  await page.waitForTimeout(400);
  check(`${label} índice: resposta tardia não reabre`, !(await page.locator(".pesquisa-painel").isVisible()));

  let releaseAgain;
  const heldAgain = new Promise((done) => (releaseAgain = done));
  await page.unroute("**/search-index.json");
  await page.route("**/search-index.json", async (route) => { await heldAgain; await route.continue(); });
  await s.open("/about/");
  await combobox(page).fill("porto");
  await combobox(page).fill("Marina Sola");
  releaseAgain();
  await page.locator("[role=option]").first().waitFor();
  await page.waitForTimeout(200);
  check(`${label} índice: fica a pesquisa mais recente`, (await searchState(page)).options === 2);
  await s.context.close();
}

/** Escape while the index is still being read, before and around the loading notice. */
async function checkLateRead(size, theme) {
  const s = await session(size, theme);
  const { page } = s;
  let held;
  await page.route("**/search-index.json", async (route) => {
    await held;
    await route.continue();
  });
  const dismissed = async (at, path, focused, leave) => {
    let release;
    held = new Promise((done) => (release = done));
    await s.open(path);
    await combobox(page).fill("Marina Sola");
    await leave();
    const closed = (state) => state.expanded === "false" && state.options === 0 && state.query === "Marina Sola" &&
      state.focused === focused && page.url() === origin + path;
    let state = await searchState(page);
    check(`${at}: fecha`, closed(state), state);
    const read = page.waitForResponse("**/search-index.json");
    release();
    await (await read).finished();
    await page.waitForTimeout(250);
    state = await searchState(page);
    check(`${at}: a resposta não reabre`, closed(state) && !(await page.locator(".pesquisa-painel").isVisible()), state);
    // The read did succeed: asking again answers without another one.
    await combobox(page).press("ArrowDown");
    check(`${at}: seta mostra os resultados`, (await searchState(page)).options === 2);
  };
  for (const path of ["/", "/about/", "/design/"]) {
    for (const delay of [0, 25, 75, 125]) {
      await dismissed(`${s.label} ${path} Escape aos ${delay} ms`, path, true, async () => {
        await page.waitForTimeout(delay);
        await page.keyboard.press("Escape");
      });
    }
  }
  await dismissed(`${s.label} Escape no botão`, "/about/", false, async () => {
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
  });
  await s.context.close();
}

/** An index with one bad part is refused whole; the real one answers the retry. */
async function checkPartialIndex(size) {
  const holder = (change) => ({ ...INDEX, p: INDEX.p.map((row) => (row[0] === 4968 ? change(row) : row)) });
  const { a: _, ...withoutAliases } = INDEX;
  const cases = {
    "sem a lista a": withoutAliases,
    "titular com três campos": holder((row) => row.slice(0, 3)),
    "titular sem a última contagem": holder((row) => row.slice(0, 6)),
    "contagem em texto": holder((row) => row.with(4, "bad")),
    "montante na célula reservada": holder((row) => row.with(3, 17801668)),
    "da versão anterior": { ...INDEX, v: 1 },
    "titular -4968": holder((row) => row.with(0, -4968)),
  };
  for (const [fault, json] of Object.entries(cases)) {
    const s = await session(size, "dark");
    const { page } = s;
    const name = `${fault} (${size})`;
    await page.route("**/search-index.json", (route) => route.fulfill({ json }));
    await s.open("/about/");
    await type(page, "José Luís Pereira Carneiro");
    const retry = page.getByRole("button", { name: "Tentar de novo" });
    await page.locator("[role=option]").or(retry).filter({ visible: true }).first().waitFor();
    let state = await searchState(page);
    check(`índice ${name}: é avisado, sem resultados`, state.options === 0 && state.expanded === "false" && (await retry.isVisible()), state);
    check(`índice ${name}: sem data no painel`, !(await page.locator(".pesquisa-painel .ds-fonte").isVisible()));
    await page.unroute("**/search-index.json");
    if (await retry.isVisible()) await retry.click();
    await page.locator("[role=option]").first().waitFor({ timeout: 5000 }).catch(() => {});
    const links = await page.locator("[role=option]").evaluateAll((all) => all.map((e) => e.getAttribute("href")).join());
    check(`índice ${name}: tentar de novo recupera`, links === "/politicos/4968/,/politicos/6029/", links);
    await s.context.close();
  }
}

/** The index must be from the day of the page's data; the browser cache is on. */
async function checkSnapshotDate(size) {
  const day = INDEX.generatedAt.slice(0, 10);
  for (const [name, time] of [["antigo", "2020-01-01T00:00:00.000Z"], ["futuro", "2099-01-01T00:00:00.000Z"]]) {
    const s = await session(size, "dark");
    const { page } = s;
    const notice = page.locator(".pesquisa-aviso");
    const stamp = page.locator(".pesquisa-painel .ds-fonte");
    indexTime = time;
    await s.open("/about/");
    check(`${size} índice ${name}: a página diz a sua data`, (await page.locator("[data-pesquisa]").getAttribute("data-snapshot")) === day);
    await combobox(page).fill("porto");
    await page.locator("[role=option], .pesquisa-aviso button").filter({ visible: true }).first().waitFor();
    let state = await searchState(page);
    check(`${size} índice ${name}: é avisado, sem resultados`, state.options === 0 && (await notice.innerText()).includes("Não foi possível ler"), state);
    check(`${size} índice ${name}: sem data no painel`, !(await stamp.isVisible()));
    indexTime = null;
    await combobox(page).evaluate((e) => (e.value = "Marina Sola"));
    const retry = page.getByRole("button", { name: "Tentar de novo" });
    if (await retry.isVisible()) await retry.click();
    await page.locator("[role=option]").first().waitFor({ timeout: 5000 }).catch(() => {});
    state = await searchState(page);
    check(`${size} índice ${name}: tentar de novo usa a pesquisa atual`, state.options === 2 && !(await notice.isVisible()), state);
    await s.context.close();
  }

  const s = await session(size, "dark");
  await s.open("/about/");
  await type(s.page, "Marina Sola");
  const year = INDEX.generatedAt.slice(0, 4);
  check(`${size} índice da mesma data: resultados datados`, (await searchState(s.page)).options === 2 &&
    (await s.page.locator(".pesquisa-painel .ds-fonte").innerText()).includes(year));
  await s.context.close();
}

async function checkFocusRing(theme) {
  const s = await session("desktop", theme);
  await s.open("/about/");
  await s.page.keyboard.press("/");
  const ring = await combobox(s.page).evaluate((e) => {
    const style = getComputedStyle(e);
    return [style.outlineStyle, style.outlineColor, parseFloat(style.outlineWidth)];
  });
  check(`${s.label} foco: anel do marcador`, ring[0] === "solid" && ring[1] === "rgb(255, 224, 102)" && ring[2] >= 2, ring);
  await s.context.close();
}

/* ──────────── Gallery ──────────── */

async function checkGallery(size) {
  const s = await session(size, "dark", { permissions: ["clipboard-read", "clipboard-write"] });
  const { page, label } = s;
  await s.open("/design/");
  const column = (suffix, key) => page.locator(`#tabela-entidades-${suffix} tbody tr:not([hidden]) [data-coluna=${key}]`)
    .evaluateAll((all) => all.map((e) => e.dataset.valor));
  const sort = (suffix, key) => page.locator(`#tabela-entidades-${suffix} th[data-coluna=${key}]`).getAttribute("aria-sort");
  const themes = await page.locator(".amostras").evaluateAll((all) =>
    all.map((e) => [...e.querySelectorAll(".amostra")].map((a) => [a.dataset.theme, getComputedStyle(a).backgroundColor]).join()));
  check(`${label} galeria: dois temas em cada exemplo`,
    themes.length >= 4 && themes.every((t) => t === "dark,rgb(7, 7, 8),light,rgb(250, 249, 246)"), themes);

  const published = await column("claro", "contracts");
  check(`${label} galeria: linhas publicadas`, published.length === 19, published.length);
  await page.locator("#tabela-entidades-escuro th[data-coluna=contracts] button").click();
  const sorted = (await column("escuro", "contracts")).map(Number);
  check(`${label} galeria: ordena por número`, sorted.every((n, i) => i === 0 || n <= sorted[i - 1]) && sorted[0] > sorted.at(-1), sorted);
  check(`${label} galeria: estado da ordenação`, (await sort("escuro", "contracts")) === "descending" && (await sort("escuro", "entity")) === "none");
  check(`${label} galeria: o outro exemplo não muda`,
    (await sort("claro", "contracts")) === "none" && JSON.stringify(await column("claro", "contracts")) === JSON.stringify(published));

  const chip = page.locator("#entidades-claro .ds-chip", { hasText: "Gestão" });
  await chip.click();
  const kinds = await column("claro", "link");
  check(`${label} galeria: filtra`, kinds.length === 2 && kinds.every((k) => k === "Gestão"), kinds);
  check(`${label} galeria: conta as linhas`, (await page.locator("#tabela-entidades-claro [data-estado]").innerText()) === "2 de 19 linhas");
  check(`${label} galeria: filtro invertido a tinta`, (await chip.evaluate((e) => getComputedStyle(e).backgroundColor)) === "rgb(21, 21, 22)");
  check(`${label} galeria: o outro filtro não muda`, (await column("escuro", "link")).length === 19);
  await page.locator("#entidades-claro .ds-chip", { hasText: "Participação social" }).click();
  check(`${label} galeria: filtro sem linhas`, await page.locator("#tabela-entidades-claro [data-vazio]").isVisible());
  await page.locator("#entidades-claro .ds-chip", { hasText: "Todas" }).click();

  await page.locator("#tab-entidades-escuro").focus();
  await page.keyboard.press("ArrowRight");
  const open = () => page.locator("[role=tabpanel]:not([hidden])").evaluateAll((all) => all.map((e) => e.id).join());
  check(`${label} galeria: separador pelo teclado`, (await open()) === "contratos-escuro,entidades-claro", await open());
  check(`${label} galeria: separador no endereço`, new URL(page.url()).search === "?tab-escuro=contratos-escuro", page.url());
  await page.screenshot({ path: join(CAPTURES, `design-contratos-${size}.png`), fullPage: true });
  await page.reload();
  check(`${label} galeria: separador depois de recarregar`, (await open()) === "contratos-escuro,entidades-claro");
  await page.goBack();
  check(`${label} galeria: separador ao voltar atrás`, (await open()) === "entidades-escuro,entidades-claro", await open());

  await page.locator(".amostra[data-theme=light] [data-copiar='501082522']").click();
  await page.locator(".amostra[data-theme=light] [data-copiado]").waitFor();
  check(`${label} galeria: copia só o identificador`, (await page.evaluate(() => navigator.clipboard.readText())) === "501082522");
  check(`${label} galeria: só o seu botão confirma`, (await page.locator("[data-copiado]").count()) === 1);
  await page.evaluate(() => (navigator.clipboard.writeText = () => Promise.reject(new Error("recusado"))));
  await page.locator(".amostra[data-theme=dark] [data-copiar='501082522']").click();
  await page.waitForFunction(() => getSelection().toString().includes("501082522"));
  check(`${label} galeria: sem confirmação falsa`, (await page.locator(".amostra[data-theme=dark] [data-copiado]").count()) === 0);
  check(`${label} galeria: tema do visitante intacto`, (await themeOf(page)) === "dark");
  await s.context.close();
}

/* ──────────── Charts ──────────── */

const EXAMPLES = [["escuro", "dark"], ["claro", "light"]];
const MEASURES = [["valor", "valueEUR", "valor_eur"], ["contratos", "count", "contratos"]];
const ACCENT = "rgb(255, 224, 102)";
const DATES = [STATS.generatedAt.slice(0, 10), STATS.corpus.lastContractDate];
const LAST_YEAR = String(STATS.corpus.contractYears[1]);
const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const inWords = ([year, month, day]) => `${Number(day)}\u00a0${MONTHS[month - 1]}\u00a0${year}`;
const [DATED, UNTIL] = DATES.map((d) => inWords(d.split("-")));
const cents = (n) => Math.round(n * 100) / 100;
const total = (key) => cents(ENTITY.activity.perYear.reduce((sum, y) => sum + y.supplier[key], 0));

/** What each chart must say, worked out here from the published file. */
function expectedMarks(chart, key) {
  if (chart === "anos") return ENTITY.activity.perYear.map((y) => [String(y.year), y.supplier[key]]);
  const top = ENTITY.activity.topBuyers.slice(0, 5).map((b) => [b.nif, b[key]]);
  return [...top, ["outros", cents(total(key) - top.reduce((sum, [, v]) => sum + v, 0))]];
}

function parseCsv(text) {
  const rows = [[]];
  for (const [, quoted, plain, end] of text.matchAll(/(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n)/g)) {
    rows.at(-1).push(quoted?.replaceAll('""', '"') ?? plain);
    if (end !== ",") rows.push([]);
  }
  const [head, ...lines] = rows.slice(0, -1);
  return lines.map((line) => Object.fromEntries(line.map((v, i) => [head[i], v])));
}

async function download(page, action) {
  const [file] = await Promise.all([page.waitForEvent("download"), action()]);
  return { name: file.suggestedFilename(), bytes: readFileSync(await file.path()) };
}

const plotIn = (page, id) => page.locator(`#${id} [data-medida]:not([hidden]) [data-grafico]`);

const marksIn = (page, id) => page.locator(`#${id}`).evaluate((figure) => {
  const seen = (selector) => [...figure.querySelectorAll(selector)].filter((e) => !e.closest("[hidden]"));
  return {
    marks: seen("[data-marca]").map((m) => {
      const bar = m.querySelector(".g-barra");
      return {
        key: m.dataset.marca, value: Number(m.dataset.valor), tip: m.dataset.tip,
        size: bar ? bar.getBoundingClientRect().width / bar.parentElement.getBoundingClientRect().width : m.getBBox().height,
      };
    }),
    table: seen("tbody tr").map((row) => Object.fromEntries([...row.cells].map((c) => [c.dataset.coluna, c.dataset.valor]))),
    shown: seen("tbody tr").map((row) => [...row.cells].map((c) => c.innerText.trim())),
    button: seen("[data-exportar]").map((b) => b.textContent).join(),
    sentence: seen(".g-frase").map((p) => p.textContent).join(),
    legend: seen(".g-legenda li").map((l) => l.textContent.trim()),
    source: figure.querySelector(".ds-fonte").textContent,
    pressed: figure.querySelector("[data-escolhe-medida][aria-pressed=true]")?.dataset.escolheMedida,
  };
});

/** Painted colours of marks, axes and legend against what is behind them. */
function markColours(id) {
  const figure = document.getElementById(id);
  const luminance = (color) => {
    const [r, g, b] = color.match(/[\d.]+/g).map((c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [x, y] = [luminance(a), luminance(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const card = getComputedStyle(figure).backgroundColor;
  const signs = { ".g-serie": "fill", ".g-segundo": "fill", ".g-parcial": "stroke", ".g-contorno": "stroke", ".g-eixo": "stroke" };
  const all = Object.entries(signs).flatMap(([selector, property]) => [...figure.querySelectorAll(selector)]
    .filter((e) => !e.closest("[hidden]")).map((e) => [selector, getComputedStyle(e)[property], e]));
  const low = all.flatMap(([selector, color, e]) => {
    const behind = e.matches(".g-barra") ? [getComputedStyle(e.parentElement).backgroundColor] : [card];
    return behind.map((b) => ratio(color, b)).filter((r) => r < 3).map((r) => [selector, +r.toFixed(2)]);
  });
  const painted = [...figure.querySelectorAll(".g-corpo *, .g-legenda *")].flatMap((e) => {
    const style = getComputedStyle(e);
    return [style.fill, style.stroke, style.color, style.backgroundColor];
  });
  return { count: all.length, low, painted };
}

async function checkChartRows(size, theme) {
  const s = await session(size, theme);
  const { page, label } = s;
  await s.open("/design/");
  for (const [suffix, own] of EXAMPLES) {
    for (const [measure, key, column] of MEASURES) {
      await page.locator(`#g-anos-${suffix} [data-escolhe-medida=${measure}]`).click();
      for (const chart of ["anos", "adj"]) {
        const id = `g-${chart}-${suffix}`;
        const at = `${label} ${id} ${measure}`;
        const wanted = expectedMarks(chart, key);
        await page.locator(`#${id} summary`).click();
        await page.locator(`#${id} tbody tr:visible`).first().waitFor();
        const now = await marksIn(page, id);
        const pairs = (rows, name) => rows.map((r) => [chart === "anos" ? r.ano : r.nif || "outros", Number(r[name])]);
        const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        check(`${at}: medida partilhada pelos gráficos do exemplo`, now.pressed === measure);
        check(`${at}: marcas = dados publicados`, same(now.marks.map((m) => [m.key, m.value]), wanted), now.marks);
        check(`${at}: tabela = marcas`, same(pairs(now.table, column), wanted), now.table);
        check(`${at}: a dica diz o que a tabela mostra`, now.marks.every((m, i) => {
          const [name, ...cells] = now.shown[i];
          return m.tip.startsWith(name) && m.tip.includes(cells[chart === "anos" ? 0 : 1]) && (chart === "anos" || m.tip.endsWith(cells[2]));
        }), [now.marks[0], now.shown[0]]);

        await page.locator(`#${id} [data-exportar]:visible`).click();
        const dialog = page.locator(`#${id} dialog`);
        const scope = await dialog.innerText();
        check(`${at}: âmbito antes de descarregar`, [`${wanted.length} linhas`, "Filtros", "Ordem", "BASE", DATED, measure === "valor" ? "Valor (€)" : "Contratos"]
          .every((part) => scope.includes(part)), scope);
        const box = await dialog.boundingBox();
        check(`${at}: âmbito dentro do ecrã`, box.x >= 0 && box.x + box.width <= SIZES[size].width && box.y >= 0 && box.y + box.height <= SIZES[size].height, box);
        const file = await download(page, () => dialog.getByRole("button", { name: "Descarregar CSV" }).click());
        const rows = parseCsv(file.bytes.toString("utf8"));
        check(`${at}: CSV = marcas`, same(pairs(rows, column), wanted), rows);
        check(`${at}: CSV com fonte e datas`, file.name.includes(measure) && rows.every((r) =>
          r.fonte === "Portal BASE" && r.data_dos_dados === DATES[0] && r.contratos_ate === DATES[1]), file.name);
        const address = page.url();
        await dialog.getByRole("button", { name: "Voltar ao gráfico" }).click();
        check(`${at}: voltar mantém a vista`, page.url() === address && !(await dialog.isVisible()) &&
          (await page.locator(`#${id} [data-exportar]:visible`).evaluate((e) => e === document.activeElement)));
        check(`${at}: o botão conta as linhas`, now.button === `Exportar CSV · ${wanted.length} linhas`, now.button);
        check(`${at}: frase com unidade, fonte e data`, now.sentence.includes("Universidade Católica Portuguesa") &&
          now.sentence.includes(measure === "valor" ? "em euros" : "Número de contratos") && ["BASE", DATED, UNTIL].every((part) => now.source.includes(part)) && now.legend.length === 2, now);

        const max = Math.max(...wanted.map(([, v]) => v));
        const whole = total(key);
        const tallest = Math.max(...now.marks.map((m) => m.size));
        check(`${at}: tamanhos em proporção`, now.marks.every((m) =>
          Math.abs(m.size - (chart === "anos" ? (m.value / max) * tallest : m.value / whole)) < (chart === "anos" ? 0.05 : 0.0002)), now.marks);
        if (chart === "adj" && measure === "contratos") {
          const [one, two] = now.marks.toSorted((x, y) => x.value - y.value).filter((m, i, all) => i === 0 || m.value !== all[0].value);
          check(`${at}: ${one.value}/${whole} e ${two.value}/${whole} distinguem-se`, Math.abs(two.size / one.size - two.value / one.value) < 0.1, [one, two]);
          const [first, second] = await Promise.all([one, two].map((m) => plotIn(page, id).locator(`[data-marca="${m.key}"] .g-calha`).screenshot()));
          check(`${at}: ${one.value}/${whole} e ${two.value}/${whole} pintam-se diferentes`, !first.equals(second));
        }
        const colours = await page.evaluate(markColours, id);
        check(`${at}: marcas e contornos a 3:1`, colours.count >= 6 && colours.low.length === 0, colours.low);
        check(`${at}: nenhuma marca com o marcador`, colours.painted.length > 40 && !colours.painted.includes(ACCENT));
      }
    }
    const contrast = await page.evaluate(contrastReport);
    check(`${label} ${suffix}: contraste com tabelas abertas`, contrast.low.length === 0, contrast.low);
    const targets = await page.evaluate(targetReport, ".g a, .g button, .g summary");
    check(`${label} ${suffix}: alvos com tabelas abertas`, targets.count > 40 && targets.small.length === 0, targets);
    const overflow = await page.evaluate(overflowReport);
    check(`${label} ${suffix}: nada sai do ecrã com tabelas abertas`, overflow.page <= 0 && overflow.out.length === 0, overflow);
    check(`${label} ${suffix}: tema do exemplo`, (await page.locator(`#g-anos-${suffix}`).evaluate((e) => e.closest("[data-theme]").dataset.theme)) === own);
  }
  await page.locator("#graficos").screenshot({ path: join(CAPTURES, `graficos-${size}-${theme}.png`) });
  await s.context.close();
}

const tipState = (page) => page.evaluate(() => {
  const tip = document.querySelector("[data-dica]");
  const box = tip.getBoundingClientRect();
  const ring = document.querySelector(".g-anel");
  const read = document.querySelector("[data-lida]");
  return {
    tips: document.querySelectorAll("[data-dica]").length, role: tip.getAttribute("role"), visible: !tip.hidden && box.width > 0, text: tip.textContent,
    inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
    background: getComputedStyle(tip).backgroundColor,
    figure: read?.closest("figure").id, key: read?.dataset.marca, fill: read && getComputedStyle(read).fill,
    ring: ring && getComputedStyle(ring).stroke,
    ink: ring && getComputedStyle(document.querySelector(".g-anel-tinta")).stroke,
    year: document.querySelector(".g-ano-lido")?.textContent,
    yearBack: ring && getComputedStyle(document.querySelector(".g-ano-fundo")).fill,
    layers: document.querySelectorAll(".g-lido").length,
  };
});

async function checkTip(size) {
  const s = await session(size, "dark");
  const { page, label } = s;
  await s.open("/design/?gt=g-anos-claro");
  for (const [suffix, ink] of [["escuro", "rgb(237, 237, 234)"], ["claro", "rgb(21, 21, 22)"]]) {
    const id = `g-anos-${suffix}`;
    const at = `${label} dica ${suffix}`;
    const plot = plotIn(page, id);
    const { marks } = await marksIn(page, id);
    // Focus arrives by keyboard, from the control just before the drawing.
    await page.locator(`#${id} [data-escolhe-medida=contratos]`).focus();
    await page.keyboard.press("Tab");
    check(`${at}: o gráfico é a paragem seguinte`, await plot.evaluate((e) => e === document.activeElement));
    let tip = await tipState(page);
    check(`${at}: o foco mostra a dica`, tip.visible && tip.inside && tip.text === marks[0].tip && tip.tips === 1 && tip.role === "status", tip);
    await page.keyboard.press("ArrowRight");
    check(`${at}: seta para a direita`, (await tipState(page)).key === "2013");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    check(`${at}: seta para a esquerda para no início`, (await tipState(page)).key === "2012");
    await page.keyboard.press("ArrowRight");
    tip = await tipState(page);
    check(`${at}: anel do marcador com fio de tinta, ano marcado, barra intacta`, tip.ring === ACCENT && tip.ink === ink &&
      tip.yearBack === ACCENT && tip.year === "2013" && tip.fill === ink && tip.layers === 1, tip);
    check(`${at}: cores do seu exemplo`, tip.background === ink && tip.figure === id, tip);
    await page.keyboard.press("End");
    tip = await tipState(page);
    const lastRow = await page.locator(`#g-anos-claro tbody tr:visible`).last().locator("td").allInnerTexts();
    check(`${at}: End dá o último ano, como a última linha`, tip.key === LAST_YEAR && tip.inside && tip.text.includes(lastRow[0].trim()) &&
      tip.text.includes(lastRow[1].trim()) && tip.text.includes("incompleto"), [tip, lastRow]);
    await page.screenshot({ path: join(CAPTURES, `dica-${size}-${suffix}.png`) });
    await page.keyboard.press("Home");
    check(`${at}: Home volta ao primeiro`, (await tipState(page)).key === "2012");
    await page.keyboard.press("Escape");
    tip = await tipState(page);
    check(`${at}: Escape fecha`, !tip.visible && tip.layers === 0 && tip.key === undefined, tip);

    const spot = await plot.evaluate((svg) => {
      const bar = svg.querySelector("[data-marca='2023']").getBoundingClientRect();
      return { x: bar.x + bar.width / 2, y: svg.getBoundingClientRect().y + 40 };
    });
    if (size === "phone") await page.touchscreen.tap(spot.x, spot.y);
    else await page.mouse.move(spot.x, spot.y);
    tip = await tipState(page);
    check(`${at}: basta a coluna do ano`, tip.visible && tip.inside && tip.key === "2023" && tip.text === marks[11].tip, tip);
    if (size === "phone") await page.touchscreen.tap(5, spot.y);
    else await page.mouse.move(2, spot.y);
    check(`${at}: fora do gráfico, fecha`, !(await tipState(page)).visible);

    const shares = plotIn(page, `g-adj-${suffix}`);
    await page.locator(`#g-adj-${suffix} [data-escolhe-medida=contratos]`).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("End");
    tip = await tipState(page);
    check(`${at}: barras horizontais pelo teclado`, tip.visible && tip.inside && tip.key === "outros" && tip.text.startsWith(`Outros ${ENTITY.activity.distinctBuyers - 5}`), tip);
    const halo = await shares.locator("[data-lida] .g-calha").evaluate((e) => [getComputedStyle(e).boxShadow, getComputedStyle(e.firstElementChild).fill]);
    check(`${at}: anel à volta da barra, sem a pintar`, halo[0].includes(ACCENT) && halo[1] !== ACCENT, halo);
    await page.keyboard.press("Escape");
  }
  await s.context.close();
}

/** The focus change that a tap or click causes must not close the tip it opened. */
async function checkTipAfterFocus(size) {
  const phone = size === "phone";
  const s = await session(size, "dark", { isMobile: phone });
  const { page } = s;
  const label = `${s.label} dica depois de mudar o foco`;
  await s.open("/design/");
  const press = (locator) => (phone ? locator.tap() : locator.click());
  const read = async (id, at) => {
    const mark = plotIn(page, id).locator("[data-marca]").nth(at);
    await mark.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(150);
    const spot = await mark.evaluate((e) => {
      const box = (e.querySelector(".g-calha") ?? e).getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.bottom - 4, key: e.dataset.marca, tip: e.dataset.tip };
    });
    if (phone) await page.touchscreen.tap(spot.x, spot.y);
    else await page.mouse.click(spot.x, spot.y);
    await page.waitForTimeout(150);
    const tip = await tipState(page);
    return [tip.visible && tip.inside && tip.figure === id && tip.key === spot.key && tip.text === spot.tip, [spot, tip]];
  };

  await press(page.locator("#g-anos-escuro [data-escolhe-medida=contratos]"));
  check(`${label}: medida, depois barra`, ...(await read("g-anos-escuro", 10)));
  check(`${label}: outra barra do mesmo gráfico`, ...(await read("g-anos-escuro", 7)));
  check(`${label}: barra de outro gráfico`, ...(await read("g-adj-escuro", 1)));
  check(`${label}: de volta ao primeiro`, ...(await read("g-anos-escuro", 3)));
  await press(page.locator("#g-anos-escuro summary"));
  await page.waitForFunction(() => location.search.includes("gt=g-anos-escuro"));
  check(`${label}: tabela, depois barra`, ...(await read("g-anos-escuro", 10)));
  await page.locator("#g-anos-claro summary").focus();
  check(`${label}: foco na tabela de outro gráfico, depois barra`, ...(await read("g-anos-escuro", 10)));
  await page.locator("#g-adj-escuro [data-medida]:not([hidden]) li a").first().focus();
  check(`${label}: foco no nome, depois a barra desse nome`, ...(await read("g-adj-escuro", 0)));

  // Focus that leaves what is being read still closes it.
  await page.keyboard.press("Tab");
  await page.locator("#g-adj-escuro summary").focus();
  check(`${label}: sair do gráfico fecha`, !(await tipState(page)).visible);
  await page.locator("#g-anos-escuro [data-escolhe-medida=contratos]").focus();
  await page.keyboard.press("Tab");
  check(`${label}: o teclado abre`, (await tipState(page)).visible);
  await page.keyboard.press("Tab");
  check(`${label}: Tab fecha o que o teclado abriu`, !(await tipState(page)).visible);
  await s.context.close();
}

/** Published entities at the edges of the share rules, worked out here from their files. */
const EDGES = ["511025971", "504134353", "500851875"].map((nif) => {
  const { activity } = JSON.parse(readFileSync(join(ROOT, `datasets/rollups/empresas/${nif}.json`), "utf8"));
  const five = activity.topBuyers.toSorted((a, b) => b.valueEUR - a.valueEUR || a.name.localeCompare(b.name, "pt")).slice(0, 5);
  const others = activity.distinctBuyers - five.length;
  const rows = (key) => {
    const whole = cents(activity.perYear.reduce((sum, y) => sum + y.supplier[key], 0));
    return [...five.map((b) => [b.nif, b[key]]), ...(others ? [["outros", cents(whole - five.reduce((sum, b) => sum + b[key], 0))]] : [])];
  };
  return { nif, others, contracts: activity.perYear.reduce((sum, y) => sum + y.supplier.count, 0), rows };
});

async function checkEdgeCases(size, theme) {
  const s = await session(size, theme, { permissions: ["clipboard-read", "clipboard-write"] });
  const { page, label } = s;
  await s.open("/design/");
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const [suffix] of EXAMPLES) {
    const charts = [...EDGES.map((e) => ({ ...e, id: `g-adj-${e.nif}-${suffix}`, measures: MEASURES })),
      { ...EDGES[2], id: `g-adj-${EDGES[2].nif}-contagem-${suffix}`, measures: MEASURES.slice(1) }];
    for (const { nif, id, others, contracts, rows, measures } of charts) {
      const named = [];
      check(`${label} ${id}: seletor`, (await page.locator(`#${id} [data-escolhe-medida]`).count()) === (measures.length > 1 ? 2 : 0));
      for (const [measure, key, column] of measures) {
        const at = `${label} ${id} ${measure}`;
        const wanted = rows(key);
        if (measures.length > 1) await page.locator(`#${id} [data-escolhe-medida=${measure}]`).click();
        if (!(await page.locator(`#${id} details`).evaluate((e) => e.open))) await page.locator(`#${id} summary`).click();
        await page.waitForFunction((wantedId) => new URL(location.href).searchParams.getAll("gt").includes(wantedId), id);
        const now = await marksIn(page, id);
        const pairs = (all) => all.map((r) => [r.nif || "outros", Number(r[column])]);
        named.push(now.marks.map((m) => m.key));
        check(`${at}: marcas = dados publicados`, same(now.marks.map((m) => [m.key, m.value]), wanted), now.marks);
        check(`${at}: tabela = marcas`, same(pairs(now.table), wanted), now.table);
        const positive = wanted.reduce((sum, [, v]) => sum + Math.max(v, 0), 0);
        check(`${at}: barras em proporção, nenhuma a zero ou menos`, now.marks.every((m) =>
          Math.abs(m.size - (m.value > 0 ? m.value / positive : 0)) < 0.0002), now.marks);
        check(`${at}: a dica diz o que a tabela mostra`, now.marks.every((m, i) =>
          [now.shown[i][0], now.shown[i][2], now.shown[i][3]].every((cell) => m.tip.includes(cell))), [now.marks, now.shown]);
        const legend = [
          wanted.some(([k, v]) => k !== "outros" && v > 0) && (measure === "valor" ? "parte do valor" : "parte dos contratos"),
          others > 0 && (others === 1 ? "o restante" : "restantes, em conjunto"),
          wanted.some(([, v]) => v <= 0) && "sem barra: zero ou menos",
        ].filter(Boolean);
        check(`${at}: legenda só do que há`, same(now.legend, legend), now.legend);

        await page.locator(`#${id} [data-exportar]:visible`).click();
        const dialog = page.locator(`#${id} dialog`);
        const words = `${await page.locator(`#${id} figcaption`).innerText()} ${await dialog.innerText()}`;
        check(`${at}: restantes só quando os há, e no singular quando é um`,
          words.includes("restantes") === others > 1 && words.includes("o restante") === (others === 1), words);
        check(`${at}: linhas no singular e no plural`, words.includes(wanted.length === 1 ? "1 linha, é um" : `${wanted.length} linhas, cada uma é um`), words);
        check(`${at}: contratos no singular e no plural`, !/\b1 contratos/.test(words) &&
          (measure !== "valor" || words.includes(contracts === 1 ? "do 1 contrato " : `dos ${contracts} contratos `)), words);
        const file = await download(page, () => dialog.getByRole("button", { name: "Descarregar CSV" }).click());
        check(`${at}: CSV = marcas`, file.name.includes(nif) && same(pairs(parseCsv(file.bytes.toString("utf8"))), wanted), file.name);
        await dialog.getByRole("button", { name: "Voltar ao gráfico" }).click();
        await page.locator(`#${id} [data-copiar-ligacao]`).click();
        await page.locator(`#${id}`).getByRole("button", { name: "Ligação copiada" }).waitFor();
        const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
        check(`${at}: ligação`, link.hash === `#${id}` && link.searchParams.getAll("gt").includes(id), link.href);
        await page.locator(`#${id}`).getByRole("button", { name: "Copiar ligação" }).waitFor();
      }
      check(`${label} ${id}: os mesmos nomes nas medidas`, named.every((keys) => same(keys, named[0])), named);
    }
    const contrast = await page.evaluate(contrastReport);
    check(`${label} casos-limite ${suffix}: contraste`, contrast.low.length === 0, contrast.low);
    const overflow = await page.evaluate(overflowReport);
    check(`${label} casos-limite ${suffix}: nada sai do ecrã`, overflow.page <= 0 && overflow.out.length === 0, overflow);
  }
  await page.locator("#casos-limite").screenshot({ path: join(CAPTURES, `casos-limite-${size}-${theme}.png`) });
  await s.context.close();
}

/** A chart that asks one question has no switch, and nothing else missing. */
async function checkSingleMeasure(size) {
  const s = await session(size, "dark");
  const { page, label } = s;
  // The other charts of the example are on Valor; this one has only counts.
  await s.open("/design/?med-escuro=valor");
  for (const [suffix] of EXAMPLES) {
    for (const chart of ["anos", "adj"]) {
      const id = `g-${chart}-contagem-${suffix}`;
      const at = `${label} ${id}`;
      const wanted = JSON.stringify(expectedMarks(chart, "count"));
      const pairs = (rows) => JSON.stringify(rows.map((r) => [chart === "anos" ? r.ano : r.nif || "outros", Number(r.contratos)]));
      check(`${at}: sem seletor`, (await page.locator(`#${id} [data-escolhe-medida]`).count()) === 0);
      check(`${at}: um desenho à vista`, (await page.locator(`#${id} [data-grafico]:visible`).count()) === 1);
      const now = await marksIn(page, id);
      check(`${at}: marcas = contagens publicadas`, JSON.stringify(now.marks.map((m) => [m.key, m.value])) === wanted && now.marks.some((m) => m.size > 0), now.marks);
      check(`${at}: frase e legenda`, now.sentence.includes("Número de contratos") && now.legend.length === 2, now);
      await page.locator(`#${id} summary`).click();
      await page.waitForFunction((wantedId) => location.search.includes(`gt=${wantedId}`), id);
      check(`${at}: tabela = marcas`, (await page.locator(`#${id} tbody tr:visible`).count()) === now.marks.length && pairs(now.table) === wanted, now.table);
      const button = page.locator(`#${id} [data-exportar]:visible`);
      check(`${at}: exportar à vista`, (await button.count()) === 1);
      if (!(await button.count())) continue;
      await button.click();
      const dialog = page.locator(`#${id} dialog`);
      check(`${at}: âmbito com a medida`, /Medida\s+Contratos/.test(await dialog.innerText()));
      const file = await download(page, () => dialog.getByRole("button", { name: "Descarregar CSV" }).click());
      check(`${at}: CSV = marcas`, file.name.includes("contagem-contratos") && pairs(parseCsv(file.bytes.toString("utf8"))) === wanted, file.name);
      await dialog.getByRole("button", { name: "Voltar ao gráfico" }).click();
      if (chart === "adj") continue;
      const svg = (await download(page, () => page.locator(`#${id} [data-imagem=svg]`).click())).bytes.toString("utf8");
      check(`${at}: SVG com a medida e as barras`, /· Contratos</.test(svg.replace(/<\/text><text[^>]*>/g, " ")) && (svg.match(/<rect/g) ?? []).length >= now.marks.length);
      const png = await download(page, () => page.locator(`#${id} [data-imagem=png]`).click());
      check(`${at}: PNG`, png.bytes.subarray(1, 4).toString() === "PNG" && png.bytes.length > 5000);
    }
  }
  await s.context.close();
}

async function checkChartAddress(size) {
  const s = await session(size, "light", { permissions: ["clipboard-read", "clipboard-write"] });
  const { page, label } = s;
  const pressed = () => page.locator("#graficos [data-escolhe-medida][aria-pressed=true]").evaluateAll((all) => all.map((e) => e.dataset.escolheMedida).join());
  const tables = () => page.locator("details[open]").evaluateAll((all) => all.map((e) => e.closest("figure").id).join());
  const until = (probe, value) => page.waitForFunction(([kind, wanted]) => {
    const all = kind === "gt" ? [...document.querySelectorAll("details[open]")].map((e) => e.closest("figure").id)
      : [...document.querySelectorAll("#graficos [data-escolhe-medida][aria-pressed=true]")].map((e) => e.dataset.escolheMedida);
    return all.join() === wanted;
  }, [probe, value], { timeout: 3000 }).catch(() => {});
  const VALUE = "valor,valor,valor,valor";
  const DARK_COUNT = "contratos,contratos,valor,valor";

  await s.open("/design/?theme=dark");
  check(`${label} medida: valor primeiro`, (await pressed()) === VALUE && (await tables()) === "");
  await page.locator("#g-adj-escuro [data-escolhe-medida=contratos]").click();
  check(`${label} medida: só o seu exemplo muda`, (await pressed()) === DARK_COUNT, await pressed());
  check(`${label} medida: no endereço`, new URL(page.url()).searchParams.get("med-escuro") === "contratos", page.url());
  await page.locator("#g-anos-escuro summary").click();
  await until("gt", "g-anos-escuro");
  await page.waitForFunction(() => location.search.includes("gt=g-anos-escuro"));
  await page.locator("#g-anos-claro summary").click();
  await page.waitForFunction(() => location.search.includes("gt=g-anos-claro"));
  check(`${label} tabela: cada exemplo tem a sua`, (await tables()) === "g-anos-escuro,g-anos-claro", await tables());
  await page.locator("#g-adj-claro summary").click();
  await page.waitForFunction(() => location.search.includes("gt=g-adj-claro"));
  await until("gt", "g-anos-escuro,g-adj-claro");
  check(`${label} tabela: uma de cada vez no exemplo`, (await tables()) === "g-anos-escuro,g-adj-claro", await tables());
  await page.reload();
  check(`${label} endereço: recarregar mantém medida e tabelas`, (await pressed()) === DARK_COUNT && (await tables()) === "g-anos-escuro,g-adj-claro");

  await page.locator("#g-anos-escuro [data-copiar-ligacao]").click();
  await page.getByRole("button", { name: "Ligação copiada" }).waitFor();
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  check(`${label} ligação: vista e gráfico, sem tema`, link.hash === "#g-anos-escuro" && link.searchParams.get("med-escuro") === "contratos" &&
    link.searchParams.getAll("gt").includes("g-anos-escuro") && !link.searchParams.has("theme"), link.href);

  const other = await session(size, null);
  await other.page.goto(link.href, { waitUntil: "load" });
  await other.page.waitForTimeout(300);
  const landed = await other.page.evaluate(() => {
    const figure = document.getElementById("g-anos-escuro");
    return {
      top: figure.getBoundingClientRect().top - document.querySelector(".topo").getBoundingClientRect().bottom,
      open: figure.querySelector("details").open,
      measure: figure.querySelector("[aria-pressed=true]").dataset.escolheMedida,
      theme: document.documentElement.dataset.theme,
    };
  });
  check(`${label} ligação: reabre no gráfico, no tema de quem abre`,
    landed.top >= -1 && landed.top < 60 && landed.open && landed.measure === "contratos" && landed.theme === "dark", landed);
  await other.context.close();

  await page.locator("#g-anos-escuro summary").click();
  await page.waitForFunction(() => !location.search.includes("g-anos-escuro"));
  const closed = new URL(page.url()).searchParams;
  check(`${label} tabela: fechar limpa só o seu estado`, closed.getAll("gt").join() === "g-adj-claro" && closed.get("med-escuro") === "contratos", page.url());

  await s.open("/design/");
  await page.locator("#g-anos-claro [data-escolhe-medida=contratos]").click();
  await page.locator("#tab-contratos-escuro").click();
  await page.goBack();
  check(`${label} recuar: desfaz o separador, mantém a medida`, (await pressed()) === "valor,valor,contratos,contratos" &&
    (await page.locator("#entidades-escuro").isVisible()));
  await page.goBack();
  check(`${label} recuar: desfaz a medida`, (await pressed()) === VALUE && new URL(page.url()).search === "");
  await page.goForward();
  await page.goForward();
  check(`${label} avançar: repõe medida e separador`, (await pressed()) === "valor,valor,contratos,contratos" &&
    (await page.locator("#contratos-escuro").isVisible()));
  await s.open("/design/?med-claro=libras&gt=nada");
  check(`${label} endereço: estado desconhecido volta ao início`, (await pressed()) === VALUE && (await tables()) === "");

  await page.evaluate(() => (navigator.clipboard.writeText = () => Promise.reject(new Error("recusado"))));
  await page.locator("#g-adj-claro [data-copiar-ligacao]").click();
  const manual = page.locator("#g-adj-claro .g-ligacao input");
  await manual.waitFor();
  check(`${label} ligação: sem confirmação falsa, texto selecionado`, (await manual.inputValue()).endsWith("#g-adj-claro") &&
    (await manual.evaluate((e) => e.selectionEnd - e.selectionStart === e.value.length)) &&
    (await page.getByRole("button", { name: "Ligação copiada" }).count()) === 0);
  await s.context.close();
}

async function checkChartImages(size) {
  const s = await session(size, "dark");
  const { page, label } = s;
  await s.open("/design/");
  const card = { escuro: "rgb(16, 16, 18)", claro: "rgb(255, 255, 255)" };
  for (const [suffix] of EXAMPLES) {
    for (const [measure, key] of MEASURES) {
      const most = Math.max(...ENTITY.activity.perYear.map((y) => y.supplier[key]));
      const peak = `máx. ${most.toLocaleString("pt-PT")}`;
      const id = `g-anos-${suffix}`;
      const at = `${label} imagem ${suffix} ${measure}`;
      await page.locator(`#${id} [data-escolhe-medida=${measure}]`).click();
      await plotIn(page, id).focus();
      await page.keyboard.press("End");
      const file = await download(page, () => page.locator(`#${id} [data-imagem=svg]`).click());
      const svg = file.bytes.toString("utf8");
      check(`${at}: SVG sem nada por resolver`, file.name.endsWith(`${measure}-${DATES[0]}.svg`) &&
        !/var\(|<script|<image|<foreignObject|\son\w+=|class=|https?:(?!\/\/www\.w3\.org\/2000\/svg")/.test(svg) &&
        (svg.match(/url\(data:font\/woff2/g) ?? []).length === 2 && !/url\((?!data:|['"]?#)/.test(svg), svg.replace(/base64,[^)]+/g, "").slice(0, 600));
      check(`${at}: SVG sem o anel de leitura`, !/#ffe066|255, 224, 102/i.test(svg));

      // Drawn alone, offline, by a browser that has never seen the site.
      const context = await browser.newContext({ offline: true, viewport: { width: 1000, height: 700 } });
      const alone = await context.newPage();
      await alone.setContent(`<body style="margin:0">${svg}</body>`);
      await alone.evaluate(() => document.fonts.ready);
      const drawn = await alone.evaluate(() => {
        const root = document.querySelector("svg");
        const frame = root.getBoundingClientRect();
        const texts = [...root.querySelectorAll("text")].filter((t) => getComputedStyle(t).display !== "none");
        return {
          text: texts.map((t) => t.textContent).join(" "),
          cut: texts.filter((t) => {
            const box = t.getBoundingClientRect();
            return box.left < frame.left || box.right > frame.right || box.top < frame.top || box.bottom > frame.bottom;
          }).map((t) => t.textContent),
          background: getComputedStyle(root.querySelector("rect")).fill,
          bars: [...root.querySelectorAll("svg rect[clip-path], svg rect:not([clip-path])")].length,
          broken: [...root.querySelectorAll("*")].flatMap((e) => ["fill", "clip-path"].map((a) => e.getAttribute(a)))
            .filter((v) => v?.startsWith("url(")).filter((v) => !root.querySelector(v.match(/#[^'")]+/)[0])),
        };
      });
      const says = ["Contratos por ano", "Universidade Católica Portuguesa", STATS.corpus.contractYears.join("–"), measure === "valor" ? "Valor (€)" : "· Contratos", peak,
        `${LAST_YEAR}: ano incompleto`, "BASE", DATED, UNTIL, "escrutina.pt"];
      check(`${at}: título, medida, legenda e fonte`, says.every((part) => drawn.text.includes(part)), says.filter((part) => !drawn.text.includes(part)));
      check(`${at}: nada cortado nem por ligar`, drawn.cut.length === 0 && drawn.broken.length === 0 && drawn.bars >= 15 && drawn.background === card[suffix], drawn);
      const cdp = await context.newCDPSession(alone);
      await cdp.send("DOM.enable");
      await cdp.send("CSS.enable");
      const { root } = await cdp.send("DOM.getDocument");
      const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "text" });
      const fonts = (await Promise.all(nodeIds.map((nodeId) => cdp.send("CSS.getPlatformFontsForNode", { nodeId })))).flatMap((r) => r.fonts);
      check(`${at}: letras do sítio sem rede`, fonts.length > 5 && fonts.every((f) => f.isCustomFont), fonts);

      const png = await download(page, () => page.locator(`#${id} [data-imagem=png]`).click());
      writeFileSync(join(CAPTURES, `${png.name.replace(".png", "")}-${size}-${suffix}.png`), png.bytes);
      const pixels = await alone.evaluate(async (data) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [image.width, image.height];
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        const { data: rgba } = context.getImageData(0, 0, image.width, image.height);
        let marked = 0;
        for (let i = 0; i < rgba.length; i += 4) if (Math.abs(rgba[i] - rgba[0]) > 120) marked++;
        const { width, height } = document.querySelector("svg").getBoundingClientRect();
        return { scale: [image.width / width, image.height / height], corner: [...rgba.slice(0, 3)].join(", "), marked: marked / (rgba.length / 4) };
      }, png.bytes.toString("base64"));
      check(`${at}: PNG do mesmo desenho`, pixels.scale.every((n) => n === 2) && card[suffix] === `rgb(${pixels.corner})` && pixels.marked > 0.05, pixels);
      await context.close();
    }
  }
  await s.context.close();
}

/* ──────────── Titular ──────────── */

/** Published titulares at the edges of the overlap rules. */
const TITULARES = {
  5204: "muitas entidades, e a mesma ligação em várias declarações",
  1855: "só ligações sem datas",
  85: "nenhuma entidade com contratos",
  5262: "cargos sobrepostos e um intervalo entre mandatos",
  3162: "a mesma ligação duas vezes na mesma declaração",
};
const AXIS = STATS.corpus.contractYears;
const holderFile = (id) => JSON.parse(readFileSync(join(ROOT, `datasets/rollups/politicos/${id}.json`), "utf8"));
const lisbon = (iso) => (iso ? new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Lisbon" }) : "");
const suppliersOf = (holder) => holder.companies.filter((c) => c.exposure)
  .toSorted((a, b) => b.exposure.contractCount - a.exposure.contractCount || a.displayName.localeCompare(b.displayName, "pt"));
/** Place of a day on the axis, 0 to 1, worked out in days. */
const placeOf = (day, after = 0) => {
  const [year, month, date] = day.split("-").map(Number);
  const from = Date.UTC(year, 0, 1);
  const part = (Date.UTC(year, month - 1, date + after) - from) / (Date.UTC(year + 1, 0, 1) - from);
  return Math.min(Math.max((year + part - AXIS[0]) / (AXIS[1] - AXIS[0] + 1), 0), 1);
};

const overlapIn = (page) => page.locator("#g-sob").evaluate((figure) => {
  const seen = (selector) => [...figure.querySelectorAll(selector)].filter((e) => !e.closest("[hidden]"));
  return {
    panels: seen("[data-painel] h4").map((h) => h.textContent.trim()),
    extent: seen(".g-ambito").map((p) => p.textContent).join(),
    marks: seen("[data-marca]").map((m) => {
      const plot = m.closest("svg").getBoundingClientRect();
      const bar = m.querySelector(".g-periodo")?.getBoundingClientRect();
      return {
        key: m.dataset.marca, lane: m.dataset.faixa, value: m.dataset.valor, tip: m.dataset.tip, text: [...m.querySelectorAll("text")].map((t) => t.textContent).join(" "),
        bar: bar && { from: (bar.left - plot.left) / plot.width, to: (bar.right - plot.left) / plot.width },
        closed: !!m.querySelector("[data-lado=fim]"),
        height: m.matches("rect") ? m.getBBox().height : null,
      };
    }),
    table: seen("tbody tr").map((row) => Object.fromEntries([...row.cells].map((c) => [c.dataset.coluna, c.dataset.valor ?? ""]))),
    state: figure.querySelector("[data-estado]").textContent,
    button: seen("[data-exportar]").map((b) => b.textContent).join(),
    accent: seen(".g-corpo *, .g-legenda *").some((e) => {
      const { fill, stroke } = getComputedStyle(e);
      return [fill, stroke].includes("rgb(255, 224, 102)");
    }),
  };
});

const LANES = { cargo: "Cargo público", ligacao: "Ligação declarada", contratos: "Contratos da entidade" };

/** The drawing, the table and the published file say the same, line by line. */
function checkOverlap(at, now, holder, shown) {
  const wanted = suppliersOf(holder).slice(0, shown);
  check(`${at}: entidades por n.º de contratos`, JSON.stringify(now.panels) === JSON.stringify(wanted.map((c) => c.displayName)), now.panels);
  check(`${at}: uma marca por linha da tabela`, now.marks.length === now.table.length && now.table.every((row, i) =>
    row.lane === LANES[now.marks[i].lane] && row.contracts === now.marks[i].value), [now.marks.length, now.table.length]);
  check(`${at}: chaves próprias`, new Set(now.marks.map((m) => m.key)).size === now.marks.length);
  check(`${at}: a dica diz o que a tabela diz`, now.table.every((row, i) => {
    const { tip } = now.marks[i];
    const parts = [row.detail, row.year, row.declarationId, ...[row.startDate, row.endDate].map((d) => d && inWords(d.split("-")))];
    return parts.every((part) => !part || tip.includes(part));
  }), now.marks[0]);
  const years = now.table.filter((r) => r.year).map((r) => [r.entity, Number(r.year), Number(r.contracts)]);
  check(`${at}: contagens por ano = ficheiro`, JSON.stringify(years) ===
    JSON.stringify(wanted.flatMap((c) => c.exposure.byYear.map(([year, count]) => [c.displayName, year, count]))), years.slice(0, 3));
  const links = now.table.filter((r) => r.lane === LANES.ligacao).map((r) => [r.entity, r.declarationId, r.startDate, r.endDate].join("|"));
  check(`${at}: ligações = ficheiro, com as datas declaradas`, JSON.stringify(links.toSorted()) === JSON.stringify(wanted.flatMap((c) =>
    c.links.map((l) => [c.displayName, l.declarationId, lisbon(l.declaredStartDate), lisbon(l.declaredEndDate)].join("|"))).toSorted()), links.slice(0, 3));
  check(`${at}: barras nas datas declaradas, abertas sem fim`, now.table.every((row, i) => {
    const { bar, closed, lane, text } = now.marks[i];
    if (lane === "contratos") return true;
    if (!row.startDate || (row.endDate && row.endDate < row.startDate)) return !bar && text.length > 0;
    const [from, to] = [placeOf(row.startDate), row.endDate ? placeOf(row.endDate, 1) : 1];
    if (to <= 0) return !bar && text.length > 0;
    return Math.abs(bar.from - from) < 0.003 && Math.abs(bar.to - to) < 0.003 && closed === !!row.endDate;
  }), now.table.find((row, i) => now.marks[i].lane !== "contratos" && row.startDate));
  check(`${at}: barras em proporção`, wanted.every((c) => {
    const own = now.marks.filter((m, i) => m.lane === "contratos" && now.table[i].entity === c.displayName);
    const most = Math.max(...own.map((m) => Number(m.value)));
    const tallest = Math.max(...own.map((m) => m.height));
    return own.every((m) => Math.abs(m.height / tallest - Number(m.value) / most) < 0.01);
  }));
  check(`${at}: nada a amarelo`, !now.accent);
}

async function checkTitular(size, theme, id) {
  const s = await session(size, theme);
  const { page } = s;
  const at = `${s.label} titular ${id} (${TITULARES[id]})`;
  const holder = holderFile(id);
  const total = suppliersOf(holder).length;
  const usual = Math.min(size === "phone" ? 2 : 4, total);
  const response = await s.open(`/politicos/${id}/`);
  await page.evaluate(() => document.fonts.ready);
  check(`${at}: responde 200`, response.status() === 200);
  check(`${at}: sem erros de tema`, (await themeOf(page)) === theme);
  const parts = await page.evaluate(() => ["h1", 'a[href*="entidadetransparencia"]', "#g-sob, .ds-nota", ".ds-stats", "[role=tablist]"]
    .map((selector) => Math.round(document.querySelector(`main ${selector.replaceAll(", ", ", main ")}`).getBoundingClientRect().top)));
  check(`${at}: identidade, sobreposição, resumo, separadores`, parts.every((y, i) => i === 0 || y >= parts[i - 1]), parts);

  if (total === 0) {
    check(`${at}: nenhum gráfico inventado`, (await page.locator("#g-sob, .g-svg").count()) === 0 &&
      (await page.locator("main .ds-nota").first().innerText()).startsWith("Nenhuma das entidades declaradas tem contratos"));
  } else {
    await page.locator("#g-sob summary").click();
    await page.waitForFunction(() => location.search.includes("gt=g-sob"));
    const now = await overlapIn(page);
    checkOverlap(at, now, holder, usual);
    check(`${at}: âmbito com o total`, now.extent === (usual < total ? `${usual} de ${total} entidades com contratos` : `${total} ${total === 1 ? "entidade" : "entidades"} com contratos`), now.extent);
    check(`${at}: linhas anunciadas`, now.button.endsWith(`${now.table.length} linhas`) && now.state === `${now.table.length} linhas`, [now.button, now.state]);
    const notes = await page.locator("#g-sob").innerText();
    check(`${at}: aviso junto do gráfico`, ["não mede influência nem causa", "não constitui, por si, indício de ilegalidade", "nenhum é do titular"].every((t) => notes.includes(t)));
    const offices = now.table.filter((r) => r.lane === LANES.cargo && r.entity === now.panels[0]).map((r) => [r.startDate, r.endDate].join());
    if (id === 1855) {
      const links = now.marks.filter((m) => m.lane === "ligacao");
      check(`${at}: três declarações em texto, nenhuma barra`, links.length === 3 && links.every((m) => !m.bar && m.text.includes("sem datas declaradas")), links);
    }
    if (id === 5262) check(`${at}: junta o sobreposto e guarda o intervalo`, offices.join(";") === "2023-09-15,2024-03-26;2024-05-01,2025-06-02", offices);
    if (id === 3162) {
      const repeated = now.marks.filter((m) => /\|\d+$/.test(m.key));
      check(`${at}: a linha repetida mantém-se`, repeated.length > 0, repeated.length);
    }
  }

  const tab = (name) => page.locator(`#tab-${name}`).click();
  for (const name of ["declaracoes", "empresas", "contratos", "cargos", "fontes"]) {
    await tab(name);
    const contrast = await page.evaluate(contrastReport);
    check(`${at} ${name}: contraste AA`, contrast.count > 20 && contrast.low.length === 0, contrast);
    const targets = await page.evaluate(targetReport, "a, button, input, summary, select");
    check(`${at} ${name}: alvos de 44 px`, targets.small.length === 0, targets);
    const overflow = await page.evaluate(overflowReport);
    check(`${at} ${name}: nada sai do ecrã`, overflow.page <= 0 && overflow.out.length === 0, overflow);
    if (name !== "empresas") continue;
    const rows = await page.locator("#tabela-entidades tbody tr").evaluateAll((all) => all.map((row) => [
      row.querySelector("[data-coluna=entity]").dataset.valor, Number(row.querySelector("[data-coluna=contracts]").dataset.valor),
      row.querySelector("svg")?.getAttribute("aria-label") ?? null, row.querySelectorAll("[data-ano-contado]").length,
    ]));
    check(`${at}: todas as entidades, também as sem contratos`, rows.length === holder.companies.length && rows.every(([name, count, label, bars]) => {
      const { exposure } = holder.companies.find((c) => c.displayName === name && (c.exposure?.contractCount ?? 0) === count) ?? {};
      if (!exposure) return count === 0 && label === null;
      const most = exposure.byYear.toSorted((a, b) => b[1] - a[1] || a[0] - b[0])[0];
      return bars === exposure.byYear.length && label.startsWith(`${AXIS.join("–")}: `) && label.endsWith(`máximo de ${most[1]} em ${most[0]}`);
    }), rows);
  }
  await tab("declaracoes");
  await page.screenshot({ path: join(CAPTURES, `titular-${id}-${size}-${theme}.png`), fullPage: true });
  await s.context.close();
}

/** Offices declared with different ends: [holder, role, start, end or none, how many]. */
const OFFICE_ENDS = [
  [6750, "Vogal Executivo", "2024-07-11", "", 4],
  [5343, "Deputado", "2024-03-26", "", 1],
  [4964, "Deputado", "2024-04-02", "2024-06-06", 1],
  [3610, "Vogal", "2025-11-11", "2026-04-30", 1],
  [5262, "Deputado", "2024-05-01", "2025-06-02", 1],
  [5322, "Deputado", "2024-03-27", "2025-03-25", 1],
  [5670, "Secretária de Estado Adjunta e da Justiça", "2024-04-05", "2025-06-05", 1],
  [7189, "Vereador", "2021-10-01", "2025-10-31", 1],
  [7189, "Vereador", "2025-11-01", "", 1],
  // Also declared with an end before the start, which is not shown.
  [1853, "Chefe de Gabinete", "2024-03-04", "", 1],
  [5113, "Deputado", "2024-03-26", "2025-06-02", 1],
  [5116, "Deputado", "2024-03-26", "", 1],
  [4151, "Deputado", "2024-03-26", "2024-06-24", 1],
  // Declared only with an end before the start: kept, and marked.
  [4151, "Deputado(a) ao Parlamento Europeu", "2024-07-15", "2024-06-24", 1],
  [21, "Presidente", "2024-02-09", "2024-02-08", 1],
];
const REVERSED = "fim declarado antes do início";

/** Header, chart, tip, table of the chart, its file and Cargos give an office the same end. */
async function checkOfficeEnds(size, [id, role, start, end, count]) {
  const s = await session(size, "light");
  const { page } = s;
  const at = `${s.label} titular ${id}: fim do cargo de ${start}`;
  await s.open(`/politicos/${id}/`);
  await page.locator("#tab-cargos").click();
  const listed = await page.locator("#tabela-cargos tbody tr").evaluateAll((all) => all.map((row) =>
    ["office", "startDate", "endDate", "note"].map((c) => row.querySelector(`[data-coluna=${c}]`)?.dataset.valor ?? "")));
  const note = end && end < start ? REVERSED : "";
  const own = listed.filter(([office, day]) => office === role && day === start);
  check(`${at}, em Cargos`, own.length === count && own.every((row) => row[2] === end && row[3] === note), listed);
  const overflow = await page.evaluate(overflowReport);
  check(`${at}: nada sai do ecrã`, overflow.page <= 0 && overflow.out.length === 0, overflow);
  await page.screenshot({ path: join(CAPTURES, `cargos-${id}-${size}.png`), fullPage: true });
  // The header names the office that starts last: the first line of Cargos without the mark, if there is one.
  const header = (await page.locator("main h1 + p").textContent()).trim();
  const named = listed.find((row) => !row[3]) ?? listed[0];
  const [latest, from, to] = named.slice(0, 3).map((cell, i) => (i && cell ? inWords(cell.split("-")) : cell));
  check(`${at}, no cabeçalho`, header.startsWith(`${latest} · `) && header.endsWith(to ? `${from} a ${to}${named[3] && ` · ${named[3]}`}` : `desde ${from}, sem data de fim declarada`), [header, named]);
  if (suppliersOf(holderFile(id)).length > 0) {
    await page.locator("#g-sob summary").click();
    const { marks, table, panels } = await overlapIn(page);
    const rows = table.map((row, i) => ({ ...row, mark: marks[i] })).filter((r) => r.lane === LANES.cargo && r.detail.startsWith(`${role} · `) && r.startDate === start);
    check(`${at}, na tabela do gráfico`, rows.length === count * panels.length && rows.every((r) => r.endDate === end && r.detail.includes(REVERSED) === !!note), rows);
    check(`${at}, na barra e na dica`, rows.every(({ mark }) => note ? !mark.bar && mark.tip.includes(note) && mark.text.includes(note) : mark.closed === !!end && Math.abs(mark.bar.to - (end ? placeOf(end, 1) : 1)) < 0.003 &&
      (end ? mark.tip.includes(inWords(end.split("-"))) : mark.tip.includes("sem data de fim"))), rows.map((r) => r.mark));
    await page.locator("#g-sob [data-exportar]:visible").click();
    const got = await download(page, () => page.locator("#g-sob dialog").getByRole("button", { name: "Descarregar CSV" }).click());
    const saved = parseCsv(got.bytes.toString("utf8")).filter((r) => r.lane === LANES.cargo && r.detail.startsWith(`${role} · `) && r.startDate === start);
    check(`${at}, no ficheiro`, saved.length === rows.length && saved.every((r) => r.endDate === end && r.detail.includes(REVERSED) === !!note), saved);
  }
  await s.context.close();
}

/** A case says what it leaves out, and marks it where it was. */
async function checkCaseOmissions(size) {
  const s = await session(size, "dark");
  for (const [id, questions, cut] of [
    ["2026-04-celia-marques-odraude", true, "Este enquadramento"],
    ["2026-04-rodrigues-pinheiro-territorio-xxi", false, "O objeto destes contratos"],
  ]) {
    await s.open(`/findings/${id}/`);
    const at = `${s.label} caso ${id}`;
    const notice = await s.page.locator("#omissoes").innerText();
    check(`${at}: o aviso diz o que falta`, ["montantes ou preços", "juízo", "algumas datas"].every((t) => notice.includes(t)) && notice.includes("algumas perguntas") === questions, notice);
    const paragraphs = await s.page.locator(".narrative p").allInnerTexts();
    check(`${at}: um parágrafo omitido deixa marca`, paragraphs.filter((p) => p === "[…]").length === 2, paragraphs);
    check(`${at}: nenhuma frase perde o que refere`, !paragraphs.some((p) => p.includes(cut)), paragraphs);
    await s.page.screenshot({ path: join(CAPTURES, `caso-${id}-${size}.png`), fullPage: true });
  }
  await s.context.close();
}

async function checkTitularControls(size) {
  const s = await session(size, "dark", { permissions: ["clipboard-read", "clipboard-write"] });
  const { page } = s;
  const at = `${s.label} titular 5204`;
  const holder = holderFile(5204);
  const total = suppliersOf(holder).length;
  const usual = size === "phone" ? 2 : 4;
  const shown = async () => (await overlapIn(page)).panels.length;
  const query = () => new URL(page.url()).searchParams;
  await s.open("/politicos/5204/");
  check(`${at}: ${usual} entidades à chegada`, (await shown()) === usual);
  const file = async () => {
    await page.locator("#g-sob [data-exportar]:visible").click();
    const dialog = page.locator("#g-sob dialog");
    const scope = await dialog.innerText();
    const got = await download(page, () => dialog.getByRole("button", { name: "Descarregar CSV" }).click());
    await dialog.getByRole("button", { name: "Voltar ao gráfico" }).click();
    return { scope, name: got.name, rows: parseCsv(got.bytes.toString("utf8")) };
  };
  const same = (rows, table) => rows.length === table.length && rows.every((row, i) => Object.entries(table[i]).every(([key, value]) => row[key] === value));
  for (const all of [false, true]) {
    if (all) {
      await page.getByRole("button", { name: `Mostrar ${total} entidades com contratos` }).click();
      check(`${at}: mostra todas, no endereço`, (await shown()) === total && query().get("sob") === "todas", page.url());
      checkOverlap(`${at} todas`, await overlapIn(page), holder, total);
    }
    const now = await overlapIn(page);
    const { scope, name, rows } = await file();
    check(`${at} ${all ? "todas" : usual}: ficheiro = tabela`, same(rows, now.table) && name.includes(all ? "sob-todas" : `sob-${usual}`), [name, rows[0], now.table[0]]);
    check(`${at} ${all ? "todas" : usual}: âmbito no ecrã de exportar`, scope.includes(now.extent) && scope.includes(`${rows.length} linhas`), scope);
  }
  await page.reload();
  check(`${at}: recarregar mantém todas`, (await shown()) === total);
  await page.getByRole("button", { name: "Mostrar menos" }).click();
  check(`${at}: volta a ${usual}`, (await shown()) === usual && !query().has("sob"));
  await page.goBack();
  check(`${at}: recuar repõe todas`, (await shown()) === total);
  await page.goForward();

  // Sorting the table does not change which rows belong to the part shown.
  await page.locator("#g-sob summary").click();
  await page.locator("#g-sob th[data-coluna=contracts] button").click();
  await page.getByRole("button", { name: `Mostrar ${total} entidades com contratos` }).click();
  await page.getByRole("button", { name: "Mostrar menos" }).click();
  const names = new Set((await overlapIn(page)).table.map((r) => r.entity));
  check(`${at}: ordenar não troca as linhas`, names.size === usual, [...names]);

  await page.locator("#g-sob [data-copiar-ligacao]").click();
  await page.locator("#g-sob").getByRole("button", { name: "Ligação copiada" }).waitFor();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const other = await session(size === "phone" ? "desktop" : "phone", null);
  await other.page.goto(link, { waitUntil: "load" });
  check(`${at}: a ligação mostra as mesmas entidades noutro ecrã`, (await overlapIn(other.page)).panels.length === usual, link);
  await other.context.close();

  const plot = page.locator("#g-sob [data-grafico]").first();
  await plot.focus();
  await page.keyboard.press("End");
  const tip = await page.evaluate(() => [document.querySelector("[data-dica]").textContent, document.querySelector(".g-ano-lido")?.textContent]);
  check(`${at}: End lê o último ano`, tip[0].startsWith(`${AXIS[1]} · `) && tip[0].endsWith("ano incompleto") && tip[1] === LAST_YEAR, tip);
  await page.keyboard.press("Home");
  check(`${at}: Home lê o primeiro cargo`, (await page.locator("[data-dica]").textContent()).startsWith("Cargo público: "));
  await page.keyboard.press("Escape");

  const svg = (await download(page, () => page.locator("#g-sob [data-imagem=svg]").click())).bytes.toString("utf8");
  const drawn = (await overlapIn(page)).panels;
  const words = svg.replace(/<\/text><text[^>]*>/g, " ");
  check(`${at}: SVG com os nomes das entidades à vista e só essas`, drawn.every((name) => words.includes(name.replaceAll("&", "&amp;"))) &&
    !words.includes(suppliersOf(holder)[usual].displayName) && words.includes(`${usual} de ${total} entidades`) && !/var\(|class=/.test(svg), words.replace(/base64,[^)]+/g, "").slice(-900));
  const png = await download(page, () => page.locator("#g-sob [data-imagem=png]").click());
  writeFileSync(join(CAPTURES, `sobreposicao-5204-${size}.png`), png.bytes);
  check(`${at}: PNG`, png.bytes.subarray(1, 4).toString() === "PNG" && png.bytes.length > 20_000);

  const rows = (table) => page.locator(`#tabela-${table} tbody tr:not([hidden])`).count();
  const chip = (name) => page.locator(".ds-chip").filter({ hasText: new RegExp(`^${name}`) });
  const without = holder.companies.filter((c) => !c.exposure);
  await chip("Sem contratos").click();
  check(`${at}: filtra pelas sem contratos`, (await rows("entidades")) === without.length &&
    (await rows("ligacoes")) === without.reduce((n, c) => n + c.links.length, 0) && query().get("com") === "0", page.url());
  await page.locator("#tab-contratos").click();
  check(`${at}: sem contratos, nenhum contrato`, (await rows("contratos")) === 0 && (await page.locator("#tabela-contratos [data-vazio]").isVisible()) &&
    (await page.locator("#tabela-contratos [data-estado]").innerText()).startsWith("0 de "));
  await chip("Gestão").click();
  const managed = holder.companies.filter((c) => c.tier === "B");
  await page.reload();
  check(`${at}: filtros mantidos ao recarregar`, (await rows("entidades")) === managed.filter((c) => !c.exposure).length && (await chip("Gestão").getAttribute("aria-pressed")) === "true");
  await chip("Com e sem contratos").click();
  check(`${at}: filtra por tipo`, (await rows("entidades")) === managed.length && query().get("lig") === "B" && !query().has("com"));
  await page.goBack();
  check(`${at}: recuar repõe o filtro`, query().get("com") === "0" && (await chip("Sem contratos").getAttribute("aria-pressed")) === "true");
  await chip("Todos os tipos").click();
  await chip("Com e sem contratos").click();
  check(`${at}: filtros limpos`, (await rows("entidades")) === holder.companies.length && !query().has("lig") && !query().has("com"));
  await s.open("/politicos/5204/#empresas");
  check(`${at}: #empresas antigo abre o separador`, await page.locator("#empresas").isVisible());
  await s.context.close();
}

/** Nothing about money in what a person's or a case's page sends: text, attributes, files. */
async function checkNoPersonMoney(size) {
  const s = await session(size, "light");
  const { page, label } = s;
  const cases = readdirSync(join(DIST, "findings"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `/findings/${e.name}/`);
  check(`${label}: dois casos publicados`, cases.length === 2, cases);
  for (const path of ["/politicos/", "/politicos/pagina/2/", ...Object.keys(TITULARES).map((id) => `/politicos/${id}/`), "/findings/", ...cases]) {
    await s.open(path);
    const found = (await page.content()).match(/.{0,40}(?:€|\beuros?\b|valueEUR|\btier\b|Exposição total).{0,20}/i);
    check(`${label} ${path}: sem dinheiro junto de pessoas`, !found, found?.[0]);
    check(`${label} ${path}: fonte e data`, (await page.locator("main .ds-fonte").first().innerText()).includes("dados de"));
    check(`${label} ${path}: sem deslocamento lateral`, (await page.evaluate(overflowReport)).page <= 0);
  }
  await s.open("/");
  const home = await page.locator("main").innerText();
  check(`${label} início: sem listas de pessoas por valor`, !/Maiores exposições|Movimentos|Todos os pares|\btier\b/i.test(home));
  for (const path of ["/empresas/501082522/", "/adjudicantes/501442600/"]) {
    await s.open(path);
    const table = page.locator("#tabela-titulares");
    check(`${label} ${path}: titulares sem valores`, (await table.locator("tbody tr").count()) > 0 && !/€/.test(await table.innerHTML()));
    const priced = await page.locator("main tr").evaluateAll((all) => all.filter((row) => row.textContent.includes("€") && row.querySelector('a[href^="/politicos/"]')).length);
    check(`${label} ${path}: nenhuma linha com valor nomeia um titular`, priced === 0, priced);
  }
  await s.context.close();
}

/** Every shared card exists, at the size the page says. */
async function checkPreviews() {
  const s = await session("desktop", "dark");
  for (const path of ["/", "/politicos/5204/", "/findings/2026-04-celia-marques-odraude/", "/findings/2026-04-rodrigues-pinheiro-territorio-xxi/"]) {
    await s.open(path);
    const meta = await s.page.locator("meta[property^='og:'], meta[name^='twitter:'], meta[name=description]").evaluateAll((all) => all.map((m) => m.content).join(" "));
    check(`partilha ${path}: texto sem dinheiro`, !/€|\beuros?\b/i.test(meta), meta);
    const image = readFileSync(join(DIST, new URL(await s.page.locator("meta[property='og:image']").getAttribute("content")).pathname));
    check(`partilha ${path}: imagem de 1200×630`, image.readUInt32BE(16) === 1200 && image.readUInt32BE(20) === 630 && image.length > 20_000);
  }
  await s.context.close();
}

/** Tabs and tables of the page bodies that keep their own markup for now. */
async function checkLegacyControls() {
  const s = await session("desktop", "dark");
  const { page } = s;
  await s.open("/empresas/501082522/");
  const old = page.locator("svg [data-tip]").first();
  await old.hover();
  const tip = await tipState(page);
  check("ficha: a dica serve os gráficos antigos", tip.visible && tip.inside && tip.text === (await old.getAttribute("data-tip")), tip);
  await page.mouse.move(2, 2);
  check("ficha: a dica fecha fora do gráfico", !(await tipState(page)).visible);
  const ids = await page.locator("[role=tab]").evaluateAll((all) => all.map((e) => e.getAttribute("aria-controls")));
  await page.goto(`${origin}/empresas/501082522/#${ids[1]}`);
  check("ficha: #separador antigo abre o painel", (await page.locator("[role=tabpanel]:not([hidden])").getAttribute("id")) === ids[1]);
  await page.locator("[role=tab]").first().click();
  const table = page.locator("[role=tabpanel]:not([hidden]) table[data-sortable]");
  check("ficha: 25 linhas por página", (await table.locator("tbody tr:visible:not(.row-rest)").count()) === 25);
  await table.locator("th[data-sort-key=valor] button").click();
  const values = await table.locator("tbody tr:visible:not(.row-rest)").evaluateAll((all) => all.map((e) => Number(e.dataset.valor)));
  check("ficha: ordena por valor", values.every((v, i) => i === 0 || v <= values[i - 1]) && values[0] > 0, values.slice(0, 5));
  await page.getByRole("button", { name: "seguinte" }).first().click();
  check("ficha: página seguinte", (await page.locator(".pager-range").first().innerText()).startsWith("26–"));
  await s.context.close();
}

try {
  for (const size of Object.keys(SIZES)) {
    for (const theme of THEMES) {
      for (const path of DELIVERED) await checkSurface(size, theme, path);
      await checkHomonyms(size, theme);
      await checkLateRead(size, theme);
      await checkChartRows(size, theme);
      await checkEdgeCases(size, theme);
      for (const id of Object.keys(TITULARES)) await checkTitular(size, theme, Number(id));
    }
    await checkLegacyRoutes(size);
    await checkTheme(size);
    await checkAnchors(size);
    await checkKeyboard(size);
    await checkGallery(size);
    await checkTip(size);
    await checkTipAfterFocus(size);
    await checkSingleMeasure(size);
    await checkChartAddress(size);
    await checkChartImages(size);
    await checkNetwork(size);
    await checkPartialIndex(size);
    await checkSnapshotDate(size);
    await checkTitularControls(size);
    for (const office of OFFICE_ENDS) await checkOfficeEnds(size, office);
    await checkCaseOmissions(size);
    await checkNoPersonMoney(size);
  }
  for (const theme of THEMES) {
    await checkPhoneMenu(theme);
    await checkFocusRing(theme);
  }
  await checkAlias();
  await checkUnlisted();
  await checkNavigation();
  await checkBackNavigation();
  await checkPreviews();
  await checkLegacyControls();
} catch (error) {
  check("execução completa", false, String(error?.stack ?? error));
} finally {
  await browser.close();
  server.close();
}

console.log(`${passed} verificações passaram, ${failures.length} falharam. Capturas em ${CAPTURES}`);
process.exitCode = failures.length || passed === 0 ? 1 : 0;
