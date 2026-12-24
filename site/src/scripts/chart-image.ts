/**
 * Draws a whole chart figure as one SVG that needs nothing else: title, measure,
 * every panel, legend and dated source, with resolved styles and its own fonts.
 */
const SVG = "http://www.w3.org/2000/svg";
const PAD = 16;
const MIN_WIDTH = 480;
const PNG_SCALE = 2;
const STYLES = [
  "fill", "stroke", "stroke-width", "stroke-dasharray", "stroke-linejoin", "paint-order", "clip-path", "display",
  "font-family", "font-size", "font-weight", "letter-spacing", "text-anchor",
];
const TITLE = { font: '700 16px "Arvo"', line: 22 };
const BODY = { font: '400 12px "IBM Plex Mono"', line: 17 };

type Attributes = Record<string, string | number>;

function element(name: string, attributes: Attributes, text = ""): SVGElement {
  const made = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) made.setAttribute(key, String(value));
  made.textContent = text;
  return made;
}

/** A copy without classes or behaviour: what CSS decided becomes attributes. */
function frozen(source: SVGElement): SVGElement {
  const copy = source.cloneNode(true) as SVGElement;
  copy.querySelectorAll(".g-lido").forEach((e) => e.remove());
  const originals = [source, ...source.querySelectorAll("*")].filter((e) => !e.closest(".g-lido"));
  [copy, ...copy.querySelectorAll("*")].forEach((e, i) => {
    const style = getComputedStyle(originals[i]!);
    for (const { name } of [...e.attributes]) {
      if (/^(class|style|role|tabindex|data-.*|aria-.*)$/.test(name)) e.removeAttribute(name);
    }
    for (const name of STYLES) {
      const value = style.getPropertyValue(name);
      const idle = (name === "display" && value !== "none") || (name === "clip-path" && value === "none");
      if (value && !idle) e.setAttribute(name, value.replaceAll('"', "'"));
    }
  });
  return copy;
}

async function dataUrl(path: string): Promise<string> {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`letra: ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  return `data:font/woff2;base64,${btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))}`;
}

/** The site's own @font-face rules, for the families and weights drawn. */
async function fontFaces(drawing: SVGElement): Promise<string> {
  const used = [...drawing.querySelectorAll("text")].map((t) => [
    t.getAttribute("font-family")!.split(",")[0]!.replace(/['"]/g, ""),
    Number(t.getAttribute("font-weight")),
  ] as const);
  const rules = [...document.styleSheets].flatMap((s) => [...s.cssRules]).filter((r) => r instanceof CSSFontFaceRule);
  const faces = rules.map(async ({ style }) => {
    const family = style.getPropertyValue("font-family").replace(/['"]/g, "");
    const weight = style.getPropertyValue("font-weight");
    const [from, to = from] = weight.split(" ").map(Number);
    if (!used.some(([f, w]) => f === family && w >= from! && w <= to!)) return "";
    const path = /url\("?([^")]+)"?\)/.exec(style.getPropertyValue("src"))![1]!;
    return `@font-face{font-family:"${family}";font-weight:${weight};src:url(${await dataUrl(path)}) format("woff2")}`;
  });
  return (await Promise.all(faces)).join("");
}

function textWidth(text: string, font: string): number {
  const context = document.createElement("canvas").getContext("2d")!;
  context.font = font;
  return context.measureText(text).width;
}

/** Breaks at ordinary spaces only; a date keeps its parts together. */
function wrap(text: string, font: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ")) {
    const longer = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && textWidth(longer, font) <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

async function compose(figure: HTMLElement): Promise<{ svg: string; width: number; height: number }> {
  await Promise.all([TITLE, BODY].map(({ font }) => document.fonts.load(font)));
  const text = (selector: string) => figure.querySelector(selector)!.textContent!.trim().replace(/[ \n]+/g, " ");
  const seen = <T extends Element>(selector: string) =>
    [...figure.querySelectorAll<T>(selector)].filter((e) => !e.closest("[hidden]"));
  const plots = seen<SVGSVGElement>(".g-corpo svg.g-svg");
  if (!plots.length) throw new Error("gráfico sem desenho");
  const measure = seen<HTMLElement>(".g-frase")[0]?.dataset.nomeMedida;
  const headings = [
    { text: `[ ${text(".ds-titulo")} ]`, colour: "--tinta", ...TITLE },
    { text: [figure.dataset.assunto, seen(".g-ambito")[0]!.textContent, measure].filter(Boolean).join(" · "), colour: "--tinta2", ...BODY },
  ];
  const source = { text: `[${text(".ds-fonte")}] escrutina.pt`, colour: "--tinta2", ...BODY };

  const words = [...headings, source].flatMap((h) => h.text.split(" ").map((word) => textWidth(word, h.font)));
  const inner = Math.ceil(Math.max(MIN_WIDTH, ...plots.map((p) => p.getBoundingClientRect().width), ...words));
  const colours = getComputedStyle(figure);
  const drawing = element("svg", {}) as SVGSVGElement;
  let y = PAD;

  const write = (content: string, x: number, top: number, font: string, colour: string) => {
    const [, weight, size, family] = /^(\d+) (\d+)px "(.+)"$/.exec(font)!;
    drawing.append(element("text", {
      x, y: top + Number(size), "font-family": `'${family}'`, "font-size": size!, "font-weight": weight!,
      fill: colours.getPropertyValue(colour).trim(),
    }, content));
  };
  const paragraph = (block: typeof source) => {
    for (const line of wrap(block.text, block.font, inner)) {
      write(line, PAD, y, block.font, block.colour);
      y += block.line;
    }
  };

  headings.forEach(paragraph);
  y += 10;
  for (const plot of plots) {
    const name = plot.closest("[data-painel]")?.querySelector("h4")?.textContent;
    if (name) paragraph({ text: name.trim(), colour: "--tinta", ...BODY });
    const { height } = plot.getBoundingClientRect();
    const panel = frozen(plot);
    for (const [key, value] of Object.entries({ x: PAD, y, width: inner, height, overflow: "visible" })) panel.setAttribute(key, String(value));
    drawing.append(panel);
    y += height + 12;
  }
  let x = 0;
  for (const item of seen<HTMLElement>(".g-legenda li")) {
    const label = item.textContent!.trim();
    const swatch = item.querySelector("svg")!;
    const width = 28 + textWidth(label, BODY.font);
    if (x > 0 && x + width > inner) {
      x = 0;
      y += BODY.line;
    }
    const copy = frozen(swatch);
    copy.setAttribute("x", String(PAD + x));
    copy.setAttribute("y", String(y + 1));
    drawing.append(copy);
    write(label, PAD + x + 28, y, BODY.font, "--tinta2");
    x += width + 18;
  }
  y += BODY.line + 8;
  paragraph(source);

  const [width, height] = [inner + 2 * PAD, Math.ceil(y + PAD - 4)];
  for (const [key, value] of Object.entries({ width, height, viewBox: `0 0 ${width} ${height}` })) drawing.setAttribute(key, String(value));
  drawing.prepend(
    element("style", {}, await fontFaces(drawing)),
    element("rect", { width, height, fill: colours.getPropertyValue("--sup").trim() }),
  );
  return { svg: new XMLSerializer().serializeToString(drawing), width, height };
}

export async function chartImage(figure: HTMLElement, type: string): Promise<Blob> {
  const { svg, width, height } = await compose(figure);
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  if (type === "svg") return blob;
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image(width, height);
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width * PNG_SCALE;
    canvas.height = height * PNG_SCALE;
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise((done, fail) => canvas.toBlob((png) => (png ? done(png) : fail(new Error("PNG vazio"))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}
