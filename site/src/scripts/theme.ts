/** Theme toggle. The head script applied the saved theme before first paint. */

type Theme = "light" | "dark";
const root = document.documentElement;

function current(): Theme {
  return root.dataset.theme === "light" ? "light" : "dark";
}

/** What storage says now; the theme on screen when storage is blocked. */
function saved(): Theme {
  try {
    return localStorage.getItem("theme") === "light" ? "light" : "dark";
  } catch {
    return current();
  }
}

export function mountTheme(button: HTMLButtonElement): void {
  const text = button.querySelector<HTMLElement>(".tema-texto")!;

  function apply(theme: Theme): void {
    root.dataset.theme = theme;
    text.textContent = theme === "dark" ? "Mudar para o tema claro" : "Mudar para o tema escuro";
    button.title = text.textContent;
  }

  button.addEventListener("click", () => {
    const next = current() === "dark" ? "light" : "dark";
    apply(next);
    try {
      localStorage.setItem("theme", next);
    } catch {
      // Storage blocked: the choice lasts for this page.
    }
  });
  // A page from the back/forward cache keeps the theme it left with.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) apply(saved());
  });
  apply(current());
}
