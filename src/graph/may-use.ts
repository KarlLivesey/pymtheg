// SPDX-License-Identifier: MIT
// Calls that may lead to a declaration without its being certain, by why they
// may, as the same rows as its certain users (uses.ts); and apart from them
// those that only share its name. The answer is that of `callers`, which
// `pymtheg graph callers` and the MCP server give.
import { shownName } from "../shared/symbol-names.js";
import { graphLocations } from "./command-locations.js";
import { CALLER_COUNT_BOUND, queryGraph } from "./command-queries.js";
import type { PossibleMatch } from "./command-possible.js";
import type { LinkSite, SqliteGraphStore } from "./store.js";
import * as graphStore from "./store.js";
import type { GraphLink, GraphSymbol } from "./types.js";
import { isTestPath } from "./test-paths.js";
import { isUnder, rowsOf, usersIn, type Sites, type Use } from "./uses.js";

/** Why a call may lead here: that only the name is the same is no reason. */
export interface MayReason {
  match: Exclude<PossibleMatch, "name-only">;
  /** What they call for certain, which this declaration may answer. */
  of: string;
  calls: number;
  /** Those calls by who makes them. */
  uses: Use[];
}
export interface MayUse {
  /** The declaration's own name. */
  name: string;
  /** Calls that lead here for certain, wherever they are. */
  definite: number;
  /** The strongest reason first. */
  reasons: MayReason[];
  /** Calls of the same name, of which nothing more is known. */
  named: { calls: number; uses: Use[] };
  /** Counting stopped after `looked`: there can be more. */
  atLeast: boolean;
  looked: number;
  /** The first index has not finished: no call was followed yet. */
  early: boolean;
}
const strongest: readonly PossibleMatch[] = [
  "interface-method",
  "target-hint",
  "receiver-qualified",
];
type Call = GraphLink & {
  matchKind: PossibleMatch;
  source: GraphSymbol | null;
  target: GraphSymbol | null;
};

export function mayUse(
  store: SqliteGraphStore,
  id: string,
  {
    under = "",
    limit,
    named = 0,
  }: {
    /** Only calls written in this folder; "" is the project. */
    under?: string;
    /** Rows for each reason. */
    limit: number;
    /** Rows of those that only share the name. */
    named?: number;
  },
): MayUse | null {
  const { status, data } = queryGraph(
    store,
    "callers",
    [id],
    1,
    CALLER_COUNT_BOUND,
  );
  if (status !== "ok") return null;
  const symbol = data.symbol as GraphSymbol;
  const byReason = new Map<
    string,
    { match: PossibleMatch; of: string; sites: LinkSite[] }
  >();
  for (const call of data.possibleCallers as Call[]) {
    const { matchKind: match, source, target, file, kind, range } = call;
    if (!isUnder(file, under)) continue;
    const called = target ? shownName(target) : call.targetName;
    const of = match === "interface-method" ? called : "";
    const key = `${match} ${of}`;
    let reason = byReason.get(key);
    if (!reason) byReason.set(key, (reason = { match, of, sites: [] }));
    reason.sites.push({
      other: source?.id ?? null,
      name: source?.name ?? "",
      identity: source?.identity ?? "",
      symbolKind: source?.kind ?? "",
      file,
      at: file,
      kind,
      start: range.start,
      stop: range.end,
    });
  }
  const locations = graphLocations(store);
  // Tests come last, as among the certain ones.
  const rows = (sites: LinkSite[], most: number) => {
    const users = usersIn(sites);
    const [code, tests] = [false, true].map((test) =>
      users.filter(([{ file }]) => isTestPath(file) === test),
    ) as [Sites[], Sites[]];
    return [
      ...rowsOf(locations, code, symbol, most),
      ...rowsOf(locations, tests, symbol, Math.max(0, most - code.length)),
    ];
  };
  const same = byReason.get("name-only ")?.sites ?? [];
  return {
    name: symbol.name,
    definite: (data.classCounts as { definite: number }).definite,
    reasons: strongest.flatMap((match) =>
      [...byReason.values()]
        .filter((reason) => reason.match === match)
        .map(({ of, sites }) => ({
          match: match as MayReason["match"],
          of,
          calls: sites.length,
          uses: rows(sites, limit),
        })),
    ),
    named: { calls: same.length, uses: rows(same, named) },
    atLeast: data.countsTruncated as boolean,
    looked: CALLER_COUNT_BOUND,
    early: graphStore.atSyntaxLevel(store),
  };
}
