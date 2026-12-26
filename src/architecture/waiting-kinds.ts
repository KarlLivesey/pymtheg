// SPDX-License-Identifier: MIT
/** Planned connection kinds by which a record waits for its target. */
export const waitsForTarget: ReadonlySet<string> = new Set([
  "depends-on",
  "calls",
  "uses-type",
  "imports",
  "extends",
  "implements",
  "tests",
]);
