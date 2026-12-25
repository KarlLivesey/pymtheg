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

const dark = window.matchMedia("(prefers-color-scheme: dark)");
/** The system's theme is set by name too: left to the browser, its change
 * would ease before anyone could say no. */
const show = (theme: Theme) =>
  atOnce(() => {
    document.documentElement.dataset.theme =
      theme !== "system" ? theme : dark.matches ? "dark" : "light";
  });
let chosen = savedTheme();

export function chooseTheme(theme: Theme) {
  chosen = theme;
  show(theme);
  try {
    localStorage.setItem(key, theme);
  } catch {
    // The choice still works in this tab.
  }
}

show(chosen);
dark.addEventListener("change", () => show(chosen));
