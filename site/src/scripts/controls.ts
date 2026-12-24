/** Behaviour of the ds components. Each instance only touches its own elements. */
import { announce } from "./announce";

const collator = new Intl.Collator("pt", { numeric: true });

/* ──────────── Copy ──────────── */

const FEEDBACK_MS = 1600;

/** Leaves the identifier selected when the clipboard refuses. */
function selectIdentifier(button: HTMLElement): void {
  const text = button.parentElement!.querySelector(".ds-id-valor");
  if (text) getSelection()?.selectAllChildren(text);
}

function mountCopy(): void {
  document.addEventListener("click", async (event) => {
    const button = (event.target as Element).closest<HTMLElement>("[data-copiar]");
    if (!button) return;
    const value = button.dataset.copiar!;
    try {
      await navigator.clipboard.writeText(value);
      button.dataset.copiado = "";
      announce(`Copiado: ${value}`);
      setTimeout(() => {
        delete button.dataset.copiado;
        announce("");
      }, FEEDBACK_MS);
    } catch {
      selectIdentifier(button);
      announce("Não foi possível copiar. O identificador ficou selecionado.");
    }
  });
}

/* ──────────── Tabs ──────────── */

function mountTabs(root: HTMLElement): void {
  const param = root.dataset.tabs!;
  const tabs = [...root.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const panels = [...root.querySelectorAll<HTMLElement>("[role=tabpanel]")];
  const ids = panels.map((panel) => panel.id);
  if (!tabs.length || !panels.length) return;
  root.classList.add("js");

  function select(id: string): void {
    for (const tab of tabs) {
      const on = tab.getAttribute("aria-controls") === id;
      tab.setAttribute("aria-selected", String(on));
      tab.tabIndex = on ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.id !== id;
  }

  function restore(): void {
    const url = new URL(location.href);
    const wanted = [url.hash.slice(1), url.searchParams.get(param)];
    select(wanted.find((id) => id && ids.includes(id)) ?? ids[0]!);
  }

  function open(tab: HTMLButtonElement): void {
    if (tab.getAttribute("aria-selected") === "true") return;
    const id = tab.getAttribute("aria-controls")!;
    const url = new URL(location.href);
    if (ids.includes(url.hash.slice(1))) url.hash = "";
    if (id === ids[0]) url.searchParams.delete(param);
    else url.searchParams.set(param, id);
    history.pushState(null, "", url);
    select(id);
  }

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => open(tab));
    tab.addEventListener("keydown", (event) => {
      const next = {
        ArrowRight: (i + 1) % tabs.length,
        ArrowLeft: (i - 1 + tabs.length) % tabs.length,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      tabs[next]!.focus();
      open(tabs[next]!);
    });
  });
  // Fires for Back, Forward and a changed #fragment alike.
  window.addEventListener("popstate", restore);
  restore();
}

/* ──────────── Tables ──────────── */

type Direction = "ascending" | "descending";

/** Missing values go last either way; ties keep the published order. */
function sortRows(
  rows: readonly HTMLTableRowElement[],
  read: (row: HTMLTableRowElement) => string,
  direction: Direction,
): HTMLTableRowElement[] {
  const sign = direction === "ascending" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const [x, y] = [read(a), read(b)];
    if (!x || !y) return Number(!x) - Number(!y);
    const [m, n] = [Number(x), Number(y)];
    return sign * (Number.isNaN(m) || Number.isNaN(n) ? collator.compare(x, y) : m - n);
  });
}

function mountSort(
  table: HTMLTableElement,
  headers: readonly HTMLTableCellElement[],
  read: (row: HTMLTableRowElement, header: HTMLTableCellElement) => string,
  first: (header: HTMLTableCellElement) => Direction,
  apply: (compare: (rows: readonly HTMLTableRowElement[]) => HTMLTableRowElement[]) => void,
): void {
  for (const header of headers) {
    header.querySelector("button")!.addEventListener("click", () => {
      const now = header.getAttribute("aria-sort");
      const next: Direction =
        now === "ascending" ? "descending" : now === "descending" ? "ascending" : first(header);
      for (const other of table.querySelectorAll("th[aria-sort]")) other.setAttribute("aria-sort", "none");
      header.setAttribute("aria-sort", next);
      apply((rows) => sortRows(rows, (row) => read(row, header), next));
    });
  }
}

function mountDataTable(root: HTMLElement): void {
  const table = root.querySelector("table")!;
  const body = table.tBodies[0]!;
  const rows = [...body.rows];
  const count = root.querySelector<HTMLElement>("[data-estado]")!;
  const empty = root.querySelector<HTMLElement>("[data-vazio]")!;
  const nf = new Intl.NumberFormat("pt-PT");
  const read = (row: HTMLTableRowElement, column: string) =>
    row.querySelector<HTMLElement>(`[data-coluna="${column}"]`)?.dataset.valor ?? "";

  mountSort(
    table,
    [...table.querySelectorAll<HTMLTableCellElement>("th[data-coluna]")],
    (row, header) => read(row, header.dataset.coluna!),
    (header) => header.dataset.primeira as Direction,
    (sort) => body.append(...sort(rows)),
  );

  const chips = [...document.querySelectorAll<HTMLElement>(`[data-filtro][aria-controls~="${root.id}"]`)];
  const passes = (value: string, wanted: string) => (wanted === "+" ? Number(value) > 0 : value === wanted);
  function filter(): void {
    const on = chips.filter((c) => c.getAttribute("aria-pressed") === "true" && c.dataset.filtro);
    let shown = 0;
    for (const row of rows) {
      row.hidden = !on.every((c) => passes(read(row, c.dataset.filtroColuna!), c.dataset.filtro!));
      if (!row.hidden) shown++;
    }
    empty.hidden = shown > 0;
    const total = `${nf.format(rows.length)} ${rows.length === 1 ? "linha" : "linhas"}`;
    count.textContent = shown === rows.length ? total : `${nf.format(shown)} de ${total}`;
  }
  if (chips.length) document.addEventListener(FILTERED, filter);
}

/** Every filtered table reads the chips again. */
const FILTERED = "filtrado";

function mountFilters(): void {
  const chips = [...document.querySelectorAll<HTMLElement>("[data-filtro]")];
  if (!chips.length) return;
  const rivals = (chip: HTMLElement) => chips.filter((c) =>
    c.dataset.filtroColuna === chip.dataset.filtroColuna && c.getAttribute("aria-controls") === chip.getAttribute("aria-controls"));
  const press = (chip: HTMLElement) => {
    for (const other of rivals(chip)) other.setAttribute("aria-pressed", String(other === chip));
  };

  function restore(): void {
    const { searchParams } = new URL(location.href);
    // The chip without a code is the one that keeps every row.
    for (const usual of chips.filter((c) => c.dataset.parametro && !c.dataset.codigo)) {
      const code = searchParams.get(usual.dataset.parametro!);
      press(rivals(usual).find((c) => code && c.dataset.codigo === code) ?? usual);
    }
    document.dispatchEvent(new Event(FILTERED));
  }

  for (const chip of chips) {
    chip.addEventListener("click", () => {
      if (chip.getAttribute("aria-pressed") === "true") return;
      press(chip);
      const { parametro, codigo } = chip.dataset;
      if (parametro) {
        const url = new URL(location.href);
        if (codigo) url.searchParams.set(parametro, codigo);
        else url.searchParams.delete(parametro);
        history.pushState(null, "", url);
      }
      document.dispatchEvent(new Event(FILTERED));
    });
  }
  window.addEventListener("popstate", restore);
  restore();
}

/** Hand-written tables of the bodies not yet on DataTable: sorting and pages. */
function mountLegacyTable(table: HTMLTableElement): void {
  const body = table.tBodies[0];
  if (!body) return;
  const isRest = (row: HTMLTableRowElement) => row.classList.contains("row-rest");
  const original = [...body.rows].filter((row) => !isRest(row));
  const rest = [...body.rows].filter(isRest);
  const size = Number(table.dataset.pageSize) || original.length;
  const pages = Math.ceil(original.length / size);
  let rows = original;
  let page = 0;

  const pager = document.createElement("div");
  pager.className = "table-pager";
  pager.innerHTML =
    '<span class="pager-range"></span><span class="pager-btns">' +
    '<button type="button">anterior</button><button type="button">seguinte</button></span>';
  const [previous, next] = pager.querySelectorAll("button");

  function render(): void {
    rows.forEach((row, i) => (row.hidden = Math.floor(i / size) !== page));
    body!.append(...rows, ...rest);
    const end = Math.min((page + 1) * size, rows.length);
    pager.firstElementChild!.textContent = `${page * size + 1}–${end} de ${rows.length}`;
    previous!.disabled = page === 0;
    next!.disabled = page >= pages - 1;
  }
  function turn(by: number): void {
    page += by;
    render();
  }
  previous!.addEventListener("click", () => turn(-1));
  next!.addEventListener("click", () => turn(1));
  if (pages > 1) table.closest(".table-wrap")!.after(pager);

  mountSort(
    table,
    [...table.querySelectorAll<HTMLTableCellElement>("th[data-sort-key]")],
    (row, header) => row.getAttribute(`data-${header.dataset.sortKey}`) ?? "",
    () => "descending",
    (sort) => {
      rows = sort(original);
      page = 0;
      render();
    },
  );
  render();
}

export function mountControls(): void {
  mountCopy();
  document.querySelectorAll<HTMLElement>("[data-tabs]").forEach(mountTabs);
  document.querySelectorAll<HTMLElement>("[data-tabela]").forEach(mountDataTable);
  mountFilters();
  document.querySelectorAll<HTMLTableElement>("table[data-sortable]").forEach(mountLegacyTable);
}
