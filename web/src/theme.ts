// SPDX-License-Identifier: MIT
// Light, dark or as the system: the choice, which the page comes with. A change
// of the theme is one step. Without care every colour that eases under the
// pointer would fade from one theme to the other through greys that cannot
// be read.
import { keepPreference, savedPreference } from "./preferences";

export type Theme = "system" | "light" | "dark";

export function savedTheme(): Theme {
  const value = savedPreference("theme");
  return value === "light" || value === "dark" ? value : "system";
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

export function chooseTheme(theme: Theme) {
  atOnce(() => keepPreference("theme", theme));
}

// The browser itself changes the system's theme: what began to ease under
// the pointer is ended before it is drawn.
window
  .matchMedia("(prefers-color-scheme: dark)")
  .addEventListener("change", () => atOnce(() => {}));
