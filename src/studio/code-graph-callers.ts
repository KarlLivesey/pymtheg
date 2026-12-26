// SPDX-License-Identifier: MIT
// Calls that may lead to a declaration without its being certain: what
// `pymtheg graph callers` and the MCP server answer, summed up for its page.
import { shownName } from "../shared/symbol-names.js";
import { CALLER_COUNT_BOUND, queryGraph } from "../graph/command-queries.js";
import { graphLocations } from "../graph/command-locations.js";
import { isUnder, lineAt } from "../graph/uses.js";
import type { PossibleMatch } from "../graph/command-possible.js";
import type { GraphLink, GraphSymbol } from "../graph/types.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";

const CALLS = 50;
const strongest: readonly PossibleMatch[] = [
  "interface-method",
  "target-hint",
  "receiver-qualified",
  "name-only",
];
type Call = GraphLink & {
  matchKind: PossibleMatch;
  source: GraphSymbol | null;
  target: GraphSymbol | null;
};
export type PossibleCallers = NonNullable<ReturnType<typeof possibleCallers>>;

export function possibleCallers(
  store: SqliteGraphStore,
  id: string,
  /** Only calls written in this folder; "" is the project. */
  under = "",
) {
  const bound = CALLER_COUNT_BOUND;
  const { status, data } = queryGraph(store, "callers", [id], 1, bound);
  if (status !== "ok") return null;
  const calls = (data.possibleCallers as Call[])
    .filter(({ file }) => isUnder(file, under))
    .toSorted(
      (a, b) => strongest.indexOf(a.matchKind) - strongest.indexOf(b.matchKind),
    );
  // `of`: what they call for certain, which this declaration may answer. A
  // call that only shares the name is no reason: it is counted apart.
  type Reason = Exclude<PossibleMatch, "name-only">;
  const why: { match: Reason; of: string; count: number }[] = [];
  let named = 0;
  for (const { matchKind: match, target, targetName } of calls) {
    if (match === "name-only") {
      named++;
      continue;
    }
    const called = target ? shownName(target) : targetName;
    const of = match === "interface-method" ? called : "";
    const same = why.find((one) => one.match === match && one.of === of);
    if (same) same.count++;
    else why.push({ match, of, count: 1 });
  }
  const locations = graphLocations(store);
  const { name } = data.symbol as GraphSymbol;
  return {
    definite: (data.classCounts as { definite: number }).definite,
    may: calls.length - named,
    /** Calls of the same name, of which nothing more is known. */
    named,
    name,
    /** Counting stopped: there can be more. */
    atLeast: data.countsTruncated as boolean,
    looked: bound,
    /** The first index has not finished: no call was followed yet. */
    early: graphStore.atSyntaxLevel(store),
    why,
    calls: calls.slice(0, CALLS).map(({ source, file, range }) => ({
      name: source ? shownName(source) : "The file itself",
      file,
      ...lineAt(locations, file, range, name),
    })),
  };
}
