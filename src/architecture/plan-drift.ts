// SPDX-License-Identifier: MIT
/** Drift between the plan's connections and the code's.
 *
 * A planned connection is a link between two planning records (`plan:A`
 * depends-on `plan:B`, …). A code connection between two records is a graph
 * link with a known target set from one record's code to the other's, where a
 * record's code is its linked symbols with their members and nested symbols
 * (`plan-ownership.ts`). Pairs are compared without direction, because planning
 * kinds such as `satisfies` or `tests` can point either way.
 *
 * - `unplanned`: the code connects two records the plan does not.
 * - `missing`: the plan connects two records that both have code, and no
 *   graph link joins them while both sides' links are fully resolved.
 * - `unconfirmed`: as missing, but an unresolved graph link or a failed file
 *   on either side could be the connection, so absence is not claimed.
 * Records without current code are not drift: they are not built yet. */
import { graphView, openGraph } from "./code-links-graph.js";
import type { CodeLinkOptions, GraphSummary } from "./code-links-types.js";
import { requirePlanSnapshot } from "./plan-versions-store.js";
import { planVersionsSchema, PlanVersionError } from "./plan-versions.js";
import * as graphStore from "../graph/store.js";
import { ownedSymbols } from "./plan-ownership.js";
import type { GraphLink, GraphSymbol } from "../graph/types.js";

export interface DriftPair {
  from: string;
  to: string;
}
export interface PlanDrift {
  schema: typeof planVersionsSchema;
  revision: string;
  /** Planned connections between records that both have current code. */
  compared: number;
  unplanned: (DriftPair & {
    /** Up to three code links that make the connection. */
    via: { from: string; to: string; path: string; kind: string }[];
  })[];
  missing: (DriftPair & { kind: string })[];
  unconfirmed: (DriftPair & { kind: string; reason: string })[];
  /** Each list above is one page (`offset`, `limit`); these are their sizes. */
  unplannedTotal: number;
  missingTotal: number;
  unconfirmedTotal: number;
  offset: number;
  limit: number;
  graph: GraphSummary | null;
}
export interface PlanDriftInput extends CodeLinkOptions {
  /** The page of each list (default 0 and 100). */
  offset?: number;
  limit?: number;
}

/** Each list cut to the requested page, with its size kept. */
function paged(result: PlanDrift): PlanDrift {
  const cut = <T>(list: T[]) =>
    list.slice(result.offset, result.offset + result.limit);
  return {
    ...result,
    unplanned: cut(result.unplanned),
    missing: cut(result.missing),
    unconfirmed: cut(result.unconfirmed),
    unplannedTotal: result.unplanned.length,
    missingTotal: result.missing.length,
    unconfirmedTotal: result.unconfirmed.length,
  };
}

const pairKey = (a: string, b: string) =>
  a < b ? JSON.stringify([a, b]) : JSON.stringify([b, a]);

const targets = (link: GraphLink) =>
  link.resolution !== "resolved"
    ? []
    : link.targetId
      ? [link.targetId]
      : link.candidates.map((c) => c.id);

export async function planDrift(
  input: PlanDriftInput = {},
): Promise<PlanDrift> {
  const offset = input.offset ?? 0,
    limit = input.limit ?? 100;
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new PlanVersionError(
      "invalid-input",
      "offset must be a whole number from 0 and limit from 1 to 1000.",
    );
  const { root, snapshot } = await requirePlanSnapshot(input);
  const result: PlanDrift = {
    schema: planVersionsSchema,
    revision: snapshot.revision,
    compared: 0,
    unplanned: [],
    missing: [],
    unconfirmed: [],
    unplannedTotal: 0,
    missingTotal: 0,
    unconfirmedTotal: 0,
    offset,
    limit,
    graph: snapshot.graph,
  };
  // Record → its current linked graph symbols; and symbol → record.
  const recordSymbols = new Map<string, string[]>();
  for (const [item, links] of snapshot.links) {
    const ids = links.flatMap((l) => (l.graphId ? [l.graphId] : []));
    if (ids.length) recordSymbols.set("plan:" + item, ids);
  }
  const planned = new Map<string, DriftPair & { kind: string }>();
  for (const item of snapshot.plan.items)
    for (const link of item.links) {
      const from = "plan:" + item.id;
      if (
        link.target !== from &&
        recordSymbols.has(from) &&
        recordSymbols.has(link.target)
      )
        planned.set(pairKey(from, link.target), {
          from,
          to: link.target,
          kind: link.kind,
        });
    }
  result.compared = planned.size;
  const graph = recordSymbols.size ? openGraph(root) : null;
  if (!graph) return paged(result);
  const found = new Map<string, PlanDrift["unplanned"][number]>();
  const uncertain = new Map<string, string>();
  try {
    graphStore.readCommandSnapshot(graph, () => {
      const view = graphView(graph, snapshot.graph?.failedFiles ?? []);
      // Each record's code: its linked symbols with their members and nested
      // symbols. A symbol linked directly belongs to that record first.
      const owned = new Map<string, GraphSymbol[]>();
      const owner = new Map<string, string>();
      for (const [record, ids] of recordSymbols)
        for (const id of ids) owner.set(id, record);
      for (const [record, ids] of recordSymbols)
        for (const id of ids) {
          const symbol = graphStore.getSymbol(graph, id);
          if (!symbol) continue;
          if (view.fileStatus(symbol.file)?.status !== "clean")
            uncertain.set(record, `${symbol.file} did not parse cleanly`);
          const list = ownedSymbols(graph, symbol);
          owned.set(record, [...(owned.get(record) ?? []), ...list]);
          for (const s of list) if (!owner.has(s.id)) owner.set(s.id, record);
        }
      for (const [record, nested] of owned) {
        for (const source of nested.filter((s) => owner.get(s.id) === record))
          for (const link of graphStore.outgoing(graph, source.id)) {
            if (link.resolution === "unresolved")
              uncertain.set(
                record,
                `an unresolved ${link.kind} to ${link.targetName} in ${link.file}`,
              );
            for (const target of targets(link)) {
              const other = owner.get(target);
              if (!other || other === record) continue;
              const key = pairKey(record, other);
              const entry = found.get(key) ?? {
                from: record,
                to: other,
                via: [],
              };
              if (entry.via.length < 3)
                entry.via.push({
                  from: source.identity,
                  to: graphStore.getSymbol(graph, target)?.identity ?? target,
                  path: link.file,
                  kind: link.kind,
                });
              found.set(key, entry);
            }
          }
      }
    });
  } finally {
    graphStore.close(graph);
  }
  for (const [key, entry] of found)
    if (!planned.has(key)) result.unplanned.push(entry);
  for (const [key, pair] of planned) {
    if (found.has(key)) continue;
    const reason = uncertain.get(pair.from) ?? uncertain.get(pair.to);
    if (reason) result.unconfirmed.push({ ...pair, reason });
    else result.missing.push(pair);
  }
  return paged(result);
}
