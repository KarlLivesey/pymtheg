// SPDX-License-Identifier: MIT
// Focus on one declaration in Studio's code graph: what it reaches (or what
// reaches it) up to N links away, and the call path between two
// declarations. Each step reads only the links of the declarations reached
// so far.
import { shownName } from "../shared/symbol-names.js";
import { generatedMethod } from "../graph/command-queries-view.js";
import { leavesOut, leftOutLine } from "../graph/left-out.js";
import {
  callRoute,
  ROUTE_SEARCH_BOUND,
  type RouteSearch,
} from "../graph/command-queries-path.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import type { GraphLink } from "../graph/types.js";
import { lineOf } from "../shared/lines.js";
import {
  fileSource,
  sourceContext,
  sourceLines,
  type CodeGraphEdge,
  type GraphSource,
  type SourceContext,
} from "./code-graph.js";

export interface FocusNode {
  id: string;
  name: string;
  kind: string;
  file: string;
  line: number;
  /** Links from the focused declaration (0 for itself). */
  hop: number;
}
interface CallSite {
  file: string;
  line: number;
  /** The called method, where the call leads to its type (`unwrittenText`). */
  method?: string;
  context?: SourceContext;
}
export interface FocusView {
  focus: string;
  direction: "out" | "in" | "path";
  depth: number;
  nodes: FocusNode[];
  /** Each step of a call path identifies the call used to reach the next node. */
  edges: (CodeGraphEdge & { site?: CallSite })[];
  /** Declarations reached but not shown (beyond the node limit). */
  more: number;
  /** One had more neighbours than were read: there can be more. */
  atLeast?: true;
  /** For a path: whether a call path was found within the depth. */
  found?: boolean;
  /** An unsuccessful search stopped before checking the full depth. */
  incomplete?: true;
  /** Files whose calls are not all in the graph, so not in this answer. */
  leftOut?: string;
}

/** What an answer about a symbol's callers says of files read in part. */
function leftOutOf(store: SqliteGraphStore, id: string) {
  const symbol = graphStore.getSymbol(store, id);
  const files =
    symbol && leavesOut(symbol.module) && graphStore.leftOutFiles(store);
  return files ? { leftOut: leftOutLine(files) } : {};
}

/** Locations belong to one graph version. The hop belongs to the current view. */
export type FocusLocations = Map<string, Omit<FocusNode, "hop">>;

const NODE_LIMIT = 60,
  LOCATION_LIMIT = 4 * NODE_LIMIT,
  /** Neighbours read per declaration, busiest first. */
  NEIGHBOUR_LIMIT = 200,
  MAX_DEPTH = 4;

/** Group positions by file so we read each source once and scan only as far
 * as the last requested declaration or call. Keep the original graph order. */
function located(
  store: SqliteGraphStore,
  ids: { id: string; hop: number }[],
  locations: FocusLocations,
  links: GraphLink[] = [],
) {
  const pending = new Map<string, ((file: GraphSource) => void)[]>();
  function request(path: string, read: (file: GraphSource) => void) {
    const group = pending.get(path);
    if (group) group.push(read);
    else pending.set(path, [read]);
  }

  const nodes: FocusNode[] = [];
  for (const { id, hop } of ids) {
    const cached = locations.get(id);
    if (cached) {
      store.readCheckpoint?.();
      nodes.push({ ...cached, hop });
      continue;
    }
    const symbol = graphStore.getSymbol(store, id);
    if (!symbol) continue;
    const node = {
      id,
      name: shownName(symbol),
      kind: symbol.kind,
      file: symbol.file,
      line: 0,
      hop,
    };
    nodes.push(node);
    const offset = symbol.range.start;
    request(node.file, (file) => {
      node.line = lineOf(sourceLines(file, offset), offset);
      if (locations.size >= LOCATION_LIMIT)
        locations.delete(locations.keys().next().value!);
      const { id, name, kind, line } = node;
      locations.set(id, { id, name, kind, file: node.file, line });
    });
  }
  const sites = links.map((link) => {
    const { unwrittenMethod: method } = generatedMethod(link);
    const site: CallSite = {
      file: link.file,
      line: 0,
      ...(method ? { method } : {}),
    };
    const offset = link.range.start;
    request(site.file, (file) => {
      const context = sourceContext(file, offset);
      if (context) site.context = context;
      site.line = context?.line ?? lineOf(sourceLines(file, offset), offset);
    });
    return site;
  });
  for (const [path, requests] of pending) {
    const file = fileSource(store, path);
    for (const read of requests) read(file);
  }
  return { nodes, sites };
}

/** Declarations linked from (`out`) or to (`in`) `id`, breadth first. */
export function focusView(
  store: SqliteGraphStore,
  id: string,
  direction: "out" | "in",
  depth: number,
  locations: FocusLocations,
): FocusView {
  depth = Math.max(1, Math.min(MAX_DEPTH, Math.floor(depth) || 1));
  // Declarations are added nearest first until the node limit; links are
  // kept between the declarations shown, and the others are only counted.
  const hops = new Map<string, number>([[id, 0]]);
  const unshown = new Set<string>();
  const edges = new Map<string, CodeGraphEdge>();
  let frontier = [id];
  let atLeast = false;
  for (let hop = 1; hop <= depth && frontier.length; hop++) {
    const reached: string[] = [];
    for (const from of frontier) {
      const neighbours = graphStore.linkedDeclarations(
        store,
        from,
        direction,
        NEIGHBOUR_LIMIT,
      );
      if (neighbours.length === NEIGHBOUR_LIMIT) atLeast = true;
      for (const linked of neighbours) {
        const { id: other, kind, class: edgeClass, count } = linked;
        if (!hops.has(other)) {
          if (hops.size >= NODE_LIMIT) {
            unshown.add(other);
            continue;
          }
          hops.set(other, hop);
          reached.push(other);
        }
        const [a, b] = direction === "out" ? [from, other] : [other, from];
        const key = JSON.stringify([a, b, kind, edgeClass]);
        const edge = edges.get(key);
        if (edge) edge.count += count;
        else edges.set(key, { from: a, to: b, kind, class: edgeClass, count });
      }
    }
    frontier = reached;
  }
  return {
    focus: id,
    direction,
    depth,
    nodes: located(
      store,
      [...hops].map(([node, hop]) => ({ id: node, hop })),
      locations,
    ).nodes,
    edges: [...edges.values()],
    more: unshown.size,
    ...(atLeast && { atLeast }),
    ...(direction === "in" && leftOutOf(store, id)),
  };
}

/** Studio draws only the definite route. Skip the reverse search for possible callers. */
export function pathView(
  store: SqliteGraphStore,
  from: string,
  to: string,
  depth: number,
  locations: FocusLocations,
): FocusView {
  depth = Math.max(1, Math.min(10, Math.floor(depth) || 6));
  const start = graphStore.getSymbol(store, from),
    target = graphStore.getSymbol(store, to);
  const empty: FocusView = {
    focus: from,
    direction: "path",
    depth,
    nodes: [],
    edges: [],
    more: 0,
    found: false,
  };
  if (!start || !target) return empty;
  const search: RouteSearch = {
    observed: new Map(),
    visited: new Set([from]),
    truncated: false,
  };
  const route = callRoute(
    store,
    search,
    from,
    to,
    depth,
    ROUTE_SEARCH_BOUND,
    "route-only",
  );
  const ids = route?.ids ?? [from, to];
  const links = route?.edges ?? [];
  const { nodes, sites } = located(
    store,
    ids.map((id, hop) => ({ id, hop })),
    locations,
    links,
  );
  return {
    ...empty,
    nodes,
    edges: links.map((link, i) => ({
      from: ids[i]!,
      to: ids[i + 1]!,
      site: sites[i]!,
      kind: link.kind,
      class: link.targetId === ids[i + 1] ? "resolved" : "all-of",
      count: 1,
    })),
    found: route !== null,
    ...leftOutOf(store, from),
    ...(!route && search.incomplete && { incomplete: true as const }),
  };
}
