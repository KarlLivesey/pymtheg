// SPDX-License-Identifier: MIT
/** Planned code items (a plan's module, type, function… records) that no code
 * link reaches yet, each with the graph symbols that could be it. Suggestions
 * are never applied: linking stays an explicit `add` with the suggestion's
 * `symbol:` reference. */
import type { ArchitectureEntity } from "./schema.js";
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
  /** Symbols whose name or qualified identity equals the record title, same
   * kind first; block-local symbols are not offered. */
  suggestions: SymbolSummary[];
  suggestionsTruncated: boolean;
}

export async function plannedItems(
  root: string,
  records: ArchitectureEntity[],
  linked: ReadonlySet<string>,
  options: CodeLinkOptions,
): Promise<{ planned: PlannedItem[]; graph: GraphSummary | null }> {
  const unlinked = records.filter(
    (r) => codeKinds.has(r.kind) && !linked.has(r.id) && !r.conflictOf,
  );
  if (!unlinked.length) return { planned: [], graph: null };
  const { summary } = await syncGraph(root, options);
  const graph = openGraph(root);
  const planned = unlinked.map((r) => ({
    id: r.id,
    title: r.name,
    kind: r.kind,
    suggestions: [] as SymbolSummary[],
    suggestionsTruncated: false,
  }));
  if (!graph) return { planned, graph: summary };
  try {
    graphStore.readCommandSnapshot(graph, () => {
      const view = graphView(graph, summary.failedFiles);
      for (const item of planned) {
        const found = graphStore
          .namedSymbols(graph, item.title.trim(), suggestionBound * 5 + 1)
          .filter((s) => !scoped(s))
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
              s.kind === item.kind
                ? "name and kind match the planned item"
                : "name matches the planned item",
            ),
          );
      }
    });
  } finally {
    graphStore.close(graph);
  }
  return { planned, graph: summary };
}
