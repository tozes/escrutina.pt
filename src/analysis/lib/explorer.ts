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
  /** Part of the sum of the positive parts, 0 to 1; null without a bar or when that sum is zero. */
  share: number | null;
  rest: boolean;
  /** False for a net of zero or less: in the table and the file, not in the drawing. */
  drawn: boolean;
}

export const SHARE_ITEMS = 5;
const REST_KEY = "outros";

/**
 * The largest parts by value and the others together. The selection does not
 * follow the measure: the same names answer both questions.
 *
 * Corrections can leave a part at zero or below. Such a part has no share and
 * no bar: it keeps its own row with its net value, the label of the others
 * counts it, and the shares are of the sum of the positive parts. Every row
 * together still closes the published total, to the cent.
 */
export function shareRows(
  parts: readonly Part[],
  whole: Amount & { distinct: number },
  measure: Measure,
  noun: { key: string; label: string; rest: (n: number) => string },
): { columns: OpenColumn[]; rows: ShareRow[] } {
  // Money is summed in cents.
  const unit = measure === "valor" ? 100 : 1;
  const sum = (values: readonly number[]) => values.reduce((n, v) => n + Math.round(v * unit), 0) / unit;
  const known = [...parts]
    .sort((a, b) => b.valueEUR - a.valueEUR || a.name.localeCompare(b.name, "pt") || (a.nif < b.nif ? -1 : 1))
    .map((part, i) => ({ ...part, value: amount(part, measure), top: i < SHARE_ITEMS }));
  const positive = known.filter((p) => p.value > 0);
  const shown = positive.filter((p) => p.top);
  const below = known.filter((p) => p.value <= 0);

  // Parts that were not given are known only by their number and joint net.
  const unknown = whole.distinct - known.length;
  if (!Number.isSafeInteger(unknown) || unknown < 0) throw new Error("gráfico: total de nomes inválido");
  const net = sum([amount(whole, measure), -sum(known.map((p) => p.value))]);
  if (unknown === 0 && net !== 0) throw new Error("gráfico: as partes não fecham o total");
  if (measure === "contratos" && net < 0) throw new Error("gráfico: as partes passam o total");

  const total = sum([...positive.map((p) => p.value), Math.max(net, 0)]);
  const row = (key: string, name: string, nif: string | null, value: number, drawn: boolean, href?: string): ShareRow => {
    const share = drawn && total > 0 ? value / total : null;
    return {
      key,
      value,
      share,
      rest: key === REST_KEY,
      drawn,
      cells: { [noun.key]: name, nif, [MEASURES[measure].column]: value, parte: share },
      ...(href && { hrefs: { [noun.key]: href } }),
    };
  };
  const rows = [...shown, ...below].map((p) => row(p.nif, p.name, p.nif, p.value, p.value > 0, p.href));
  if (net < 0) rows.push(row(`${REST_KEY}-saldo`, `${noun.rest(unknown)}, valor líquido conjunto`, null, net, false));
  const others = whole.distinct - shown.length;
  if (others > 0) {
    const barless = below.length + (net < 0 ? unknown : 0);
    const label = noun.rest(others) + (barless ? ` (${barless} sem barra: valor líquido nulo ou negativo)` : "");
    rows.push(row(REST_KEY, label, null, sum([total, -sum(shown.map((p) => p.value))]), true));
  }

  return {
    columns: [
      { key: noun.key, label: noun.label, type: "text" },
      { key: "nif", label: "NIF", type: "identifier" },
      amountColumn(measure),
      { key: "parte", label: measure === "valor" ? "Parte do valor" : "Parte dos contratos", type: "share" },
    ],
    rows,
  };
}

/* ──────────── Frame ──────────── */

/** Every way a mark may be drawn. There is no colour to choose. */
export const MARKS = ["serie", "parcial", "segundo", "cargo", "ligacao", "riscas", "pontos", "referencia"] as const;
export type Mark = (typeof MARKS)[number];

interface ViewText {
  /** Absent when the chart answers a single question. */
  measure?: Measure;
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
  if ([view.sentence, view.filter, view.order].some(blank)) return "texto em falta";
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
    texts.push(view.sentence, view.filter, view.order, ...view.legend.map((l) => l.label));
    const rows = view.rows.map(({ cells, hrefs }) => ({ cells, ...(hrefs && { hrefs }) }));
    const problem = tableProblem({ caption: chart.title, empty: chart.title, columns: view.columns, rows });
    if (problem) return problem;
  }
  // An extent may be nothing but years.
  return texts.map((t) => (/^\d{4}–\d{4}$/.test(t) ? null : textProblem(t))).find(Boolean) ?? null;
}

export function chartProblem(chart: ChartProps): string | null {
  const stamp = stampProblem(chart.stamp);
  if (stamp) return stamp;
  if ([chart.title, chart.extent, chart.subject, chart.unit].some(blank)) return "texto em falta";
  if (![chart.id, chart.file, chart.group ?? "x"].every((name) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name))) return "nome inválido";
  if (!chart.views?.length) return "sem linhas";
  const measures = chart.views.map((v) => v.measure);
  if (repeated(measures) || (measures.length > 1 && !measures.every((m) => m && Object.hasOwn(MEASURES, m)))) return "medidas inválidas";
  for (const view of chart.views) {
    const problem = viewProblem(view);
    if (problem) return problem;
  }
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

/** The rows drawn, in their order; each one carries its source and dates. */
export function chartCsv(view: ChartView, stamp: Stamp): string {
  const keys = view.columns.map((c) => c.key);
  const origin = [stamp.sources.map((s) => SOURCES[s]).join(" · "), stamp.date, stamp.until];
  const lines = [
    [...keys, "fonte", "data_dos_dados", "contratos_ate"],
    ...view.rows.map((r) => [...keys.map((k) => (r.cells as Record<string, unknown>)[k]), ...origin]),
  ];
  return lines.map((line) => line.map(csvField).join(",") + "\r\n").join("");
}
