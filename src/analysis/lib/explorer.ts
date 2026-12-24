/**
 * Chart rows of the explorer. One function per chart returns the rows; the
 * marks, the tip, the table and the CSV are renderings of those same rows.
 * Ratios stay unrounded: rounding belongs to the text shown, never to a mark.
 */
import {
  isDataDate,
  isProtected,
  SOURCES,
  stampProblem,
  tableProblem,
  textProblem,
  type OpenColumn,
  type OpenRow,
  type ProtectedField,
  type ProtectedRow,
  type ProtectedScope,
  type Stamp,
} from "./person-guard.ts";

/** Order is the order of the switch; the first is the default. */
export const MEASURES = {
  valor: { label: "Valor (€)", column: "valor_eur" },
  contratos: { label: "Contratos", column: "contratos" },
} as const;
export type Measure = keyof typeof MEASURES;

const amountColumn = (measure: Measure): OpenColumn =>
  measure === "valor"
    ? { key: "valor_eur", label: "Valor (€)", type: "eur" }
    : { key: "contratos", label: "Contratos", type: "count" };

/** Contracts of an organisation: how many, and their net price, which corrections can turn negative. */
export interface Amount {
  count: number;
  valueEUR: number;
}

function amount(source: Amount, measure: Measure): number {
  const { count, valueEUR } = source;
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("gráfico: contagem inválida");
  if (!Number.isFinite(valueEUR)) throw new Error("gráfico: valor inválido");
  return measure === "valor" ? valueEUR : count;
}

/* ──────────── Years ──────────── */

export interface YearRow extends OpenRow {
  key: string;
  value: number;
  /** The data stops before the end of this year. */
  partial: boolean;
}

/** One row per year of the range; a year without contracts is a zero. */
export function yearRows(
  series: readonly (Amount & { year: number })[],
  [from, to]: readonly [number, number],
  measure: Measure,
  until: string,
): { columns: OpenColumn[]; rows: YearRow[] } {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from > to) throw new Error("gráfico: anos inválidos");
  if (!isDataDate(until) || until.length !== 10) throw new Error("gráfico: data dos dados inválida");
  const byYear = new Map(series.map((s) => [s.year, s]));
  if (byYear.size !== series.length) throw new Error("gráfico: ano repetido");
  if (series.some(({ year }) => !(year >= from && year <= to))) throw new Error("gráfico: ano fora do intervalo");

  const rows = Array.from({ length: to - from + 1 }, (_, i) => {
    const year = from + i;
    const value = amount(byYear.get(year) ?? { count: 0, valueEUR: 0 }, measure);
    const partial = until < `${year}-12-31`;
    return {
      key: String(year),
      value,
      partial,
      cells: {
        ano: String(year),
        [MEASURES[measure].column]: value,
        periodo: partial ? "incompleto" : "completo",
      },
    };
  });
  return {
    columns: [
      { key: "ano", label: "Ano", type: "date" },
      amountColumn(measure),
      { key: "periodo", label: "Período", type: "text" },
    ],
    rows,
  };
}

/* ──────────── Shares of a whole ──────────── */

export interface Part extends Amount {
  nif: string;
  name: string;
  href?: string;
}

export interface ShareRow extends OpenRow {
  key: string;
  value: number;
  /** Part of the sum of the rows above zero, 0 to 1; null for a net of zero or less. */
  share: number | null;
  rest: boolean;
}

export const SHARE_ITEMS = 5;
const REST_KEY = "outros";

/**
 * The largest parts by value, whatever their sign, and all the others in one
 * row. The selection does not follow the measure: the same names answer both
 * questions.
 *
 * Corrections can leave a row, or the others together, at zero or below. It
 * keeps its net value and has no share: shares are of the sum of the rows above
 * zero.
 */
export function shareRows(
  parts: readonly Part[],
  whole: Amount & { distinct: number },
  measure: Measure,
  noun: { key: string; label: string; rest: (n: number) => string },
): { columns: OpenColumn[]; rows: ShareRow[]; legend: { mark: Mark; label: string }[] } {
  // Money is summed in cents.
  const unit = measure === "valor" ? 100 : 1;
  const sum = (values: readonly number[]) => values.reduce((n, v) => n + Math.round(v * unit), 0) / unit;
  const known = [...parts]
    .sort((a, b) => b.valueEUR - a.valueEUR || a.name.localeCompare(b.name, "pt") || (a.nif < b.nif ? -1 : 1))
    .map((part) => ({ ...part, value: amount(part, measure) }));

  // Parts that were not given are known only by their number and joint net.
  const unknown = whole.distinct - known.length;
  if (!Number.isSafeInteger(unknown) || unknown < 0) throw new Error("gráfico: total de nomes inválido");
  const net = sum([amount(whole, measure), -sum(known.map((p) => p.value))]);
  if (unknown === 0 && net !== 0) throw new Error("gráfico: as partes não fecham o total");
  if (measure === "contratos" && net < 0) throw new Error("gráfico: as partes passam o total");

  const listed = known.slice(0, SHARE_ITEMS);
  const unlisted = whole.distinct - listed.length;
  const others = sum([amount(whole, measure), -sum(listed.map((p) => p.value))]);
  const total = sum([...listed.map((p) => p.value), others].filter((v) => v > 0));
  const row = (key: string, name: string, nif: string | null, value: number, href?: string): ShareRow => {
    const share = value > 0 ? value / total : null;
    return {
      key,
      value,
      share,
      rest: key === REST_KEY,
      cells: { [noun.key]: name, nif, [MEASURES[measure].column]: value, parte: share },
      ...(href && { hrefs: { [noun.key]: href } }),
    };
  };
  const rows = listed.map((p) => row(p.nif, p.name, p.nif, p.value, p.href));
  if (unlisted > 0) rows.push(row(REST_KEY, noun.rest(unlisted), null, others));

  return {
    columns: [
      { key: noun.key, label: noun.label, type: "text" },
      { key: "nif", label: "NIF", type: "identifier" },
      amountColumn(measure),
      { key: "parte", label: measure === "valor" ? "Parte do valor" : "Parte dos contratos", type: "share" },
    ],
    rows,
    legend: shareLegend(rows, measure, unlisted),
  };
}

/** Only what these rows draw. */
function shareLegend(rows: readonly ShareRow[], measure: Measure, others: number): { mark: Mark; label: string }[] {
  const legend: { mark: Mark; label: string }[] = [];
  if (rows.some((r) => !r.rest && r.value > 0)) legend.push({ mark: "serie", label: measure === "valor" ? "parte do valor" : "parte dos contratos" });
  if (rows.some((r) => r.rest)) legend.push({ mark: "segundo", label: others === 1 ? "o restante" : "restantes, em conjunto" });
  if (rows.some((r) => r.value <= 0)) legend.push({ mark: "vazia", label: "sem barra: zero ou menos" });
  return legend;
}

/* ──────────── Frame ──────────── */

/** Every way a mark may be drawn. There is no colour to choose. */
export const MARKS = ["serie", "parcial", "segundo", "vazia", "cargo", "ligacao", "riscas", "pontos", "referencia"] as const;
export type Mark = (typeof MARKS)[number];

interface ViewText {
  /** Absent when the chart answers a single question. */
  measure?: Measure;
  /**
   * Name of this part of the rows in the address, when the reader can ask for
   * more. The rows of each view are the first ones of the last view.
   */
  portion?: string;
  /** Replaces the chart's own extent while this view is on screen. */
  extent?: string;
  /** Whose figures these are, and their unit. */
  sentence: string;
  /** What the rows include and leave out, said before the download. */
  filter: string;
  order: string;
  legend: readonly { mark: Mark; label: string }[];
}

export type ChartProps = {
  /** Short name: "anos" becomes #g-anos. */
  id: string;
  /** Separates independent copies on one page, in ids and in the address. */
  group?: string;
  title: string;
  /** Period or selection, in brackets beside the title. */
  extent: string;
  subject: string;
  stamp: Stamp;
  /** Start of the name of every file. */
  file: string;
  /** What one row is, e.g. "um ano de assinatura". */
  unit: string;
} & (
  | { scope: "organisation"; views: readonly (ViewText & { columns: readonly OpenColumn[]; rows: readonly (OpenRow & { key: string })[] })[] }
  | { scope: ProtectedScope; views: readonly (ViewText & { columns: readonly ProtectedField[]; rows: readonly (ProtectedRow & { key: string })[] })[] }
);
export type ChartView = ChartProps["views"][number];

const blank = (text: unknown) => typeof text !== "string" || !text.trim();
const repeated = (values: readonly unknown[]) => new Set(values).size !== values.length;

function viewProblem(view: ChartView): string | null {
  if ([view.sentence, view.filter, view.order, view.extent ?? "x"].some(blank)) return "texto em falta";
  if (!view.legend?.length || view.legend.some((l) => blank(l.label) || !MARKS.includes(l.mark))) return "legenda inválida";
  if (!view.columns?.length || repeated(view.columns.map((c) => c.key))) return "colunas inválidas";
  if (!view.rows?.length) return "sem linhas";
  return view.rows.some((r) => blank(r.key)) || repeated(view.rows.map((r) => r.key)) ? "linhas sem chave própria" : null;
}

/** What a person's chart says, checked by the same guard as its table. */
function protectedProblem(chart: ChartProps): string | null {
  const texts = [chart.title, chart.extent, chart.subject, chart.unit];
  for (const view of chart.views) {
    if (view.measure) return "medida num gráfico com pessoas";
    texts.push(view.sentence, view.filter, view.order, ...view.legend.map((l) => l.label), ...(view.extent === undefined ? [] : [view.extent]));
    const rows = view.rows.map(({ cells, hrefs }) => ({ cells, ...(hrefs && { hrefs }) }));
    const problem = tableProblem({ caption: chart.title, empty: chart.title, columns: view.columns, rows });
    if (problem) return problem;
  }
  // An extent may be nothing but years.
  return texts.map((t) => (/^\d{4}–\d{4}$/.test(t) ? null : textProblem(t))).find(Boolean) ?? null;
}

const isMeasure = (name: string | undefined) => name !== undefined && Object.hasOwn(MEASURES, name);

/** Several views are either measures or growing parts of the same rows. */
function viewsProblem(views: readonly ChartView[]): string | null {
  if (views.some((v) => v.portion !== undefined)) {
    const all = views.at(-1)!.rows.map((r) => r.key);
    const valid = views.every((v, i) =>
      /^[a-z0-9]+$/.test(v.portion ?? "") && !v.measure && v.rows.length > (views[i - 1]?.rows.length ?? 0) &&
      v.rows.every((r, at) => r.key === all[at]));
    return valid && !repeated(views.map((v) => v.portion)) ? null : "partes inválidas";
  }
  const measures = views.map((v) => v.measure);
  return repeated(measures) || (measures.length > 1 && !measures.every(isMeasure)) ? "medidas inválidas" : null;
}

export function chartProblem(chart: ChartProps): string | null {
  const stamp = stampProblem(chart.stamp);
  if (stamp) return stamp;
  if ([chart.title, chart.extent, chart.subject, chart.unit].some(blank)) return "texto em falta";
  if (![chart.id, chart.file, chart.group ?? "x"].every((name) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name))) return "nome inválido";
  if (!chart.views?.length) return "sem linhas";
  for (const view of chart.views) {
    const problem = viewProblem(view);
    if (problem) return problem;
  }
  const views = viewsProblem(chart.views);
  if (views) return views;
  return isProtected(chart.scope) ? protectedProblem(chart) : null;
}

export function assertChart(chart: ChartProps): void {
  const problem = chartProblem(chart);
  if (problem) throw new Error(`design system: ChartFrame recusado (${problem})`);
}

/* ──────────── File ──────────── */

/** Quoted when needed; text a spreadsheet would run as a formula is disarmed. */
function csvField(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  const flat = Array.isArray(value) ? value.flat(Infinity).join(" ") : String(value);
  const text = /^[=+\-@\t\r]/.test(flat) ? `'${flat}` : flat;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The header, then the rows drawn in their order; each one carries its source and dates. */
export function chartCsvLines(view: ChartView, stamp: Stamp): string[] {
  const keys = view.columns.map((c) => c.key);
  const origin = [stamp.sources.map((s) => SOURCES[s]).join(" · "), stamp.date, stamp.until];
  const lines = [
    [...keys, "fonte", "data_dos_dados", "contratos_ate"],
    ...view.rows.map((r) => [...keys.map((k) => (r.cells as Record<string, unknown>)[k]), ...origin]),
  ];
  return lines.map((line) => line.map(csvField).join(",") + "\r\n");
}

export const chartCsv = (view: ChartView, stamp: Stamp): string => chartCsvLines(view, stamp).join("");
