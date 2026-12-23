/**
 * Browser checks against the built site (site/dist). Serves it locally, visits
 * the delivered screens in both themes at desktop and phone width, saves
 * captures in build/explorer/ and exits 1 on any failure.
 *
 *   CHROME=/path/to/chrome node site/tests/explorer.mjs
 */
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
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
    const [x, y] = [luminance(over(rgba(style.color), under)), luminance(under)];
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

async function checkNetwork() {
  const s = await session("desktop", "light");
  const { page } = s;
  let mode = "fail";
  let requests = 0;
  let release;
  const held = new Promise((done) => (release = done));
  await page.route("**/search-index.json", async (route) => {
    requests++;
    if (mode === "fail") return route.fulfill({ status: 503, body: "" });
    if (mode === "malformed") return route.fulfill({ json: { v: 1, generatedAt: INDEX.generatedAt, p: "x" } });
    if (mode === "held") await held;
    return route.continue();
  });
  const notice = page.locator(".pesquisa-aviso");
  await s.open("/about/");
  await type(page, "porto");
  check("índice: falha é avisada", (await notice.innerText()).includes("Não foi possível ler"));
  check("índice: falha não são zero resultados", !(await notice.innerText()).includes("Sem resultados"));
  mode = "malformed";
  await page.getByRole("button", { name: "Tentar de novo" }).click();
  await notice.getByText("Não foi possível ler").waitFor();
  check("índice: conteúdo inválido é avisado", (await searchState(page)).options === 0);
  mode = "ok";
  await combobox(page).evaluate((e) => (e.value = "Marina Sola"));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  check("índice: tentar de novo pelo teclado", await page.getByRole("button", { name: "Tentar de novo" }).evaluate((e) => e === document.activeElement));
  await page.keyboard.press("Enter");
  await page.locator("[role=option]").first().waitFor();
  const state = await searchState(page);
  check("índice: nova tentativa usa a pesquisa atual", state.options === 2 && state.focused, state);
  const before = requests;
  await type(page, "lisboa");
  await type(page, "braga");
  check("índice: um só pedido com sucesso", requests === before, requests);

  mode = "held";
  await s.open("/about/");
  await combobox(page).fill("porto");
  await notice.getByText("A carregar").waitFor();
  await page.keyboard.press("Escape");
  release();
  await page.waitForResponse("**/search-index.json").catch(() => {});
  await page.waitForTimeout(400);
  check("índice: resposta tardia não reabre", !(await page.locator(".pesquisa-painel").isVisible()));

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
  check("índice: fica a pesquisa mais recente", (await searchState(page)).options === 2);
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
async function checkPartialIndex() {
  const holder = (change) => ({ ...INDEX, p: INDEX.p.map((row) => (row[0] === 4968 ? change(row) : row)) });
  const { a: _, ...withoutAliases } = INDEX;
  const cases = {
    "sem a lista a": withoutAliases,
    "titular com três campos": holder((row) => row.slice(0, 3)),
    "contagem em texto": holder((row) => row.with(4, "bad")),
    "titular -4968": holder((row) => row.with(0, -4968)),
  };
  for (const [name, json] of Object.entries(cases)) {
    const s = await session("desktop", "dark");
    const { page } = s;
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
async function checkSnapshotDate() {
  const day = INDEX.generatedAt.slice(0, 10);
  for (const [name, time] of [["antigo", "2020-01-01T00:00:00.000Z"], ["futuro", "2099-01-01T00:00:00.000Z"]]) {
    const s = await session("desktop", "dark");
    const { page } = s;
    const notice = page.locator(".pesquisa-aviso");
    const stamp = page.locator(".pesquisa-painel .ds-fonte");
    indexTime = time;
    await s.open("/about/");
    check(`índice ${name}: a página diz a sua data`, (await page.locator("[data-pesquisa]").getAttribute("data-snapshot")) === day);
    await combobox(page).fill("porto");
    await page.locator("[role=option], .pesquisa-aviso button").filter({ visible: true }).first().waitFor();
    let state = await searchState(page);
    check(`índice ${name}: é avisado, sem resultados`, state.options === 0 && (await notice.innerText()).includes("Não foi possível ler"), state);
    check(`índice ${name}: sem data no painel`, !(await stamp.isVisible()));
    indexTime = null;
    await combobox(page).evaluate((e) => (e.value = "Marina Sola"));
    const retry = page.getByRole("button", { name: "Tentar de novo" });
    if (await retry.isVisible()) await retry.click();
    await page.locator("[role=option]").first().waitFor({ timeout: 5000 }).catch(() => {});
    state = await searchState(page);
    check(`índice ${name}: tentar de novo usa a pesquisa atual`, state.options === 2 && !(await notice.isVisible()), state);
    await s.context.close();
  }

  const s = await session("desktop", "dark");
  await s.open("/about/");
  await type(s.page, "Marina Sola");
  const year = INDEX.generatedAt.slice(0, 4);
  check("índice da mesma data: resultados datados", (await searchState(s.page)).options === 2 &&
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

/** Tabs and tables of the page bodies that keep their own markup for now. */
async function checkLegacyControls() {
  const s = await session("desktop", "dark");
  const { page } = s;
  await s.open("/empresas/501082522/");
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
    }
    await checkLegacyRoutes(size);
    await checkTheme(size);
    await checkAnchors(size);
    await checkKeyboard(size);
    await checkGallery(size);
  }
  for (const theme of THEMES) {
    await checkPhoneMenu(theme);
    await checkFocusRing(theme);
  }
  await checkAlias();
  await checkUnlisted();
  await checkNavigation();
  await checkBackNavigation();
  await checkNetwork();
  await checkPartialIndex();
  await checkSnapshotDate();
  await checkLegacyControls();
} catch (error) {
  check("execução completa", false, String(error?.stack ?? error));
} finally {
  await browser.close();
  server.close();
}

console.log(`${passed} verificações passaram, ${failures.length} falharam. Capturas em ${CAPTURES}`);
process.exitCode = failures.length || passed === 0 ? 1 : 0;
