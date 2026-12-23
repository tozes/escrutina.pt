/**
 * Charts: which measure and table are open (always read from the address), the
 * tip, and the tools. The rows, marks and files were prepared at build time.
 */
import { announce } from "./announce";
import { chartImage } from "./chart-image";

const FEEDBACK_MS = 1600;

/* ──────────── Address ──────────── */

/** What a copied link may carry; each name may end in "-<group>". */
const SHARED = /^(tab|med|gt|sob|grp|q|tipo|lig|com|ord|page)(-|$)/;

const figures = () => [...document.querySelectorAll<HTMLElement>("[data-figura]")];
const measureParam = (figure: HTMLElement) => (figure.dataset.grupo ? `med-${figure.dataset.grupo}` : "med");
/** Read from the views: a chart with a single measure has no switch. */
const measuresOf = (figure: HTMLElement) =>
  [...new Set([...figure.querySelectorAll<HTMLElement>("[data-medida]")].map((view) => view.dataset.medida!))];

function measureOf(figure: HTMLElement): string {
  const all = measuresOf(figure);
  const wanted = new URL(location.href).searchParams.get(measureParam(figure));
  return all.find((m) => m === wanted) ?? all[0] ?? "";
}

function restore(): void {
  hideTip();
  const open = new URL(location.href).searchParams.getAll("gt");
  for (const figure of figures()) {
    const measure = measureOf(figure);
    for (const part of figure.querySelectorAll<HTMLElement>("[data-medida]")) part.hidden = part.dataset.medida !== measure;
    for (const button of figure.querySelectorAll<HTMLElement>("[data-escolhe-medida]")) {
      button.setAttribute("aria-pressed", String(button.dataset.escolheMedida === measure));
    }
    figure.querySelector("details")!.open = open.includes(figure.id);
    figure.querySelector<HTMLElement>(".g-ligacao")!.hidden = true;
  }
}

function go(change: (params: URLSearchParams) => void): void {
  const url = new URL(location.href);
  change(url.searchParams);
  history.pushState(null, "", url);
  restore();
}

function chooseMeasure(figure: HTMLElement, measure: string): void {
  if (measure === measureOf(figure)) return;
  const param = measureParam(figure);
  go((params) => (measure === measuresOf(figure)[0] ? params.delete(param) : params.set(param, measure)));
}

/** One open table per group; the other groups keep theirs. */
function showTable(figure: HTMLElement, open: boolean): void {
  const url = new URL(location.href);
  if (url.searchParams.getAll("gt").includes(figure.id) === open) return;
  const group = figures().filter((f) => f.dataset.grupo === figure.dataset.grupo).map((f) => f.id);
  go((params) => {
    const others = params.getAll("gt").filter((id) => !group.includes(id));
    params.delete("gt");
    for (const id of open ? [...others, figure.id] : others) params.append("gt", id);
  });
}

function shareUrl(figure: HTMLElement): string {
  const url = new URL(location.href);
  for (const name of [...url.searchParams.keys()]) if (!SHARED.test(name)) url.searchParams.delete(name);
  url.hash = figure.id;
  return url.href;
}

/* ──────────── Tip ──────────── */

const SVG = "http://www.w3.org/2000/svg";
const tip = document.querySelector<HTMLElement>("[data-dica]")!;
let read: Element | null = null;
/** A tip opened with the keyboard outlives pointer moves and scrolling. */
let byKeys = false;

const plotOf = (target: EventTarget | null) => (target as Element | null)?.closest?.("[data-grafico]") ?? null;
const marksOf = (plot: Element) => [...plot.querySelectorAll("[data-marca]")];

function hideTip(): void {
  tip.hidden = true;
  read?.removeAttribute("data-lida");
  document.querySelector(".g-lido")?.remove();
  read = null;
}

/** Ring and year go on top of the drawing; the mark itself is left alone. */
function highlight(mark: Element): void {
  mark.setAttribute("data-lida", "");
  if (!(mark instanceof SVGGraphicsElement)) return;
  const layer = document.createElementNS(SVG, "g");
  layer.setAttribute("class", "g-lido");
  const frame = (name: string, box: DOMRect, pad: number) => {
    const rect = document.createElementNS(SVG, "rect");
    const { x, y, width, height } = box;
    const sides = { class: name, x: x - pad, y: y - pad, width: width + 2 * pad, height: height + 2 * pad };
    for (const [key, value] of Object.entries(sides)) rect.setAttribute(key, String(value));
    layer.append(rect);
  };
  const svg = mark.ownerSVGElement!;
  svg.append(layer);
  frame("g-anel", mark.getBBox(), 2.75);
  frame("g-anel-tinta", mark.getBBox(), 1);
  const year = svg.querySelector(`[data-ano="${mark.getAttribute("data-marca")}"]`);
  if (!year) return;
  const label = year.cloneNode(true) as SVGTextElement;
  label.setAttribute("class", "g-ano-lido");
  label.removeAttribute("data-ano");
  layer.append(label);
  frame("g-ano-fundo", label.getBBox(), 2);
  layer.append(label);
}

/** Beside the pointer, or under the mark and its year; always inside the window. */
function place(target: Element, at?: { clientX: number; clientY: number }): void {
  const box = target.getBoundingClientRect();
  const bottom = target.closest(".g-svg")?.getBoundingClientRect().bottom ?? box.bottom;
  const { offsetWidth: width, offsetHeight: height } = tip;
  const x = at ? at.clientX + 14 : box.left + box.width / 2 - width / 2;
  let y = at ? at.clientY + 16 : bottom + 8;
  if (y + height > innerHeight - 8) y = (at ? at.clientY : box.top) - height - 12;
  const inside = (value: number, limit: number) => Math.max(8, Math.min(value, limit - 8));
  tip.style.left = `${inside(x, document.documentElement.clientWidth - width)}px`;
  tip.style.top = `${inside(y, innerHeight - height)}px`;
}

function showTip(target: Element, at?: { clientX: number; clientY: number }): void {
  byKeys = !at;
  if (read !== target) {
    hideTip();
    read = target;
    if (target.hasAttribute("data-marca")) highlight(target);
    // The tip is shared; its theme is the one around the chart being read.
    tip.dataset.theme = target.closest<HTMLElement>("[data-theme]")!.dataset.theme;
    tip.hidden = false;
    tip.textContent = target.getAttribute("data-tip");
  }
  place(target, at);
}

/** The nearest mark: first by column, then by height. */
function nearest(plot: Element, { clientX, clientY }: PointerEvent): Element | undefined {
  const gap = (value: number, from: number, to: number) => Math.max(from - value, value - to, 0);
  const distance = (mark: Element) => {
    const box = mark.getBoundingClientRect();
    return gap(clientX, box.left, box.right) * 1000 + gap(clientY, box.top, box.bottom);
  };
  return marksOf(plot).map((mark) => [distance(mark), mark] as const).sort((a, b) => a[0] - b[0])[0]?.[1];
}

function point(event: PointerEvent): void {
  const plot = plotOf(event.target);
  // Bodies not yet on the kit have bare [data-tip] marks.
  const target = plot ? nearest(plot, event) : (event.target as Element).closest?.("[data-tip]");
  if (target) showTip(target, event);
  else if (!byKeys) hideTip();
}

function readWithKeys(event: KeyboardEvent): void {
  if (event.key === "Escape") return hideTip();
  const plot = plotOf(event.target);
  if (!plot || event.target !== plot) return;
  const marks = marksOf(plot);
  const last = marks.length - 1;
  const now = read ? marks.indexOf(read) : -1;
  const next = { ArrowRight: Math.min(now + 1, last), ArrowLeft: Math.max(now - 1, 0), Home: 0, End: last }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  showTip(marks[next]!);
}

/**
 * A tip read with the keyboard goes with the focus. One opened by a pointer
 * stays through the focus change of its own tap or click, and closes when focus
 * leaves what is being read.
 */
function followFocus({ target, relatedTarget }: FocusEvent): void {
  const area = read && (plotOf(read) ?? read);
  const leaves = area?.contains(target as Node) && !area.contains(relatedTarget as Node | null);
  if (byKeys || leaves) hideTip();
}

function mountTip(): void {
  document.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse") point(event);
  });
  // A finger that scrolls ends in pointercancel; one that taps ends here.
  document.addEventListener("pointerup", point);
  document.addEventListener("keydown", readWithKeys);
  document.addEventListener("focusin", (event) => {
    const target = event.target as Element;
    if (!target.matches(":focus-visible")) return;
    const first = target.matches("[data-grafico]") ? marksOf(target)[0] : target.closest("[data-tip]:not([data-marca])");
    if (first) showTip(first);
  });
  document.addEventListener("focusout", followFocus);
  document.addEventListener("scroll", () => {
    if (!read) return;
    if (byKeys) place(read);
    else hideTip();
  }, true);
  window.addEventListener("resize", hideTip);
}

/* ──────────── Tools ──────────── */

function save(blob: Blob, name: string): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  announce(`Descarregado: ${name}`);
}

/** Says on the button itself what happened, for a moment. */
function answer(button: HTMLElement, text: string): void {
  button.dataset.texto ??= button.textContent!;
  button.textContent = text;
  announce(text);
  setTimeout(() => (button.textContent = button.dataset.texto!), FEEDBACK_MS);
}

async function copyLink(figure: HTMLElement, button: HTMLElement): Promise<void> {
  const url = shareUrl(figure);
  const manual = figure.querySelector<HTMLElement>(".g-ligacao")!;
  try {
    await navigator.clipboard.writeText(url);
    manual.hidden = true;
    answer(button, "Ligação copiada");
  } catch {
    const input = manual.querySelector("input")!;
    manual.hidden = false;
    input.value = url;
    input.select();
    announce("Não foi possível copiar. A ligação ficou selecionada.");
  }
}

function mountTools(figure: HTMLElement): void {
  const files = JSON.parse(figure.querySelector("[data-ficheiros]")!.textContent!) as Record<string, { name: string; csv: string }>;
  const file = () => files[measureOf(figure)]!;
  const dialog = figure.querySelector("dialog")!;

  async function image(button: HTMLElement, type: string): Promise<void> {
    try {
      save(await chartImage(figure, type), `${file().name}.${type}`);
    } catch {
      answer(button, "Não foi possível gerar a imagem");
    }
  }

  figure.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLElement>("button");
    if (!button) return;
    const { escolheMedida, imagem } = button.dataset;
    if (escolheMedida) chooseMeasure(figure, escolheMedida);
    else if (imagem) void image(button, imagem);
    else if (button.matches("[data-exportar]")) dialog.showModal();
    else if (button.matches("[data-voltar]")) dialog.close();
    else if (button.matches("[data-copiar-ligacao]")) void copyLink(figure, button);
    else if (button.matches("[data-descarregar]")) {
      save(new Blob([file().csv], { type: "text/csv;charset=utf-8" }), `${file().name}.csv`);
    }
  });
  const details = figure.querySelector("details")!;
  details.addEventListener("toggle", () => showTable(figure, details.open));
}

/** The browser jumped before the table or tab opened; land on the chart again. */
async function followAnchor(): Promise<void> {
  const [visit] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  const figure = figures().find((f) => f.id === location.hash.slice(1));
  if (!figure || visit?.type !== "navigate") return;
  await document.fonts.ready;
  figure.scrollIntoView();
}

export function mountCharts(): void {
  mountTip();
  if (!figures().length) return;
  figures().forEach(mountTools);
  window.addEventListener("popstate", restore);
  restore();
  void followAnchor();
}
