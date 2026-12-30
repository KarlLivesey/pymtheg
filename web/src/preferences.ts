// SPDX-License-Identifier: MIT
// How someone likes Studio to look. The page comes with what was chosen on
// its root element, and a choice goes to Studio, which keeps it for every
// project and every start.
import { api } from "./api";

export function savedPreference(
  name: "theme" | "rail" | "editor",
): string | undefined {
  return document.documentElement.dataset[name];
}
export function keepPreference(name: "theme" | "rail", value: string) {
  document.documentElement.dataset[name] = value;
  // Not kept: the choice still holds in this tab.
  void api("preferences", { [name]: value }).catch(() => {});
}
