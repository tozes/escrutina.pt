/**
 * Suggestions over the published /search-index.json, shared by the browser
 * search box and its tests. Reads names, offices and identifiers only: the
 * money slots of the index are neither kept nor used to order anything.
 */
import { baseContractUrl, baseEntitySearchUrl } from "./base-links.ts";

export interface Suggestion {
  key: string;
  kind: "titular" | "entidade" | "adjudicante" | "externa";
  name: string;
  /** What tells this result apart from one with the same name. */
  detail: string;
  href: string;
}

interface Entry extends Suggestion {
  id: string;
  folded: string;
  /** NIF that may be searched by prefix; null for people. */
  nif: string | null;
}

export interface SuggestionIndex {
  generatedAt: string;
  entries: readonly Entry[];
}

export const SUGGESTION_LIMIT = 8;
const KIND_ORDER = { titular: 0, entidade: 1, adjudicante: 2, externa: 3 } as const;
const collator = new Intl.Collator("pt", { numeric: true });

export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function tuples(raw: unknown): unknown[][] {
  if (!Array.isArray(raw) || !raw.every(Array.isArray)) throw new Error("índice inválido");
  return raw;
}

function holderEntry([id, name, office]: unknown[]): Entry {
  if (!Number.isSafeInteger(id) || typeof name !== "string") throw new Error("índice inválido");
  if (office !== null && typeof office !== "string") throw new Error("índice inválido");
  return {
    key: `p${id}`,
    id: String(id),
    kind: "titular",
    name,
    folded: fold(name),
    nif: null,
    detail: `${office?.trim() || "Cargo não indicado"} · titular EpT ${id}`,
    href: `/politicos/${id}/`,
  };
}

function organisationEntry(kind: "entidade" | "adjudicante", [nif, name]: unknown[]): Entry {
  if (typeof nif !== "string" || typeof name !== "string") throw new Error("índice inválido");
  // Numbers starting with 1 to 4 are personal; a sole trader's is not shown.
  const isPersonal = /^[1-4]/.test(nif);
  const type = kind === "entidade" ? "Entidade" : "Adjudicante";
  return {
    key: `${kind[0]}${nif}`,
    id: nif,
    kind,
    name,
    folded: fold(name),
    nif: isPersonal ? null : nif,
    detail: isPersonal ? type : `${type} · NIF ${nif}`,
    href: `/${kind === "entidade" ? "empresas" : "adjudicantes"}/${nif}/`,
  };
}

/**
 * Throws on anything but a complete v1 index generated on the day of the page's
 * own data (YYYY-MM-DD); the caller offers a retry.
 */
export function parseSearchIndex(raw: unknown, snapshotDate: string): SuggestionIndex {
  const index = raw as Record<string, unknown> | null;
  if (typeof index !== "object" || index === null || index.v !== 1) {
    throw new Error("índice inválido");
  }
  const { generatedAt } = index;
  if (typeof generatedAt !== "string" || Number.isNaN(Date.parse(generatedAt))) {
    throw new Error("índice inválido");
  }
  if (generatedAt.slice(0, 10) !== snapshotDate) throw new Error("índice de outra data");
  return {
    generatedAt,
    entries: [
      ...tuples(index.p).map(holderEntry),
      ...tuples(index.e).map((t) => organisationEntry("entidade", t)),
      ...tuples(index.b).map((t) => organisationEntry("adjudicante", t)),
    ],
  };
}

function externalSuggestions(digits: string): Suggestion[] {
  const contract: Suggestion = {
    key: `x${digits}`,
    kind: "externa",
    name: "Abrir como contrato no Portal BASE",
    detail: `Contrato n.º ${digits}`,
    href: baseContractUrl(digits),
  };
  if (digits.length !== 9) return [contract];
  return [
    {
      key: `n${digits}`,
      kind: "externa",
      name: "Entidade fora do índice: pesquisar no Portal BASE",
      detail: `NIF ${digits}`,
      href: baseEntitySearchUrl(digits),
    },
    contract,
  ];
}

/** 0 exact, 1 prefix, 2 start of a word, 3 elsewhere, -1 no match. */
function matchRank(name: string, query: string): number {
  if (name === query) return 0;
  const at = name.indexOf(query);
  if (at <= 0) return at === 0 ? 1 : -1;
  return name.includes(` ${query}`) ? 2 : 3;
}

function byNameThenId(a: Entry, b: Entry): number {
  return (
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    collator.compare(a.name, b.name) ||
    collator.compare(a.id, b.id)
  );
}

export function suggest(index: SuggestionIndex, query: string): Suggestion[] {
  const digits = query.replace(/\s/g, "");
  if (/^\d+$/.test(digits)) {
    const hits = index.entries.filter((e) => e.nif?.startsWith(digits)).sort(byNameThenId);
    return hits.length ? hits.slice(0, SUGGESTION_LIMIT) : externalSuggestions(digits);
  }
  const folded = fold(query);
  if (!folded) return [];
  return index.entries
    .map((entry) => ({ entry, rank: matchRank(entry.folded, folded) }))
    .filter((hit) => hit.rank >= 0)
    .sort((a, b) => a.rank - b.rank || byNameThenId(a.entry, b.entry))
    .slice(0, SUGGESTION_LIMIT)
    .map((hit) => hit.entry);
}
