// SPDX-License-Identifier: MIT
import type { PlanConnectionKind } from "../../../src/architecture/schema";

/** How one is connected with the other, as one says it of the first. */
const said: Record<PlanConnectionKind, string> = {
  "depends-on": "needs",
  satisfies: "satisfies",
  tests: "tests",
  implements: "implements",
  supersedes: "replaces",
  supports: "supports",
  calls: "calls",
  "uses-type": "uses the type",
  imports: "imports",
  extends: "extends",
};
/** Those that only an imported design has. */
const others: Record<string, string> = {
  call: "calls",
  references: "refers to",
  "section-of": "is a section of",
  "declared-in": "is declared in",
};
const words: Record<string, string> = { ...said, ...others };
/** A design can call a connection anything, "constructor" too. */
export const verbOf = (kind: string) =>
  (Object.hasOwn(words, kind) && words[kind]) || kind.replaceAll("-", " ");
