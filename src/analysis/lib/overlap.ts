/**
 * A holder's page as rows: offices, declared links and the contracts of the
 * declared entities. The overlap chart, its table and its file are the same
 * marks in the same order. Counts and dates only.
 */
import type { ChartProps, ChartView } from "./explorer.ts";
import { field, linkLabel, type LaneLabel, type LinkLabel, type ProtectedRow, type YearCounts } from "./person-guard.ts";
import { byContracts, isPersonalNif, type DeclaredLinkOut, type HolderCompany, type HolderRollup, type OfficeOut } from "./publication.ts";

/* ──────────── Dates ──────────── */

const LISBON = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" });

/**
 * The declared day. The source keeps midnight in Lisbon as UTC, so in summer
 * 3 June is stored as 2 June, 23:00.
 */
export function declaredDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  return iso.length === 10 ? iso : LISBON.format(new Date(iso));
}

const DAY_MS = 86_400_000;

/** 2024-07-01 → 2024,497…; `days` moves it, so that an end includes its own day. */
function yearFraction(day: string, days = 0): number {
  const year = Number(day.slice(0, 4));
  const start = Date.UTC(year, 0, 1);
  return year + (Date.parse(day) + days * DAY_MS - start) / (Date.UTC(year + 1, 0, 1) - start);
}

/* ──────────── Offices ──────────── */

export interface OfficeSpan {
  role: string;
  body: string;
  start: string | null;
  /** Null when no end was declared. */
  end: string | null;
}

export const isReversed = (s: { start: string | null; end: string | null }) => s.start !== null && s.end !== null && s.end < s.start;

export const REVERSED_NOTE = "fim declarado antes do início";

/** A span as one declaration gives it. */
type DeclaredSpan = OfficeSpan & { year: number; nature: string };
/** A span with the year of the declaration that decides its end, and whether that is a cessation. */
type SettledSpan = OfficeSpan & { year: number; ceased: boolean };

const REPLACES = new Set(["Replace", "Substituição"]);

/** The latest declared end; null only when none is declared. */
const latestEnd = (spans: readonly DeclaredSpan[]): string | null =>
  spans.reduce<string | null>((end, s) => (s.end !== null && (end === null || s.end > end) ? s.end : end), null);

const ofNewestYear = (spans: readonly DeclaredSpan[]): DeclaredSpan[] => {
  const year = Math.max(...spans.map((s) => s.year));
  return spans.filter((s) => s.year === year);
};

/** The cessation declarations that give the end: «Cessação» before «Final», then the newest year. */
function cessations(spans: readonly DeclaredSpan[]): DeclaredSpan[] {
  for (const nature of ["Cessação", "Final"]) {
    const ending = spans.filter((s) => s.nature === nature && s.end !== null);
    if (ending.length) return ofNewestYear(ending);
  }
  return [];
}

/**
 * One office declared several times with the same start. A cessation ends it, even if a later
 * replacement leaves the end blank; without one the newest year decides, blank included, and in
 * that year a replacement counts before what it replaces.
 */
function settle(spans: readonly DeclaredSpan[]): SettledSpan {
  const { role, body, start } = spans[0]!;
  const ending = cessations(spans);
  const newest = ofNewestYear(spans);
  const replacing = newest.filter((s) => REPLACES.has(s.nature));
  const deciding = [ending, replacing, newest].find((some) => some.length)!;
  return { role, body, start, end: latestEnd(deciding), year: deciding[0]!.year, ceased: ending.length > 0 };
}

const reaches = (last: OfficeSpan, next: OfficeSpan): boolean =>
  next.start !== null && last.start !== null && (last.end === null || next.start <= last.end);

/** Which of two spans that touch gives the end of both; `next` starts later. */
function decides(last: SettledSpan, next: SettledSpan): SettledSpan {
  // A handover or a new term, not an overlap.
  if (next.start === last.end) return next;
  if (last.ceased && next.ceased) return last.end! > next.end! ? last : next;
  if (last.year !== next.year) return last.year > next.year ? last : next;
  return last.ceased ? last : next;
}

/** Two spans that touch, as one from the earlier start. */
const join = (last: SettledSpan, next: SettledSpan): SettledSpan => ({ ...decides(last, next), start: last.start });

/**
 * Spans of one office in one body: overlapping ones become one, a gap stays a gap. An end before
 * its start counts only where nothing else was declared for that start, and is never joined.
 */
function mergeSpans(spans: readonly DeclaredSpan[]): OfficeSpan[] {
  const byStart = new Map<string, DeclaredSpan[]>();
  for (const span of spans) byStart.set(span.start ?? "", [...(byStart.get(span.start ?? "") ?? []), span]);
  const merged: SettledSpan[] = [];
  const reversed: SettledSpan[] = [];
  for (const [, declared] of [...byStart].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const usable = declared.filter((s) => !isReversed(s));
    if (!usable.length) {
      reversed.push(settle(declared));
      continue;
    }
    const next = settle(usable);
    const last = merged.at(-1);
    if (last && reaches(last, next)) merged[merged.length - 1] = join(last, next);
    else merged.push(next);
  }
  return [...merged, ...reversed].map(({ role, body, start, end }) => ({ role, body, start, end }));
}

export function officeSpans(offices: readonly OfficeOut[]): OfficeSpan[] {
  const groups = new Map<string, DeclaredSpan[]>();
  for (const o of offices) {
    const span = { role: o.role, body: o.entity, start: declaredDay(o.startDate), end: declaredDay(o.endDate), year: o.year, nature: o.natureTypeLabel };
    const key = JSON.stringify([o.role, o.entity]);
    groups.set(key, [...(groups.get(key) ?? []), span]);
  }
  return [...groups.values()].flatMap(mergeSpans).sort(
    (a, b) => (a.start ?? "").localeCompare(b.start ?? "") || a.role.localeCompare(b.role, "pt") || a.body.localeCompare(b.body, "pt"),
  );
}

/** The office that starts last; one with an end before its start only when there is no other. */
export function latestOffice(offices: readonly OfficeOut[]): OfficeSpan | undefined {
  const spans = officeSpans(offices);
  return spans.filter((s) => !isReversed(s)).at(-1) ?? spans.at(-1);
}

/* ──────────── Declared links ──────────── */

const KINDS: Record<string, string> = {
  shareholding: "Participação social",
  activity: "Atividade",
  support: "Apoio",
  other_activity: "Outra atividade",
};
const PERCENT = new Intl.NumberFormat("pt-PT", { style: "percent", maximumFractionDigits: 2 });

export const linkKind = (kind: string): string => KINDS[kind] ?? "Ligação";
export const SPOUSE = "do cônjuge ou unido de facto";

/** What was declared, in the holder's words where there are any. */
export function linkText(l: DeclaredLinkOut): string {
  const said = [l.declaredRole && `«${l.declaredRole}»`, l.declaredSharePercent != null && PERCENT.format(l.declaredSharePercent)];
  const text = said.filter(Boolean).join(", ");
  return `${linkKind(l.kind)}${l.viaSpouse ? ` ${SPOUSE}` : ""}${text && `: ${text}`}`;
}

/** Said in words wherever a date is missing or cannot be drawn. */
function dateNote({ start, end }: { start: string | null; end: string | null }): string {
  if (!start) return " · sem datas declaradas";
  if (!end) return " · sem data de fim";
  return isReversed({ start, end }) ? ` · ${REVERSED_NOTE}` : "";
}

/* ──────────── Overlap ──────────── */

/** Where a mark is on the axis, from 0 to 1. An open side has no closing line. */
interface Interval {
  from: number;
  to: number;
  openLeft: boolean;
  openRight: boolean;
}

export interface OverlapMark {
  key: string;
  lane: "cargo" | "ligacao" | "contratos";
  detail: string | null;
  start: string | null;
  end: string | null;
  /** Null for a declaration that is only said in words. */
  interval: Interval | null;
  declarationId?: number;
  year?: number;
  count?: number;
  partial?: boolean;
}

export interface OverlapEntity {
  nif: string;
  name: string;
  href: string;
  link: LinkLabel;
  contracts: number;
  marks: OverlapMark[];
}

export const LANE: Record<OverlapMark["lane"], LaneLabel> = {
  cargo: "Cargo público",
  ligacao: "Ligação declarada",
  contratos: "Contratos da entidade",
};

/** No date, a reversed one, or nothing inside the axis: there is no bar to draw. */
function intervalOf(span: { start: string | null; end: string | null }, [first, last]: readonly [number, number]): Interval | null {
  if (!span.start || isReversed(span)) return null;
  const from = yearFraction(span.start);
  const to = span.end ? yearFraction(span.end, 1) : Infinity;
  if (to <= first || from >= last + 1) return null;
  const at = (x: number) => Math.min(Math.max((x - first) / (last + 1 - first), 0), 1);
  return { from: at(from), to: at(to), openLeft: from < first, openRight: to > last + 1 };
}

/** The same row declared twice keeps two rows, numbered. */
function uniqueKeys(marks: readonly OverlapMark[]): OverlapMark[] {
  const seen = new Map<string, number>();
  return marks.map((mark) => {
    const n = (seen.get(mark.key) ?? 0) + 1;
    seen.set(mark.key, n);
    return n === 1 ? mark : { ...mark, key: `${mark.key}|${n}` };
  });
}

function marksOf(company: HolderCompany, spans: readonly OfficeSpan[], axis: readonly [number, number], until: string): OverlapMark[] {
  const offices = spans.map((s): OverlapMark => ({
    key: JSON.stringify([company.nif, "cargo", s.role, s.body, s.start, s.end]),
    lane: "cargo",
    detail: `${s.role} · ${s.body}${dateNote(s)}`,
    start: s.start,
    end: s.end,
    interval: intervalOf(s, axis),
  }));
  const links = company.links.map((l): OverlapMark => {
    const dates = { start: declaredDay(l.declaredStartDate), end: declaredDay(l.declaredEndDate) };
    return {
      key: JSON.stringify([company.nif, "ligacao", l.declarationId, linkText(l), dates.start, dates.end]),
      lane: "ligacao",
      detail: `${linkText(l)}${dateNote(dates)}`,
      ...dates,
      interval: intervalOf(dates, axis),
      declarationId: l.declarationId,
    };
  });
  const byStart = (a: OverlapMark, b: OverlapMark) =>
    (a.start ?? "9").localeCompare(b.start ?? "9") || (a.declarationId ?? 0) - (b.declarationId ?? 0);
  const years = (company.exposure?.byYear ?? []).map(([year, count]): OverlapMark => {
    const partial = until < `${year}-12-31`;
    return {
      key: JSON.stringify([company.nif, "contratos", year]),
      lane: "contratos",
      detail: partial ? "ano incompleto" : null,
      start: null,
      end: null,
      interval: intervalOf({ start: `${year}-01-01`, end: `${year}-12-31` }, axis),
      year,
      count,
      partial,
    };
  });
  return uniqueKeys([...offices, ...links.sort(byStart), ...years]);
}

export const OVERLAP_COLUMNS = (["entity", "nif", "lane", "detail", "declarationId", "startDate", "endDate", "year", "contracts"] as const).map(field);

const entityHref = (nif: string) => `/empresas/${nif}/`;
/** An entity's number, or null for a sole trader's own and for one that is not Portuguese. */
const entityNif = (nif: string) => (/^[5-9]\d{8}$/.test(nif) && !isPersonalNif(nif) ? nif : null);

/** One row per mark, in the order drawn. */
export function overlapRows(entities: readonly OverlapEntity[], eptUrl: string): (ProtectedRow & { key: string })[] {
  return entities.flatMap((e) =>
    e.marks.map((m) => ({
      key: m.key,
      cells: {
        entity: e.name,
        nif: entityNif(e.nif),
        lane: LANE[m.lane],
        detail: m.detail,
        declarationId: m.declarationId === undefined ? null : String(m.declarationId),
        startDate: m.start,
        endDate: m.end,
        year: m.year === undefined ? null : String(m.year),
        contracts: m.count ?? null,
      },
      hrefs: { entity: e.href, ...(m.declarationId !== undefined && { declarationId: eptUrl }) },
    })),
  );
}

type Holder = Pick<HolderRollup, "offices" | "companies" | "eptUrl">;

/** Declared entities with supplier contracts, most contracts first, on one axis. */
export function overlapEntities(holder: Holder, axis: readonly [number, number], until: string): OverlapEntity[] {
  const spans = officeSpans(holder.offices);
  return holder.companies
    .filter((c) => c.exposure)
    .sort(byContracts)
    .map((c) => ({
      nif: c.nif,
      name: c.displayName,
      href: entityHref(c.nif),
      link: linkLabel(c.tier),
      contracts: c.exposure!.contractCount,
      marks: marksOf(c, spans, axis, until),
    }));
}

/** Breaks a label between words, so that it can be read whole at any width. */
export function labelLines(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(" ").flatMap((w) => w.match(new RegExp(`.{1,${width}}`, "gu")) ?? [])) {
    const longer = `${lines.at(-1)} ${word}`;
    if (lines.length && longer.length <= width) lines[lines.length - 1] = longer;
    else lines.push(word);
  }
  return lines;
}

/** Entities shown before «Mostrar as n», by width of the window. */
export const OVERLAP_SHOWN = { narrow: 2, wide: 4 } as const;
const ALL = "todas";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The overlap chart's views: the first entities, or all of them. The rows of each start the next. */
export function overlapViews(entities: readonly OverlapEntity[], eptUrl: string, lastYear: string): (ChartView & { portion?: string; shown: number })[] {
  const total = entities.length;
  const sizes = [OVERLAP_SHOWN.narrow, OVERLAP_SHOWN.wide].filter((n) => n < total);
  const legend = (marks: readonly OverlapMark[]) => [
    ...(marks.some((m) => m.lane === "cargo" && m.interval) ? [{ mark: "cargo", label: "cargo público declarado" } as const] : []),
    ...(marks.some((m) => m.lane === "ligacao" && m.interval) ? [{ mark: "ligacao", label: "ligação declarada, no período declarado" } as const] : []),
    ...(marks.some((m) => m.lane === "contratos" && !m.partial) ? [{ mark: "serie", label: "contratos da entidade, por ano" } as const] : []),
    ...(marks.some((m) => m.partial) ? [{ mark: "parcial", label: `${lastYear}: ano incompleto` } as const] : []),
  ];
  return [...sizes, total].map((shown) => {
    const some = shown < total;
    return {
      ...(sizes.length > 0 && { portion: some ? String(shown) : ALL }),
      shown,
      extent: some ? `${shown} de ${total} entidades com contratos` : plural(total, "entidade com contratos", "entidades com contratos"),
      sentence:
        "Cargos do titular, ligações que declarou e contratos públicos das entidades declaradas, no mesmo eixo de tempo. " +
        "Os contratos são da entidade, como fornecedora; nenhum é do titular.",
      filter: some
        ? `As ${shown} entidades declaradas com mais contratos, de ${total} que os têm.`
        : "Nenhum. Todas as entidades declaradas que têm contratos.",
      order: "Entidades por número de contratos, depois por nome; em cada uma, cargos, ligações e anos",
      legend: legend(entities.slice(0, shown).flatMap((e) => e.marks)),
      columns: OVERLAP_COLUMNS,
      rows: overlapRows(entities.slice(0, shown), eptUrl),
    } as Extract<ChartProps, { scope: "person" }>["views"][number] & { portion?: string; shown: number };
  });
}

/* ──────────── Tables ──────────── */

/** Contracts per year of an entity over the whole axis, zeroes included. */
export function yearCounts(byYear: readonly (readonly [number, number])[], [from, to]: readonly [number, number]): YearCounts {
  const counts = new Map(byYear);
  if ([...counts.keys()].some((year) => year < from || year > to)) throw new Error("contagens: ano fora do intervalo");
  return { from, to, counts: Array.from({ length: to - from + 1 }, (_, i) => counts.get(from + i) ?? 0) };
}

/** Rows of the holder's tabs. Entities without contracts are listed, with a zero and no series. */
export function holderTables(holder: Holder, axis: readonly [number, number]) {
  const companies = [...holder.companies].sort(byContracts);
  const own = (c: HolderCompany) => ({ entity: c.displayName, link: linkLabel(c.tier), contracts: c.exposure?.contractCount ?? 0 });
  const hrefs = (c: HolderCompany) => ({ entity: entityHref(c.nif) });
  const offices = officeSpans(holder.offices).reverse();
  return {
    links: companies.flatMap((c) =>
      c.links.map((l): ProtectedRow => {
        const dates = { start: declaredDay(l.declaredStartDate), end: declaredDay(l.declaredEndDate) };
        return {
          cells: {
            ...own(c),
            detail: `${linkText(l)}${dateNote(dates)}`,
            startDate: dates.start,
            endDate: dates.end,
            declarationId: String(l.declarationId),
          },
          hrefs: { ...hrefs(c), declarationId: holder.eptUrl },
        };
      })),
    entities: companies.map((c): ProtectedRow => ({
      cells: { ...own(c), nif: entityNif(c.nif), yearly: c.exposure && yearCounts(c.exposure.byYear, axis) },
      hrefs: hrefs(c),
    })),
    contracts: companies.flatMap((c) =>
      (c.exposure?.byYear ?? []).map(([year, count]): ProtectedRow => ({
        cells: { ...own(c), year: String(year), contracts: count },
        hrefs: hrefs(c),
      }))),
    offices: offices.map((s): ProtectedRow => ({
      cells: { office: s.role, body: s.body, startDate: s.start, endDate: s.end, ...(isReversed(s) && { note: REVERSED_NOTE }) },
    })),
    /** «Nota» only where a period needs one. */
    officeColumns: [field("office"), field("body"), field("startDate"), field("endDate"), ...(offices.some(isReversed) ? [field("note")] : [])],
  };
}
