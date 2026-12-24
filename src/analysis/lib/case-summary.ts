/**
 * What the site says of a published case: names, dates, counts and the parts of
 * the reviewed text that do not speak of money. The source file is not changed.
 *
 * A passage about money or that asks for scrutiny is left out whole and marked
 * «[…]», with the sentences that only make sense after it. What stays is the
 * reviewer's own wording, never a rewrite.
 */
import { hasCurrencyMarker, normalizeText } from "./person-guard.ts";

export const OMITTED = "[…]";

// Amounts and prices discussed without a currency sign, and calls for scrutiny.
const LEFT_OUT = /\b(?:valor(?:es)?(?! mobili)|pre[çc]os?|montantes?|dobro|tec?tos?|custos?)\b|% do volume\b|\bmerece/u;
// «Este enquadramento…», «O objeto destes contratos…»: opens on what the sentence before said.
const REFERS_BACK = /^(?:[^\s,;:]+ ){0,3}(?:[nd]?(?:est|ess|aquel)[ea]s?|[nd]?(?:isto|isso|aquilo)|tal|tais)\b/u;

export const isSafePassage = (text: string): boolean => !hasCurrencyMarker(text) && !LEFT_OUT.test(normalizeText(text));

const ABBREVIATED = String.raw`(?<!\b(?:Dr|Dra|Lda|Mun|Assoc|Soc|Sec|arts?|n)\.)`;
const SENTENCE_END = new RegExp(String.raw`(?<=[.!?])${ABBREVIATED}\s+(?=[\p{Lu}«])`, "u");

/** The sentences that can be shown, with one mark for each run left out; null when none can. */
export function safeText(text: string | null | undefined): string | null {
  const kept: string[] = [];
  for (const sentence of (text ?? "").split(SENTENCE_END)) {
    if (!sentence.trim()) continue;
    const afterCut = kept.at(-1) === OMITTED;
    if (isSafePassage(sentence) && !(afterCut && REFERS_BACK.test(normalizeText(sentence.trim())))) kept.push(sentence.trim());
    else if (!afterCut) kept.push(OMITTED);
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

const entityNameOf = ({ company }: CaseSource): string =>
  company.entidade?.canonicalName ?? company.declaredNames?.[0] ?? `NIF ${company.nif}`;

/** The office without an end, or the first one declared. */
function officeOf({ politico: { officeHistory = [] } }: CaseSource): string | null {
  return (officeHistory.find((o) => !o.endDate) ?? officeHistory[0])?.role ?? null;
}

export function caseSummary(f: CaseSource): CaseSummary {
  const rows = f.contracts.supplier;
  const years = rows.flatMap((c) => (c.signingDate ? [Number(c.signingDate.slice(0, 4))] : []));
  const entityName = entityNameOf(f);
  const { title, lede, lastReviewedAt } = f.editorial ?? {};
  return {
    findingId: f.findingId,
    title: title && isSafePassage(title) ? title : `${f.politico.name} e ${entityName}`,
    holderId: f.politico.holderId,
    holderName: f.politico.name,
    office: officeOf(f),
    parties: f.parliamentary?.matched ? (f.parliamentary.parties ?? []) : [],
    entityNif: f.company.nif,
    entityName,
    contracts: rows.length,
    uniqueContracts: new Set(rows.map((c) => c.contractId)).size,
    buyers: new Set(rows.map((c) => c.buyerNif ?? c.buyerName)).size,
    years: years.length ? [Math.min(...years), Math.max(...years)] : null,
    extractedDate: f.generatedAt.slice(0, 10),
    reviewedDate: lastReviewedAt?.slice(0, 10) ?? null,
    excerpt: safeText(lede),
  };
}

export interface CaseText {
  narrative: string[];
  timeline: { date: string; kind: string | null; event: string }[];
  notes: { contract: Omit<CitedContract, "buyerNif">; text: string }[];
  questions: string[];
  /** What the notice has to own up to. Only passages leave a mark. */
  omitted: { passages: boolean; dates: boolean; questions: boolean };
}

/** What the page says of the reviewed text that is not shown; null when all of it is. */
export function omissionNotice({ passages, dates, questions }: CaseText["omitted"]): string | null {
  if (!passages && !dates && !questions) return null;
  const items = [dates && "algumas datas da cronologia", questions && "algumas perguntas"].filter(Boolean).join(" e ");
  return [
    "Excertos do texto revisto.",
    "Ficam de fora as passagens sobre montantes ou preços, porque este sítio não junta valores em dinheiro a uma pessoa,",
    "as que fazem um juízo ou pedem escrutínio, e as frases que dependem delas.",
    passages && `No texto, «${OMITTED}» marca cada corte.`,
    items && `Também foram omitidas, sem marca, ${items}.`,
  ].filter(Boolean).join(" ");
}

/** The reviewed text around the summary. A paragraph left out whole leaves its mark; lists lose the items. */
export function caseText(f: CaseSource): CaseText {
  const { lede, narrative: written = "", timeline: dated = [], whatToVerify = [], notableContracts = [] } = f.editorial ?? {};
  const paragraphs = written.split("\n\n").filter((p) => p.trim());
  const narrative = paragraphs.map((p) => safeText(p) ?? OMITTED);
  const timeline = dated.filter((t) => isSafePassage(t.event));
  const questions = whatToVerify.filter(isSafePassage);
  const notes = notableContracts.flatMap(({ contractId, annotation }) => {
    const cited = f.contracts.supplier.find((c) => c.contractId === contractId);
    if (!cited) return [];
    const { signingDate, procedureType, buyerName, object } = cited;
    return [{
      contract: { contractId, signingDate, procedureType, buyerName, object: object && isSafePassage(object) ? object : null },
      text: safeText(annotation) ?? OMITTED,
    }];
  });
  return {
    narrative,
    timeline: timeline.map(({ date, kind, event }) => ({ date, kind: kind ?? null, event })),
    notes,
    questions,
    omitted: {
      passages: [lede ? (safeText(lede) ?? OMITTED) : "", ...narrative, ...notes.map((n) => n.text)].some((t) => t.includes(OMITTED)),
      dates: timeline.length < dated.length,
      questions: questions.length < whatToVerify.length,
    },
  };
}
