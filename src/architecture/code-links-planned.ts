// SPDX-License-Identifier: MIT
/** Planned code items (a plan's module, type, function… records) that no code
 * link reaches yet, each with the graph symbols that could be it. Suggestions
 * are never applied: linking stays an explicit `add` with the suggestion's
 * `symbol:` reference.
 *
 * Which symbols: the record's intended `location` when it has one (its
 * `symbol` name or qualified identity, in its `path` file when given; or the
 * record title in its `path` file), otherwise symbols named like the title.
 * `location.signature` is not compared. */
import type { PlanningRecords } from "./plan-entities.js";
import type { ArchitectureEntity, PlanLocation } from "./schema.js";
import type { ArchitectureStore } from "./store.js";
import { planRecord, planRowsFresh } from "./plan-rows.js";
import { graphView, openGraph, syncGraph } from "./code-links-graph.js";
import { scoped } from "./code-links-graph.js";
import type {
  CodeLinkOptions,
  GraphSummary,
  SymbolSummary,
} from "./code-links-types.js";
import * as graphStore from "../graph/store.js";

/** Plan kinds that name code, so a symbol can be suggested for them. */
const codeKinds = new Set([
  "module",
  "type",
  "interface",
  "function",
  "method",
  "field",
  "constant",
]);
const suggestionBound = 20;

export interface PlannedItem {
  id: string;
  title: string;
  kind: string;
  /** The record's intended location, when it has one. */
  location?: PlanLocation;
  /** Symbols at the intended location, or named like the title when there is
   * none; same kind first; block-local symbols are not offered. */
  suggestions: SymbolSummary[];
  suggestionsTruncated: boolean;
}

export async function plannedItems(
  root: string,
  records: PlanningRecords,
  linked: ReadonlySet<string>,
  options: CodeLinkOptions,
  store: ArchitectureStore | null,
): Promise<{ planned: PlannedItem[]; graph: GraphSummary | null }> {
  const unlinked: ArchitectureEntity[] = [];
  for (const r of records.each(codeKinds))
    if (!linked.has(r.id) && !r.conflictOf) unlinked.push(r);
  if (!unlinked.length) return { planned: [], graph: null };
  const { summary } = await syncGraph(root, options);
  const graph = openGraph(root);
  // Rows behind the active revision (a read-only open before any refresh):
  // match by title only.
  const rows = store && planRowsFresh(store.db) ? store.db : null;
  const planned: PlannedItem[] = unlinked.map((r) => {
    const location = rows
      ? planRecord(rows, r.id.replace(/^plan:/, ""))?.location
      : undefined;
    return {
      id: r.id,
      title: r.name,
      kind: r.kind,
      ...(location ? { location } : {}),
      suggestions: [],
      suggestionsTruncated: false,
    };
  });
  if (!graph) return { planned, graph: summary };
  try {
    graphStore.readCommandSnapshot(graph, () => {
      const view = graphView(graph, summary.failedFiles);
      for (const item of planned) {
        const where = item.location;
        const name = where?.symbol ?? item.title.trim();
        const found = graphStore
          .namedSymbols(graph, name, suggestionBound * 5 + 1)
          .filter(
            (s) =>
              !scoped(s) &&
              (where?.path === undefined || s.file === where.path),
          )
          .sort(
            (a, b) =>
              Number(b.kind === item.kind) - Number(a.kind === item.kind),
          );
        item.suggestionsTruncated = found.length > suggestionBound;
        item.suggestions = found
          .slice(0, suggestionBound)
          .map((s) =>
            view.summarize(
              s,
              (where ? "at the planned location; " : "") +
                (s.kind === item.kind
                  ? "name and kind match the planned item"
                  : "name matches the planned item"),
            ),
          );
      }
    });
  } finally {
    graphStore.close(graph);
  }
  return { planned, graph: summary };
}
