// SPDX-License-Identifier: MIT
// What each answer to the trust question means (D22), for the command line, the
// MCP server and Studio.
import type { TrustGivenBy } from "./config.js";

/** Who gave an answer, inside a sentence. An agent chose its name itself. */
export const answeredBy = (by: TrustGivenBy): string =>
  by.kind !== "agent"
    ? by.kind === "Studio"
      ? "Studio"
      : "the command line"
    : by.name
      ? `the agent ${by.name}`
      : "an agent";

/** What trusted allows. */
export const trustedMeaning =
  "the languages' official build tools may run on this project; for some languages that runs its build scripts and macros, as building it would.";

/**
 * D22: what source only means, said the same way on every surface. None of
 * the repository's code runs; fetching its declared dependencies into the
 * package cache from a copy of the manifests is allowed, as the download
 * answer says (decisions: Rust modules).
 */
export const sourceOnlyMeaning =
  "Pymtheg runs none of the repository's code (no build scripts, macros or tests) and no Git on it. It reads the repository's files and writes its own .pymtheg/ files; as your download answer allows, a package tool may fetch the declared dependencies into your package cache from a copy of the manifests.";

/** The same in short, for whoever is asked: what one has to know to answer. */
export const trustInShort = {
  trusted:
    "The languages’ build tools may run its build scripts and macros, as building it does.",
  "source-only":
    "None of its code runs: no build scripts, macros or tests. What only a build knows stays unknown. The packages it names may still be fetched.",
} as const;
