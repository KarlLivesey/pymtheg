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
export const verbOf = (kind: string) =>
  said[kind as PlanConnectionKind] ??
  (kind === "references" ? "refers to" : kind.replaceAll("-", " "));
