/** Counts in words. No imports: the browser scripts reach this file through lib/ui.ts. */

export const number = (n: number): string => n.toLocaleString("pt-PT");

/** "1 contrato", "364 contratos". */
export const contracts = (n: number): string => `${number(n)} ${n === 1 ? "contrato" : "contratos"}`;

/** "do 1 contrato", "dos 364 contratos". */
export const ofContracts = (n: number): string => `${n === 1 ? "do" : "dos"} ${contracts(n)}`;
