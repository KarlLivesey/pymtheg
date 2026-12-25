// SPDX-License-Identifier: MIT
// Light, dark or as the system: the choice, kept in this browser. A change
// of the theme is one step. Without care every colour that eases under the
// pointer would fade from one theme to the other through greys that cannot
// be read.
const key = "pymtheg.theme";
export type Theme = "system" | "light" | "dark";

export function savedTheme(): Theme {
  try {
    const value = localStorage.getItem(key);
    if (value === "light" || value === "dark") return value;
  } catch {
    // Storage can be disabled in a private browser.
  }
  return "system";
}

/** Makes a change of colours with no easing: the page's styles are worked
 * out once while nothing may ease. */
function atOnce(change: () => void) {
  const root = document.documentElement;
  root.classList.add("at-once");
  change();
  root.getBoundingClientRect();
  root.classList.remove("at-once");
}

const show = (theme: Theme) =>
  atOnce(() => {
    document.documentElement.dataset.theme = theme;
  });

export function chooseTheme(theme: Theme) {
  show(theme);
  try {
    localStorage.setItem(key, theme);
  } catch {
    // The choice still works in this tab.
  }
}

show(savedTheme());
// The browser itself changes the system's theme: what began to ease under
// the pointer is ended before it is drawn.
window
  .matchMedia("(prefers-color-scheme: dark)")
  .addEventListener("change", () => atOnce(() => {}));
