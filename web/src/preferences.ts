// SPDX-License-Identifier: MIT
// How someone likes Studio to look. The page comes with what was chosen on
// its root element, and a choice goes to Studio, which keeps it for every
// project and every start.
import { api } from "./api";

type Preference = "theme" | "rail" | "editor";
export function savedPreference(name: Preference): string | undefined {
  return document.documentElement.dataset[name];
}

let sending: Promise<unknown> = Promise.resolve();
/** One after the other, so that the last choice is the one that stays. */
export function sendPreference(name: Preference, value: string) {
  const sent = sending.then(() => api("preferences", { [name]: value }));
  sending = sent.catch(() => {});
  return sent;
}
export function keepPreference(name: "theme" | "rail", value: string) {
  document.documentElement.dataset[name] = value;
  // Not kept: the choice still holds in this tab.
  void sendPreference(name, value).catch(() => {});
}
