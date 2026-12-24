/**
 * What an entity's page says of it as a supplier: the rows and the words of its
 * charts and lists. The whole is always the contracts in its `activity`. The
 * BASE registry total is another population and does not come in here.
 */
import { baseContractUrl } from "./base-links.ts";
import {
  MEASURES,
  SHARE_ITEMS,
  shareRows,
  yearRows,
  type Amount,
  type ChartProps,
  type Mark,
  type Measure,
  type ShareRow,
  type YearRow,
} from "./explorer.ts";
import type { OpenColumn, OpenRow, Stamp, YearCounts } from "./person-guard.ts";
import { isPersonalNif } from "./publication.ts";
import { contracts, number, ofContracts } from "./words.ts";

export interface EntityContract {
  id: number;
  date?: string;
  procedureType?: string;
  valueEUR?: number;
  valueAmendedEUR?: number;
  discountPct?: number;
  otherPartyNif?: string;
  otherPartyName?: string;
  object?: string;
}

export interface EntityActivity {
  perYear: readonly { year: number; supplier: Amount; buyer: Amount; competitorCount: number }[];
  byProcedureType: Readonly<Record<string, Amount>>;
  topBuyers: readonly (Amount & { nif: string | null; name: string })[];
  distinctBuyers: number;
  discounts: { withAnuncioCount: number; histogram?: readonly number[] };
}

/** A number that may be shown: not a sole trader's own, nor one that is not a Portuguese NIF. */
export const publicNif = (nif: string | null | undefined): string | null =>
  nif && /^[5-9]\d{8}$/.test(nif) && !isPersonalNif(nif) ? nif : null;

/* ──────────── Words ──────────── */

/** Which rows a capped list has. `others` ends the sentence about the ones left out. */
export function listScope(shown: number, total: number, [one, many, by]: readonly [string, string, string], others: { one: string; many: string }): string {
  const rest = total - shown;
  if (rest < 0) throw new Error("lista: mais linhas do que o total");
  if (rest === 0) return total === 1 ? `Está listado o único ${one}.` : `Estão listados todos os ${number(total)} ${many}.`;
  const listed = shown === 1 ? `Está listado o ${one} ${by}` : `Estão listados os ${number(shown)} ${many} ${by}`;
  return `${listed}, de ${number(total)}. ${rest === 1 ? `O outro ${others.one}` : `Os outros ${number(rest)} ${others.many}`}.`;
}

/* ──────────── Sums ──────────── */

/** Money is summed in cents. */
export function sumAmounts(items: readonly Amount[]): Amount {
  return {
    count: items.reduce((n, a) => n + a.count, 0),
    valueEUR: items.reduce((n, a) => n + Math.round(a.valueEUR * 100), 0) / 100,
  };
}

export const suppliedTotal = (activity: Pick<EntityActivity, "perYear">): Amount => sumAmounts(activity.perYear.map((y) => y.supplier));

/** Each value as a part of the sum of those above zero; the others have no part. */
export function partsOf(values: readonly number[]): (number | null)[] {
  const total = values.reduce((n, v) => n + Math.max(v, 0), 0);
  return values.map((v) => (v > 0 ? v / total : null));
}

/** Supplier contracts per year over the whole axis; null when there are none, whatever their price. */
export function supplierSeries(activity: Pick<EntityActivity, "perYear">, [from, to]: readonly [number, number]): YearCounts | null {
  const counts = Array.from({ length: to - from + 1 }, () => 0);
  for (const { year, supplier } of activity.perYear) {
    if (year < from || year > to) throw new Error("contagens: ano fora do intervalo");
    counts[year - from] = supplier.count;
  }
  return counts.some((n) => n > 0) ? { from, to, counts } : null;
}

/* ──────────── Procedures ──────────── */

/** In the order drawn. */
export const PROCEDURE_GROUPS = {
  "ajuste-direto": { label: "Ajuste direto", mark: "segundo" },
  "consulta-previa": { label: "Consulta prévia", mark: "riscas" },
  concurso: { label: "Concurso", mark: "serie" },
  outros: { label: "Outros", mark: "pontos" },
} as const satisfies Record<string, { label: string; mark: Mark }>;
export type ProcedureGroup = keyof typeof PROCEDURE_GROUPS;

export function procedureGroup(type: string): ProcedureGroup {
  if (/^ajuste direto/i.test(type)) return "ajuste-direto";
  if (/^consulta prévia/i.test(type)) return "consulta-previa";
  return /^concurso/i.test(type) ? "concurso" : "outros";
}

export interface ProcedureRow extends OpenRow {
  key: ProcedureGroup;
  value: number;
  count: number;
  share: number | null;
}

const COUNT: OpenColumn = { key: "contratos", label: "Contratos", type: "count" };
const VALUE: OpenColumn = { key: "valor_eur", label: "Valor (€)", type: "eur" };

/** One row per group with contracts. */
export function procedureRows(byType: Readonly<Record<string, Amount>>, whole: Amount, measure: Measure): { columns: OpenColumn[]; rows: ProcedureRow[] } {
  const all = sumAmounts(Object.values(byType));
  if (all.count !== whole.count || all.valueEUR !== whole.valueEUR) throw new Error("gráfico: os procedimentos não fecham o total");
  const groups = (Object.keys(PROCEDURE_GROUPS) as ProcedureGroup[])
    .map((key) => ({ key, ...sumAmounts(Object.entries(byType).filter(([type]) => procedureGroup(type) === key).map(([, a]) => a)) }))
    .filter((g) => g.count > 0);
  const values = groups.map((g) => (measure === "valor" ? g.valueEUR : g.count));
  const shares = partsOf(values);
  return {
    columns: [
      { key: "procedimento", label: "Procedimento", type: "text" },
      ...(measure === "valor" ? [VALUE, COUNT] : [COUNT]),
      { key: "parte", label: measure === "valor" ? "Parte do valor" : "Parte dos contratos", type: "share" },
    ],
    rows: groups.map(({ key, count, valueEUR }, i) => ({
      key,
      value: values[i]!,
      count,
      share: shares[i]!,
      cells: { procedimento: PROCEDURE_GROUPS[key].label, ...(measure === "valor" && { valor_eur: valueEUR }), contratos: count, parte: shares[i]! },
    })),
  };
}

/** The types as BASE names them, with the group each one is drawn in. */
export function procedureTypes(byType: Readonly<Record<string, Amount>>): { columns: OpenColumn[]; rows: OpenRow[]; note: string } {
  const types = Object.entries(byType).sort(([a, x], [b, y]) => y.valueEUR - x.valueEUR || a.localeCompare(b, "pt"));
  const shares = partsOf(types.map(([, a]) => a.valueEUR));
  return {
    columns: [
      { key: "tipo", label: "Tipo de procedimento", type: "text" },
      { key: "grupo", label: "Grupo no gráfico", type: "text" },
      COUNT,
      VALUE,
      { key: "parte", label: "Parte do valor", type: "share" },
    ],
    rows: types.map(([type, { count, valueEUR }], i) => ({
      cells: { tipo: type, grupo: PROCEDURE_GROUPS[procedureGroup(type)].label, contratos: count, valor_eur: valueEUR, parte: shares[i]! },
    })),
    note: positiveNote(types.map(([, a]) => ({ value: a.valueEUR }))),
  };
}

/* ──────────── Charts ──────────── */

type Organisation = Extract<ChartProps, { scope: "organisation" }>;
type View = Organisation["views"][number];
/** Props of a chart whose rows carry what its drawing needs. */
export type EntityChart<Row> = Omit<Organisation, "scope" | "views"> & { views: (Omit<View, "rows"> & { rows: Row[] })[] };

export interface EntitySubject {
  nif: string;
  name: string;
  stamp: Stamp;
  activity: EntityActivity;
}

const MEASURE_ORDER = Object.keys(MEASURES) as Measure[];
const OF_POSITIVE = " As percentagens são da soma das linhas acima de zero.";
/** With nothing above zero there are no percentages to explain. */
const positiveNote = (rows: readonly { value: number }[]) => (rows.some((r) => r.value <= 0) && rows.some((r) => r.value > 0) ? OF_POSITIVE : "");

function identity({ nif, name, stamp }: EntitySubject) {
  const shown = publicNif(nif);
  return { subject: shown ? `${name} (NIF ${shown})` : name, stamp, file: shown ? `entidade-${shown}` : "entidade" };
}

const supplies = (whole: Amount, name: string, measure: Measure) =>
  `${measure === "valor"
    ? `Soma do preço contratual, em euros, ${ofContracts(whole.count)}`
    : `Número de contratos, num total de ${number(whole.count)},`} em que a entidade ${name} é fornecedora`;

export function yearsChart(entity: EntitySubject, axis: readonly [number, number], until: string): EntityChart<YearRow> {
  const { activity, name } = entity;
  const whole = suppliedTotal(activity);
  const series = activity.perYear.map(({ year, supplier }) => ({ year, ...supplier }));
  const last = axis[1];
  return {
    ...identity(entity),
    id: "anos",
    title: "Contratos por ano",
    extent: axis.join("–"),
    unit: "um ano de registo no Portal BASE",
    views: MEASURE_ORDER.map((measure) => {
      const { columns, rows } = yearRows(series, axis, measure, until);
      const below = measure === "valor" && series.some((y) => y.count > 0 && y.valueEUR <= 0);
      return {
        measure,
        columns,
        rows,
        sentence:
          `${supplies(whole, name, measure)}, por ano de registo no Portal BASE.` +
          (below ? " Um ano com contratos e valor líquido de zero ou menos não tem barra: o valor está na dica e na tabela." : ""),
        filter: "Nenhum. Todos os anos do período, também os que não têm contratos.",
        order: "Do ano mais antigo para o mais recente",
        legend: [
          { mark: "serie", label: measure === "valor" ? "preço contratual no ano" : "contratos no ano" },
          ...(rows.at(-1)!.partial ? [{ mark: "parcial" as const, label: `${last}: ano incompleto` }] : []),
        ],
      };
    }),
  };
}

/** The legend, with the written percentages, is made where they are formatted. */
export function procedureChart(entity: EntitySubject): EntityChart<ProcedureRow> {
  const { activity, name } = entity;
  const whole = suppliedTotal(activity);
  const types = Object.keys(activity.byProcedureType);
  const groups = new Set(types.map(procedureGroup)).size;
  return {
    ...identity(entity),
    id: "proc",
    title: "Procedimentos",
    extent: `${types.length} ${types.length === 1 ? "tipo" : "tipos"}, em ${groups} ${groups === 1 ? "grupo" : "grupos"}`,
    unit: "um grupo de tipos de procedimento",
    views: MEASURE_ORDER.map((measure) => {
      const { columns, rows } = procedureRows(activity.byProcedureType, whole, measure);
      return {
        measure,
        columns,
        rows,
        sentence: `${supplies(whole, name, measure)}, por grupo de tipos de procedimento.${positiveNote(rows)}`,
        filter: "Nenhum. Todos os grupos que têm contratos.",
        order: "Ajuste direto, consulta prévia, concurso e outros, sempre por esta ordem",
        legend: rows.map((r) => ({ mark: r.value > 0 ? PROCEDURE_GROUPS[r.key].mark : ("vazia" as const), label: PROCEDURE_GROUPS[r.key].label })),
      };
    }),
  };
}

/** The words follow the rows: the others are named only when they have a line. */
export function buyersChart(entity: EntitySubject, pages: ReadonlySet<string>): EntityChart<ShareRow> {
  const { activity, name } = entity;
  const distinct = activity.distinctBuyers;
  const whole = { ...suppliedTotal(activity), distinct };
  // A number that is not shown is not a key either.
  const parts = activity.topBuyers.map((b, i) => ({
    ...b,
    nif: publicNif(b.nif) ?? `sem-nif-${i + 1}`,
    ...(buyerHref(b.nif, pages) && { href: buyerHref(b.nif, pages)! }),
  }));
  const everyone = distinct <= SHARE_ITEMS;
  const single = distinct - SHARE_ITEMS === 1;
  const others = single ? "o restante" : "os restantes";
  return {
    ...identity(entity),
    id: "adj",
    title: "Adjudicantes",
    extent: everyone ? (distinct === 1 ? "um só adjudicante" : `todos os ${distinct}`) : `os ${SHARE_ITEMS} com maior valor e ${others}`,
    unit: everyone || single ? "um adjudicante" : "um adjudicante, ou os restantes em conjunto",
    views: MEASURE_ORDER.map((measure) => {
      const { columns, rows, legend } = shareRows(parts, whole, measure, {
        key: "adjudicante",
        label: "Adjudicante",
        rest: (n) => (n === 1 ? "Outro adjudicante" : `Outros ${number(n)} adjudicantes`),
      });
      return {
        measure,
        columns,
        rows: rows.map((r) => (r.rest || publicNif(r.key) ? r : { ...r, cells: { ...r.cells, nif: null } })),
        legend,
        sentence:
          `${supplies(whole, name, measure)}, por adjudicante.` +
          (measure === "contratos" && !everyone ? " Os adjudicantes são os mesmos: a escolha é feita pelo valor." : "") +
          positiveNote(rows),
        filter: everyone
          ? "Nenhum. Todos os adjudicantes, um a um."
          : `Os ${SHARE_ITEMS} adjudicantes com maior valor, um a um; ${others} ${single ? "na última" : "numa só"} linha.`,
        order: `Do maior valor para o menor${everyone ? "" : `; ${others} no fim`}`,
      };
    }),
  };
}

export interface DiscountRow extends OpenRow {
  key: string;
  value: number;
  share: number;
  reference: number;
}

/** "<0%", "0–2%", …, "40% ou mais": a band has its lower bound and not its upper one. */
export function discountBands(bounds: readonly number[]): string[] {
  const pct = bounds.map((b) => Math.round(b * 100));
  return [`<${pct[0]}%`, ...pct.slice(1).map((to, i) => `${pct[i]}–${to}%`), `${pct.at(-1)}% ou mais`];
}

/** Null when no contract of the entity has a published base price. */
export function discountChart(entity: EntitySubject, bounds: readonly number[], baseline: readonly number[]): EntityChart<DiscountRow> | null {
  const { activity, name } = entity;
  const { histogram, withAnuncioCount } = activity.discounts;
  const sum = (counts: readonly number[]) => counts.reduce((n, c) => n + c, 0);
  const sample = sum(histogram ?? []);
  if (!histogram || sample === 0) return null;
  const all = sum(baseline);
  const bands = discountBands(bounds);
  if (histogram.length !== bands.length || baseline.length !== bands.length || !(all > 0)) throw new Error("gráfico: escalões de desconto inválidos");
  const one = (1 / sample).toLocaleString("pt-PT", { style: "percent", maximumFractionDigits: 1 });
  return {
    ...identity(entity),
    id: "desc",
    title: "Desconto face ao preço base",
    extent: `${number(sample)} de ${contracts(suppliedTotal(activity).count)}`,
    unit: "um escalão de desconto",
    views: [{
      sentence:
        `Quanto o preço contratual fica abaixo do preço base do anúncio, ${sample === 1 ? "no único contrato" : `nos ${contracts(sample)}`} ` +
        `em que a entidade ${name} é fornecedora e há os dois preços. Cada contrato pesa ${one}. ` +
        (withAnuncioCount === sample ? "" : `Com preço base publicado há ${contracts(withAnuncioCount)}. `) +
        `O traço interrompido mostra a mesma distribuição nos ${contracts(all)} de todas as entidades declaradas. ` +
        "Abaixo de 0%, o preço contratual é superior ao preço base.",
      filter: "Só os contratos com preço base publicado no anúncio e preço contratual.",
      order: "Do menor desconto para o maior",
      legend: [
        { mark: "serie", label: "parte dos contratos da entidade" },
        { mark: "referencia", label: "referência: todas as entidades declaradas" },
      ],
      columns: [
        { key: "desconto", label: "Desconto", type: "text" },
        COUNT,
        { key: "parte", label: "Parte dos contratos", type: "share" },
        { key: "contratos_referencia", label: "Referência: contratos", type: "count" },
        { key: "parte_referencia", label: "Referência: parte", type: "share" },
      ],
      rows: bands.map((band, i) => {
        const [value, of] = [histogram[i]!, baseline[i]!];
        return {
          key: `d${i}`,
          value,
          share: value / sample,
          reference: of / all,
          cells: { desconto: band, contratos: value, parte: value / sample, contratos_referencia: of, parte_referencia: of / all },
        };
      }),
    }],
  };
}

/* ──────────── Lists ──────────── */

const buyerHref = (nif: string | null | undefined, pages: ReadonlySet<string>) => {
  const shown = publicNif(nif);
  return shown && pages.has(shown) ? `/adjudicantes/${shown}/` : undefined;
};

/** Contracts one by one. A date, name or price that BASE does not give stays empty. */
export function contractTable(list: readonly EntityContract[], party: "Adjudicante" | "Fornecedora", pages: ReadonlySet<string>): { columns: OpenColumn[]; rows: OpenRow[] } {
  const some = (key: keyof EntityContract) => list.some((c) => c[key] != null);
  return {
    columns: [
      { key: "id", label: "Contrato BASE", type: "identifier" },
      { key: "data", label: "Assinatura", type: "date" },
      { key: "parte", label: party, type: "text" },
      { key: "nif", label: "NIF", type: "identifier" },
      { key: "objeto", label: "Objeto", type: "text" },
      { key: "procedimento", label: "Procedimento", type: "text" },
      { key: "valor_eur", label: "Preço contratual", type: "eur" },
      ...(some("valueAmendedEUR") ? [{ key: "modificado_eur", label: "Após modificações", type: "eur" } as const] : []),
      ...(some("discountPct") ? [{ key: "desconto", label: "Desconto", type: "share" } as const] : []),
    ],
    rows: list.map((c) => {
      const href = party === "Adjudicante" ? buyerHref(c.otherPartyNif, pages) : undefined;
      return {
        cells: {
          id: String(c.id),
          data: c.date ?? null,
          parte: c.otherPartyName ?? null,
          nif: publicNif(c.otherPartyNif),
          objeto: c.object ?? null,
          procedimento: c.procedureType ?? null,
          valor_eur: c.valueEUR ?? null,
          modificado_eur: c.valueAmendedEUR ?? null,
          desconto: c.discountPct ?? null,
        },
        hrefs: { id: baseContractUrl(c.id), ...(href && { parte: href }) },
      };
    }),
  };
}

export function buyerTable(activity: Pick<EntityActivity, "topBuyers">, pages: ReadonlySet<string>): { columns: OpenColumn[]; rows: OpenRow[] } {
  return {
    columns: [{ key: "adjudicante", label: "Adjudicante", type: "text" }, { key: "nif", label: "NIF", type: "identifier" }, COUNT, VALUE],
    rows: activity.topBuyers.map((b) => {
      const href = buyerHref(b.nif, pages);
      return {
        cells: { adjudicante: b.name, nif: publicNif(b.nif), contratos: b.count, valor_eur: b.valueEUR },
        ...(href && { hrefs: { adjudicante: href } }),
      };
    }),
  };
}

/** Every year with activity. The roles the entity never had get no column. */
export function yearTable(activity: Pick<EntityActivity, "perYear">): { columns: OpenColumn[]; rows: OpenRow[] } {
  const some = (count: (y: EntityActivity["perYear"][number]) => number) => activity.perYear.some((y) => count(y) > 0);
  const columns: OpenColumn[] = [{ key: "ano", label: "Ano", type: "date" }];
  if (some((y) => y.supplier.count)) columns.push({ ...COUNT, label: "Como fornecedora" }, { ...VALUE, label: "Valor como fornecedora" });
  if (some((y) => y.buyer.count)) {
    columns.push({ key: "adjudicante", label: "Como adjudicante", type: "count" }, { key: "adjudicante_eur", label: "Valor como adjudicante", type: "eur" });
  }
  if (some((y) => y.competitorCount)) columns.push({ key: "concorrente", label: "Como concorrente", type: "count" });
  return {
    columns,
    rows: activity.perYear.map((y) => ({
      cells: {
        ano: String(y.year),
        contratos: y.supplier.count,
        valor_eur: y.supplier.valueEUR,
        adjudicante: y.buyer.count,
        adjudicante_eur: y.buyer.valueEUR,
        concorrente: y.competitorCount,
      },
    })),
  };
}
