// SPDX-License-Identifier: MIT
// What is being changed, for all of Studio: until it is known what became of
// it, nothing is offered to be taken back (undo.ts).
const underWay = new Set<Promise<unknown>>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};

/** What is sent and yet is no change that could stand in the way of taking
 * one back: `api` counts everything else that it sends. */
const noChange = new Set([
  // It only looks, and asks with more than fits an address.
  "architecture/source-selection",
  "architecture/source-contract",
  "architecture/import-preview",
  "architecture/history-preview",
  "code-graph/plan-level",
  "declaration",
  "declaration/imports",
  "interface",
  "blocks",
  "format",
  "report",
  "scaffold",
  "implementation-check",
  // One's own drafts and settings: they are kept while one types.
  "architecture/draft",
  "recovery",
  "preferences",
  // Checks and the reading of the code: they can last for minutes.
  "run",
  "cancel",
  "try-inputs",
  "code-index",
  "code-index/cancel",
  // Asked with more than an address holds.
  "architecture/plan-list",
]);
export const isChange = (path: string) =>
  !noChange.has(path.replace(/\?.*/, ""));

export const isAnySaving = () => underWay.size > 0;
/** Counts `saving` until it is known what became of it. */
export function countSaving<T>(saving: Promise<T>): Promise<T> {
  underWay.add(saving);
  tell();
  const end = () => {
    underWay.delete(saving);
    tell();
  };
  void saving.then(end, end);
  return saving;
}
export function onSaving(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
