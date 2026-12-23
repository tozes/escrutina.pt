/** Drawn paths, so no icon ever depends on a symbol font. */
export const ICONS = {
  pesquisa: { box: 24, paths: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>' },
  menu: { box: 24, paths: '<path d="M4 7h16M4 12h16M4 17h16"/>' },
  fechar: { box: 24, paths: '<path d="m6 6 12 12M18 6 6 18"/>' },
  tema: { box: 24, paths: '<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/>' },
  copiar: { box: 24, paths: '<rect x="9" y="9" width="11" height="11"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>' },
  visto: { box: 24, paths: '<path d="m5 12.5 4.5 4.5L19 7.5"/>' },
  externa: { box: 24, paths: '<path d="M7 17 17 7M8.5 7H17v8.5"/>' },
  titular: { box: 20, paths: '<g><circle cx="10" cy="6.6" r="3.1"/><path d="M3.6 17.2c.3-3.5 3-5.6 6.4-5.6s6.1 2.1 6.4 5.6"/></g>' },
  entidade: { box: 20, paths: '<g><rect x="4.2" y="3" width="11.6" height="14.2" rx="1"/><path d="M7.4 6.6h.1M12.5 6.6h.1M7.4 10h.1M12.5 10h.1M8.6 17.2v-3.4h2.8v3.4" stroke-width="1.9"/></g>' },
  adjudicante: { box: 20, paths: '<g><path d="M2.8 7.8 10 3.2l7.2 4.6zM3 17h14M5.4 8.2v6.2M10 8.2v6.2M14.6 8.2v6.2"/></g>' },
  contrato: { box: 20, paths: '<g><rect x="3.6" y="2.8" width="12.8" height="14.4" rx="1.4"/><path d="M6.4 10h7M11 7.4l2.6 2.6-2.6 2.6"/></g>' },
  declaracao: { box: 20, paths: '<g><rect x="3.6" y="2.8" width="12.8" height="14.4" rx="1.4" stroke-dasharray="2.2 1.9"/></g><path fill="currentColor" stroke="none" d="M6.3 11.9V9.6c0-1.5.8-2.5 2.3-2.8v1c-.6.2-.9.6-.9 1.2h.9v2.9zm4.6 0V9.6c0-1.5.8-2.5 2.3-2.8v1c-.6.2-.9.6-.9 1.2h.9v2.9z"/>' },
  caso: { box: 20, paths: '<g><path d="M2.8 6.2c0-.8.6-1.4 1.4-1.4h3.5l1.6 1.9h6.5c.8 0 1.4.6 1.4 1.4v7.3c0 .8-.6 1.4-1.4 1.4H4.2c-.8 0-1.4-.6-1.4-1.4z"/><path d="M6 11.2h8M6 13.8h5"/></g>' },
} as const;

export type IconName = keyof typeof ICONS;
