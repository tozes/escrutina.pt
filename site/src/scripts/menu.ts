/** Phone menu: a disclosure in the sticky header. */

export function mountMenu(button: HTMLButtonElement, nav: HTMLElement): void {
  function toggle(open: boolean): void {
    nav.toggleAttribute("data-aberto", open);
    button.setAttribute("aria-expanded", String(open));
  }
  const isOpen = () => nav.hasAttribute("data-aberto");

  button.addEventListener("click", () => toggle(!isOpen()));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !isOpen()) return;
    toggle(false);
    button.focus();
  });
  document.addEventListener("focusin", (event) => {
    if (isOpen() && !(event.target as Element).closest("header")) toggle(false);
  });
  window.addEventListener("pagehide", () => toggle(false));
}
