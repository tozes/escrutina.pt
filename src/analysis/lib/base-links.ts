/** Public Portal BASE addresses. */

export function baseContractUrl(contractId: number | string): string {
  return `https://www.base.gov.pt/Base4/pt/detalhe/?type=contratos&id=${contractId}`;
}

export function baseEntitySearchUrl(nif: string): string {
  return `https://www.base.gov.pt/Base4/pt/pesquisa/?type=entidades&texto=${encodeURIComponent(nif)}`;
}
