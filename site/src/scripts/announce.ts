/** One polite live region for what a control has just done. */
let live: HTMLElement | undefined;

export function announce(text: string): void {
  if (!live) {
    live = document.createElement("p");
    live.className = "sr-only";
    live.setAttribute("role", "status");
    document.body.append(live);
  }
  live.textContent = text;
}
