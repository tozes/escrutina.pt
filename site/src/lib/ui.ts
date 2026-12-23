/**
 * Presentation helpers for the explorer UI. Pure functions only —
 * data loading stays in data.ts.
 */

export type BadgeVariant = "ok" | "warn" | "danger" | "info" | "purple" | "neutral";

/** Procedure type → badge variant. Ajuste direto is the flag channel. */
export function badgeForProcedure(procedureType: string | null | undefined): BadgeVariant {
  const t = (procedureType ?? "").toLowerCase();
  if (t.includes("ajuste direto")) return "danger";
  if (t.includes("consulta prévia") || t.includes("consulta previa")) return "warn";
  if (t.includes("concurso")) return "ok";
  return "neutral";
}

/** Compact label for tight table cells. */
export function shortProcedure(procedureType: string | null | undefined): string {
  const t = procedureType ?? "—";
  const lower = t.toLowerCase();
  if (lower.includes("ajuste direto")) return "Ajuste Direto";
  if (lower.includes("consulta prévia") || lower.includes("consulta previa"))
    return "Consulta Prévia";
  if (lower.startsWith("concurso público") || lower.startsWith("concurso publico"))
    return "Concurso Público";
  if (lower.includes("concurso limitado")) return "Concurso Limitado";
  return t.length > 28 ? t.slice(0, 26) + "…" : t;
}

export function tierVariant(tier: string | null | undefined): BadgeVariant {
  if (tier === "A") return "danger";
  if (tier === "B") return "warn";
  return "neutral";
}

/** Sort key: strongest declared link first; entities without contracts last. */
export function tierRank(tier: string | null | undefined): number {
  if (tier === "A") return 0;
  if (tier === "B") return 1;
  if (tier === "C") return 2;
  return 3;
}

const LINK_KIND_LABELS: Record<string, string> = {
  shareholding: "participação social",
  activity: "atividade/cargo",
  support: "apoio/benefício",
  other_activity: "outra atividade",
};

export function linkKindLabel(kind: string): string {
  return LINK_KIND_LABELS[kind] ?? kind;
}

/** "€30,1 M" style for tight cells. Full values keep data.ts formatEUR. */
export function formatCompactEUR(n: number | null | undefined): string {
  if (n == null) return "—";
  return new Intl.NumberFormat("pt-PT", {
    style: "currency",
    currency: "EUR",
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
}

export function formatCount(n: number | null | undefined): string {
  if (n == null) return "—";
  return new Intl.NumberFormat("pt-PT").format(n);
}

/** "do 1 contrato", "dos 364 contratos". */
export function ofContracts(n: number): string {
  return n === 1 ? "do 1 contrato" : `dos ${formatCount(n)} contratos`;
}

export function formatPct(fraction: number | null | undefined): string {
  if (fraction == null || !isFinite(fraction)) return "—";
  return new Intl.NumberFormat("pt-PT", {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(fraction);
}

/** One decimal; a part too small for it is said to be small, not zero. */
export function formatShare(share: number | null | undefined): string {
  return share != null && share > 0 && share < 0.0005 ? `<\u00a0${formatPct(0.001)}` : formatPct(share);
}

export { baseContractUrl, baseEntitySearchUrl } from "../../../src/analysis/lib/base-links.ts";

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

/** "2026-12-05" → "5 dez 2026"; also accepts YYYY-MM and YYYY. */
export function formatDataDate(date: string): string {
  const [year, month, day] = date.split("-");
  return [day && Number(day), month && MONTHS[Number(month) - 1], year]
    .filter(Boolean)
    .join("\u00a0");
}

/** Whole euros, or cents when there are any. */
export function formatExactEUR(n: number): string {
  return new Intl.NumberFormat("pt-PT", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
  }).format(n);
}

export const DISCLAIMER =
  "Uma ligação declarada e um contrato da mesma entidade podem coexistir sem qualquer irregularidade: " +
  "a coincidência não constitui, por si, indício de ilegalidade.";
