/**
 * What the site says of a published case: names, dates, counts and the parts of
 * the reviewed text that do not speak of money. The source file is not changed.
 *
 * A passage about money or that asks for a judgement is left out whole and
 * marked «[…]». What stays is the reviewer's own wording, never a rewrite.
 */
import { hasCurrencyMarker, normalizeText } from "./person-guard.ts";

export const OMITTED = "[…]";

// Prices compared or discussed without a currency sign, and calls for scrutiny.
const LEFT_OUT = /\b(?:valor(?:es)?|pre[çc]os?|montantes?|volume|dobro|te[ct]*to|custos?|or[çc]ament\p{L}*|limiar|maior(?:es)?)\b|merece/u;

export const isSafePassage = (text: string): boolean => !hasCurrencyMarker(text) && !LEFT_OUT.test(normalizeText(text));

const ABBREVIATED = String.raw`(?<!\b(?:Dr|Dra|Lda|Mun|Assoc|Soc|Sec|arts?|n)\.)`;
const SENTENCE_END = new RegExp(String.raw`(?<=[.!?])${ABBREVIATED}\s+(?=[\p{Lu}«])`, "u");

/** The sentences that can be shown, with one mark for each run left out; null when none can. */
export function safeText(text: string | null | undefined): string | null {
  const kept: string[] = [];
  for (const sentence of (text ?? "").split(SENTENCE_END)) {
    if (!sentence.trim()) continue;
    if (isSafePassage(sentence)) kept.push(sentence.trim());
    else if (kept.at(-1) !== OMITTED) kept.push(OMITTED);
  }
  return kept.some((s) => s !== OMITTED) ? kept.join(" ") : null;
}

/** The parts of a findings/*.json file that are read here. */
export interface CaseSource {
  findingId: string;
  generatedAt: string;
  status?: string;
  politico: { holderId: number; name: string; officeHistory?: { role: string; endDate: string | null }[] };
  company: { nif: string; declaredNames?: string[]; entidade?: { canonicalName?: string | null } | null };
  contracts: { supplier: CitedContract[] };
  parliamentary?: { matched?: boolean; parties?: string[] } | null;
  sources: string[];
  editorial?: {
    title?: string;
    lede?: string;
    narrative?: string;
    lastReviewedAt?: string;
    timeline?: { date: string; kind?: string; event: string }[];
    notableContracts?: { contractId: number; annotation: string }[];
    whatToVerify?: string[];
  } | null;
}

export interface CitedContract {
  contractId: number;
  signingDate: string | null;
  procedureType: string | null;
  buyerName: string | null;
  buyerNif: string | null;
  object: string | null;
}

export interface CaseSummary {
  findingId: string;
  title: string;
  holderId: number;
  holderName: string;
  office: string | null;
  parties: string[];
  entityNif: string;
  entityName: string;
  /** Supplier rows of the extraction the case cites, and how many different BASE numbers they have. */
  contracts: number;
  uniqueContracts: number;
  buyers: number;
  years: [number, number] | null;
  extractedDate: string;
  reviewedDate: string | null;
  excerpt: string | null;
}

export function caseSummary(f: CaseSource): CaseSummary {
  const rows = f.contracts.supplier;
  const years = rows.flatMap((c) => (c.signingDate ? [Number(c.signingDate.slice(0, 4))] : []));
  const entityName = f.company.entidade?.canonicalName ?? f.company.declaredNames?.[0] ?? `NIF ${f.company.nif}`;
  const title = f.editorial?.title;
  return {
    findingId: f.findingId,
    title: title && isSafePassage(title) ? title : `${f.politico.name} e ${entityName}`,
    holderId: f.politico.holderId,
    holderName: f.politico.name,
    office: f.politico.officeHistory?.find((o) => !o.endDate)?.role ?? f.politico.officeHistory?.[0]?.role ?? null,
    parties: f.parliamentary?.matched ? (f.parliamentary.parties ?? []) : [],
    entityNif: f.company.nif,
    entityName,
    contracts: rows.length,
    uniqueContracts: new Set(rows.map((c) => c.contractId)).size,
    buyers: new Set(rows.map((c) => c.buyerNif ?? c.buyerName)).size,
    years: years.length ? [Math.min(...years), Math.max(...years)] : null,
    extractedDate: f.generatedAt.slice(0, 10),
    reviewedDate: f.editorial?.lastReviewedAt?.slice(0, 10) ?? null,
    excerpt: safeText(f.editorial?.lede),
  };
}

export interface CaseText {
  narrative: string[];
  timeline: { date: string; kind: string | null; event: string }[];
  notes: { contract: Omit<CitedContract, "buyerNif">; text: string | null }[];
  questions: string[];
  /** Passages, dates or questions left out. */
  omitted: boolean;
}

/** The reviewed text around the summary. Lists lose the items that cannot be shown. */
export function caseText(f: CaseSource): CaseText {
  const e = f.editorial ?? {};
  const paragraphs = (e.narrative ?? "").split("\n\n").filter((p) => p.trim());
  const narrative = paragraphs.flatMap((p) => safeText(p) ?? []);
  const timeline = (e.timeline ?? []).filter((t) => isSafePassage(t.event));
  const questions = (e.whatToVerify ?? []).filter(isSafePassage);
  const notes = (e.notableContracts ?? []).flatMap(({ contractId, annotation }) => {
    const cited = f.contracts.supplier.find((c) => c.contractId === contractId);
    if (!cited) return [];
    const { signingDate, procedureType, buyerName, object } = cited;
    return [{
      contract: { contractId, signingDate, procedureType, buyerName, object: object && isSafePassage(object) ? object : null },
      text: safeText(annotation),
    }];
  });
  return {
    narrative,
    timeline: timeline.map(({ date, kind, event }) => ({ date, kind: kind ?? null, event })),
    notes,
    questions,
    omitted:
      narrative.length < paragraphs.length || narrative.some((p) => p.includes(OMITTED)) ||
      timeline.length < (e.timeline ?? []).length || questions.length < (e.whatToVerify ?? []).length ||
      notes.some((n) => n.text === null || n.text.includes(OMITTED)),
  };
}
