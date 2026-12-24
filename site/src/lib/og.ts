/**
 * Social previews: Satori (tree to SVG) and resvg (SVG to PNG), at build time.
 * Names, counts and dates only. Colours are the dark theme of tokens.css.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import type { CaseSummary } from "../../../src/analysis/lib/case-summary";
import { DISCLAIMER, formatCount, formatDataDate } from "./ui";

const FONTS_DIR = join(process.cwd(), "src", "assets", "fonts");
/** Satori reads TrueType only: the same letters as public/fonts, unpacked. */
const font = (name: string, file: string, weight: 400 | 700) =>
  ({ name, data: readFileSync(join(FONTS_DIR, file)), style: "normal", weight }) as const;

const WIDTH = 1200;
const HEIGHT = 630;
const PAPER = "#070708";
const INK = "#EDEDEA";
const SOFT = "#A5A5A0";
const RULE = "#3A3A3E";

type Style = Record<string, string | number>;
interface Node {
  type: "div";
  props: { style: Style; children?: string | Node[] };
}
const box = (style: Style, children?: string | Node[]): Node => ({ type: "div", props: { style: { display: "flex", ...style }, children } });

async function card(kind: string, body: Node[], foot: string): Promise<Uint8Array<ArrayBuffer>> {
  const svg = await satori(
    box({ width: "100%", height: "100%", flexDirection: "column", padding: "52px 64px", background: PAPER, color: INK, fontFamily: "IBM Plex Mono", fontSize: 24 }, [
      box({ justifyContent: "space-between", paddingBottom: 22, borderBottom: `1px solid ${RULE}` }, [
        box({ fontFamily: "Arvo", fontWeight: 700, fontSize: 28 }, "[ escrutina.pt ]"),
        box({ color: SOFT }, kind),
      ]),
      box({ flex: 1, flexDirection: "column", justifyContent: "center" }, body),
      box({ paddingTop: 20, borderTop: `1px solid ${RULE}`, color: SOFT, fontSize: 19, lineHeight: 1.45 }, foot),
    ]) as unknown as Parameters<typeof satori>[0],
    { width: WIDTH, height: HEIGHT, fonts: [font("Arvo", "Arvo-Bold.ttf", 700), font("IBM Plex Mono", "IBMPlexMono-Regular.ttf", 400)] },
  );
  return Uint8Array.from(new Resvg(svg, { fitTo: { mode: "width", value: WIDTH } }).render().asPng());
}

const heading = (text: string, size: number) => box({ fontFamily: "Arvo", fontWeight: 700, fontSize: size, lineHeight: 1.2 }, text);

/** Home, lists and every page without a preview of its own. */
export function renderDefaultOg(): Promise<Uint8Array<ArrayBuffer>> {
  return card("dados públicos", [
    heading("Declarações de titulares de cargos políticos e contratos públicos", 62),
    box({ marginTop: 30, color: SOFT }, "Entidade para a Transparência · Portal BASE · Parlamento"),
  ], DISCLAIMER);
}

export function renderFindingOg(c: CaseSummary): Promise<Uint8Array<ArrayBuffer>> {
  const named = (label: string, name: string) =>
    box({ marginTop: 14 }, [box({ width: 150, flexShrink: 0, color: SOFT }, label), box({ flex: 1 }, name)]);
  const contracts = `${formatCount(c.contracts)} ${c.contracts === 1 ? "contrato" : "contratos"} da entidade`;
  return card("caso publicado", [
    heading(c.title, c.title.length > 70 ? 36 : 56),
    box({ height: 14 }),
    named("Titular", c.holderName),
    named("Entidade", c.entityName),
    named("Contratos", [contracts, c.years?.join("–")].filter(Boolean).join(" · ")),
    named("Dados", `EpT · BASE · extração de ${formatDataDate(c.extractedDate)}`),
  ], DISCLAIMER);
}
