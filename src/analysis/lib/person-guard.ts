/**
 * Money guard for everything the site shows about a person, a published case
 * or a declaration. One normaliser and one validator serve both the props the
 * components receive and the facts projected from a case.
 *
 * It stops ordinary authoring mistakes: a currency marker in any text, a label
 * outside the closed vocabulary, a figure that is not a typed count. It does
 * not read prose; an amount written without a marker is for reviewers.
 */

export const PROTECTED_SCOPES = ["person", "case", "declaration"] as const;
export type ProtectedScope = (typeof PROTECTED_SCOPES)[number];

/** Every field a protected surface may show, with its only accepted label. */
export const FIELDS = {
  contracts: { kind: "count", label: "Contratos" },
  entities: { kind: "count", label: "Entidades declaradas" },
  suppliers: { kind: "count", label: "Entidades com contratos" },
  holders: { kind: "count", label: "Titulares" },
  pairs: { kind: "count", label: "Pares titular–entidade" },
  declarations: { kind: "count", label: "Declarações" },
  links: { kind: "count", label: "Ligações declaradas" },
  offices: { kind: "count", label: "Cargos" },
  records: { kind: "count", label: "Registos" },
  buyers: { kind: "count", label: "Adjudicantes" },
  initiatives: { kind: "count", label: "Iniciativas" },
  interventions: { kind: "count", label: "Intervenções" },
  committees: { kind: "count", label: "Comissões" },
  yearly: { kind: "series", label: "Contratos por ano" },
  startDate: { kind: "date", label: "Início" },
  endDate: { kind: "date", label: "Fim" },
  year: { kind: "date", label: "Ano" },
  signedDate: { kind: "date", label: "Data do contrato" },
  extractedDate: { kind: "date", label: "Data da extração" },
  reviewedDate: { kind: "date", label: "Data da revisão" },
  dataDate: { kind: "date", label: "Data dos dados" },
  holderId: { kind: "identifier", label: "Titular EpT" },
  declarationId: { kind: "identifier", label: "Declaração EpT" },
  contractId: { kind: "identifier", label: "Contrato BASE" },
  nif: { kind: "identifier", label: "NIF da entidade" },
  holder: { kind: "name", label: "Titular" },
  entity: { kind: "name", label: "Entidade" },
  buyer: { kind: "name", label: "Adjudicante" },
  office: { kind: "office", label: "Cargo" },
  body: { kind: "office", label: "Organismo" },
  link: { kind: "link", label: "Tipo de ligação" },
  lane: { kind: "lane", label: "Faixa" },
  detail: { kind: "note", label: "O que foi declarado" },
  source: { kind: "source", label: "Fonte" },
  note: { kind: "note", label: "Nota" },
} as const;

type Fields = typeof FIELDS;
export type FieldKey = keyof Fields;
type Kind = Fields[FieldKey]["kind"];

/** Text may be nested (lines, fragments); every leaf is checked. */
export type SafeText = string | readonly SafeText[];

export const LINK_LABELS = {
  A: "Participação social",
  B: "Gestão",
  C: "Atividade",
} as const;
export const UNCLASSIFIED_LINK = "Não classificada";
export type LinkLabel =
  | (typeof LINK_LABELS)[keyof typeof LINK_LABELS]
  | typeof UNCLASSIFIED_LINK;

/** Class code from lib/tiers.ts → its public name. Unknown codes are not guessed. */
export function linkLabel(code: string | null | undefined): LinkLabel {
  return code === "A" || code === "B" || code === "C"
    ? LINK_LABELS[code]
    : UNCLASSIFIED_LINK;
}

/** What a row of the overlap chart is. */
export const LANE_LABELS = ["Cargo público", "Ligação declarada", "Contratos da entidade"] as const;
export type LaneLabel = (typeof LANE_LABELS)[number];

/** Counts of consecutive years, zeroes included. */
export interface YearCounts {
  from: number;
  to: number;
  counts: readonly number[];
}

type ValueOf<K extends Kind> = K extends "count"
  ? number
  : K extends "series"
    ? YearCounts
  : K extends "lane"
    ? LaneLabel
  : K extends "date" | "identifier"
    ? string
    : K extends "link"
      ? LinkLabel
      : SafeText;

/** Years covered by a count, inclusive. */
export interface Period {
  from: number;
  to: number;
}

/** A column or label: key, kind and label must match the vocabulary together. */
export type ProtectedField<K extends FieldKey = FieldKey> = {
  [P in K]: { key: P; kind: Fields[P]["kind"]; label: Fields[P]["label"] };
}[K];

export type ProtectedFact = {
  [P in FieldKey]: ProtectedField<P> & {
    value: ValueOf<Fields[P]["kind"]>;
    note?: SafeText;
  } & (Fields[P]["kind"] extends "count" ? { period?: Period } : unknown);
}[FieldKey];

export type ProtectedCells = {
  [P in FieldKey]?: ValueOf<Fields[P]["kind"]> | null;
};

export interface ProtectedRow {
  cells: ProtectedCells;
  hrefs?: { [P in FieldKey]?: string };
}

export function field<K extends FieldKey>(key: K): ProtectedField<K> {
  return { key, ...FIELDS[key] } as unknown as ProtectedField<K>;
}

/* ──────────── Text ──────────── */

const ISO_4217 =
  "aed afn all amd ang aoa ars aud awg azn bam bbd bdt bgn bhd bif bmd bnd bob bov brl bsd btn bwp byn bzd " +
  "cad cdf che chf chw clf clp cny cop cou crc cuc cup cve czk djf dkk dop dzd egp ern etb eur fjd fkp gbp " +
  "gel ghs gip gmd gnf gtq gyd hkd hnl hrk htg huf idr ils inr iqd irr isk jmd jod jpy kes kgs khr kmf kpw " +
  "krw kwd kyd kzt lak lbp lkr lrd lsl lyd mad mdl mga mkd mmk mnt mop mru mur mvr mwk mxn mxv myr mzn nad " +
  "ngn nio nok npr nzd omr pab pen pgk php pkr pln pyg qar ron rsd rub rwf sar sbd scr sdg sek sgd shp sle " +
  "sll sos srd ssp stn svc syp szl thb tjs tmt tnd top try ttd twd tzs uah ugx usd usn uyi uyu uzs ved ves " +
  "vnd vuv wst xad xaf xag xau xba xbb xbc xbd xcd xcg xdr xof xpd xpf xpt xsu xts xua xxx yer zar zmw zwg zwl";

const CODE = `(?:${ISO_4217.split(" ").join("|")})`;

// «m€» and «mil €» are covered by the symbol. A code is a marker only beside a
// number: alone it is a name («ARS Norte», «Bob»), and so is one inside a longer
// token («All2BC»).
const markerOf = (euros: string, codeThenNumber: string) => new RegExp(
  [
    String.raw`\p{Sc}`,
    String.raw`(?<![\p{L}\p{M}])euros?(?![${euros}])`,
    String.raw`(?<![\p{L}\p{M}\p{N}])\p{N}+\s*${CODE}(?![\p{L}\p{M}\p{N}])`,
    String.raw`(?<![\p{L}\p{M}\p{N}])${CODE}(?:${codeThenNumber}|\p{N}+(?![\p{L}\p{M}\p{N}]))`,
  ].join("|"),
  "u",
);
const MARKER = markerOf(String.raw`\p{L}\p{M}`, String.raw`(?:\s+[+-]?|[+-])\p{N}`);
// Published names also have a code before a number, or the word joined to one:
// «ALL 4 INTEGRITY», «Euro360».
const MARKER_IN_NAME = markerOf(String.raw`\p{L}\p{M}\p{N}`, String.raw`\s*[+-]\p{N}`);

export function normalizeText(text: string): string {
  return text
    .normalize("NFKC")
    .toLocaleLowerCase("pt")
    .replace(/[\p{Dash}\u02d7]/gu, "-")
    .replace(/\p{Zs}/gu, " ");
}

export function hasCurrencyMarker(text: string): boolean {
  return MARKER.test(normalizeText(text));
}

/** Why a text is refused, or null. Reasons never quote the text. */
export function textProblem(text: unknown, marker = MARKER): string | null {
  if (Array.isArray(text)) {
    if (text.length === 0) return "texto vazio";
    return firstProblem(text, (part) => textProblem(part, marker));
  }
  if (typeof text !== "string") return "não é texto";
  const t = normalizeText(text);
  if (!t.trim()) return "texto vazio";
  if (t.includes("\0")) return "carácter inválido";
  if (marker.test(t)) return "marca de moeda";
  if (/\p{N}/u.test(t) && !/\p{L}/u.test(t)) return "algarismos sem tipo";
  return null;
}

/* ──────────── Values ──────────── */

/** YYYY, YYYY-MM or YYYY-MM-DD, and a day that exists. */
export function isDataDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(value)) return false;
  const full = value + "-01-01".slice(value.length - 4);
  const time = Date.parse(`${full}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(full);
}

const IDENTIFIERS: Record<string, RegExp> = {
  holderId: /^\d{1,7}$/,
  declarationId: /^\d{1,7}$/,
  contractId: /^\d{1,10}$/,
  // Entities only: numbers starting with 1 to 4 belong to natural persons.
  nif: /^[5-9]\d{8}$/,
};

const LINK_VALUES: readonly unknown[] = [...Object.values(LINK_LABELS), UNCLASSIFIED_LINK];

const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;

function seriesProblem(value: unknown): string | null {
  if (!isRecord(value) || !Array.isArray(value.counts) || !value.counts.every(isCount)) return "contagem inválida";
  const { from, to, counts } = value;
  return periodProblem({ from, to }) ??
    (counts.length === (to as number) - (from as number) + 1 ? unknownKey(value, ["from", "to", "counts"]) : "período inválido");
}

function valueProblem(key: FieldKey, value: unknown): string | null {
  switch (FIELDS[key].kind) {
    case "count":
      return isCount(value) ? null : "contagem inválida";
    case "series":
      return seriesProblem(value);
    case "lane":
      return (LANE_LABELS as readonly unknown[]).includes(value) ? null : "faixa desconhecida";
    case "date":
      return isDataDate(value) ? null : "data inválida";
    case "identifier":
      return typeof value === "string" && IDENTIFIERS[key]!.test(value)
        ? null
        : "identificador inválido";
    case "link":
      return LINK_VALUES.includes(value) ? null : "tipo de ligação desconhecido";
    case "name":
    case "office":
      return textProblem(value, MARKER_IN_NAME);
    default:
      return textProblem(value);
  }
}

function hrefProblem(href: unknown): string | null {
  if (typeof href !== "string" || !/^(\/(?!\/)|https:\/\/)\S+$/.test(href)) {
    return "endereço inválido";
  }
  return hasCurrencyMarker(href) ? "marca de moeda" : null;
}

function periodProblem(period: unknown): string | null {
  if (!isRecord(period)) return "período inválido";
  const { from, to } = period;
  const ok = isDataDate(String(from)) && isDataDate(String(to)) &&
    Number.isInteger(from) && Number.isInteger(to) && (from as number) <= (to as number);
  return ok ? unknownKey(period, ["from", "to"]) : "período inválido";
}

/* ──────────── Shapes ──────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKey(value: Record<string, unknown>, allowed: readonly string[]): string | null {
  return Object.keys(value).every((k) => allowed.includes(k)) ? null : "campo desconhecido";
}

function firstProblem<T>(items: readonly T[], check: (item: T) => string | null): string | null {
  for (const item of items) {
    const problem = check(item);
    if (problem) return problem;
  }
  return null;
}

function isFieldKey(key: unknown): key is FieldKey {
  return typeof key === "string" && Object.hasOwn(FIELDS, key);
}

/** The label is checked for markers even when the vocabulary would accept it. */
function fieldProblem(value: Record<string, unknown>): string | null {
  if (typeof value.label === "string" && hasCurrencyMarker(value.label)) return "marca de moeda";
  if (!isFieldKey(value.key)) return "campo fora do vocabulário";
  const known = FIELDS[value.key];
  return value.kind === known.kind && value.label === known.label
    ? null
    : "campo fora do vocabulário";
}

export function factProblem(fact: unknown): string | null {
  if (!isRecord(fact)) return "facto inválido";
  const problem =
    fieldProblem(fact) ??
    unknownKey(fact, ["key", "kind", "label", "value", "note", "period"]) ??
    valueProblem(fact.key as FieldKey, fact.value);
  if (problem) return problem;
  if (fact.note !== undefined) {
    const note = textProblem(fact.note);
    if (note) return note;
  }
  if (fact.period === undefined) return null;
  return fact.kind === "count" ? periodProblem(fact.period) : "período sem contagem";
}

function rowProblem(keys: readonly FieldKey[], row: unknown): string | null {
  if (!isRecord(row) || !isRecord(row.cells)) return "linha inválida";
  const hrefs = row.hrefs ?? {};
  if (!isRecord(hrefs)) return "linha inválida";
  const cells = row.cells;
  return (
    unknownKey(row, ["cells", "hrefs"]) ??
    unknownKey(cells, keys) ??
    unknownKey(hrefs, keys) ??
    firstProblem(keys, (k) => (cells[k] == null ? null : valueProblem(k, cells[k]))) ??
    firstProblem(Object.values(hrefs), hrefProblem)
  );
}

/** Columns are judged before rows, so an empty table is held to the same rule. */
export function tableProblem(table: {
  caption: unknown;
  empty: unknown;
  columns: unknown;
  rows: unknown;
}): string | null {
  const { columns, rows } = table;
  if (!Array.isArray(columns) || columns.length === 0 || !Array.isArray(rows)) {
    return "tabela inválida";
  }
  return (
    firstProblem([table.caption, table.empty], textProblem) ??
    firstProblem(columns, (c) =>
      isRecord(c)
        ? (fieldProblem(c) ?? unknownKey(c, ["key", "kind", "label"]))
        : "campo fora do vocabulário",
    ) ??
    firstProblem(rows, (r) => rowProblem(columns.map((c) => c.key), r))
  );
}

/** Keeps the facts of a case that pass; one that fails is left out whole. */
export function projectCaseFacts(candidates: readonly unknown[]): ProtectedFact[] {
  return candidates.filter((c): c is ProtectedFact => factProblem(c) === null);
}

/* ──────────── Source and data date ──────────── */

export const SOURCES = {
  EpT: "Entidade para a Transparência",
  BASE: "Portal BASE",
  Parlamento: "Assembleia da República",
} as const;
export type SourceKey = keyof typeof SOURCES;

export interface Stamp {
  sources: readonly SourceKey[];
  /** Day the data was extracted. */
  date: string;
  /** Last signing day covered, when it is earlier than the extraction. */
  until?: string;
}

export function stampProblem(stamp: unknown): string | null {
  if (!isRecord(stamp) || !Array.isArray(stamp.sources) || stamp.sources.length === 0) {
    return "fonte em falta";
  }
  if (!stamp.sources.every((s) => typeof s === "string" && Object.hasOwn(SOURCES, s))) {
    return "fonte desconhecida";
  }
  const dates = stamp.until === undefined ? [stamp.date] : [stamp.date, stamp.until];
  return dates.every(isDataDate) ? null : "data dos dados inválida";
}

/* ──────────── Component props ──────────── */

export interface OpenStat {
  label: string;
  value: string;
  note?: string;
}

export type StatPanelProps = { stamp: Stamp } & (
  | { scope: ProtectedScope; items: readonly ProtectedFact[] }
  | { scope: "organisation"; items: readonly OpenStat[] }
);

export interface OpenColumn {
  key: string;
  label: string;
  type: "text" | "count" | "eur" | "share" | "date" | "identifier" | "link" | "series";
}

export interface OpenRow {
  cells: Record<string, string | number | YearCounts | null>;
  hrefs?: Record<string, string>;
}

export type DataTableProps = {
  id: string;
  caption: string;
  /** Shown when there is nothing to list, or nothing passes the filter. */
  empty: string;
  stamp: Stamp;
} & (
  | { scope: ProtectedScope; columns: readonly ProtectedField[]; rows: readonly ProtectedRow[] }
  | { scope: "organisation"; columns: readonly OpenColumn[]; rows: readonly OpenRow[] }
);

export interface NoteProps {
  scope: ProtectedScope | "organisation";
  text: SafeText;
}

export function isProtected(scope: unknown): boolean {
  if (scope === "organisation") return false;
  if ((PROTECTED_SCOPES as readonly unknown[]).includes(scope)) return true;
  throw new Error("design system: âmbito desconhecido");
}

function refuse(component: string, problem: string | null): void {
  if (problem) throw new Error(`design system: ${component} recusado (${problem})`);
}

export function assertStatPanel(props: StatPanelProps): void {
  refuse("StatPanel", stampProblem(props.stamp));
  if (isProtected(props.scope)) refuse("StatPanel", firstProblem(props.items, factProblem));
}

export function assertDataTable(props: DataTableProps): void {
  refuse("DataTable", stampProblem(props.stamp));
  if (isProtected(props.scope)) refuse("DataTable", tableProblem(props));
}

export function assertNote(props: NoteProps): void {
  if (isProtected(props.scope)) refuse("Note", textProblem(props.text));
}
