// SPDX-License-Identifier: MIT
// Focus on one declaration in Studio's code graph: what it reaches (or what
// reaches it) up to N links away, and the call path between two
// declarations. Each step reads only the links of the declarations reached
// so far, through the store's source and target indexes.
import {
  callRoute,
  ROUTE_SEARCH_BOUND,
  type RouteSearch,
} from "../graph/command-queries-path.js";
import { linkEnd } from "../graph/store-link-ends.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import type { GraphLink } from "../graph/types.js";
import { lineOf } from "../shared/lines.js";
import {
  fileSource,
  sourceContext,
  sourceLines,
  STRUCTURE,
  type CodeGraphEdge,
  type EdgeClass,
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
  context?: SourceContext;
}
export interface FocusView {
  focus: string;
  direction: "out" | "in" | "path";
  depth: number;
  nodes: FocusNode[];
  /** Each step of a call path identifies the call used to reach the next node. */
  edges: (CodeGraphEdge & { site?: CallSite })[];
  /** Declarations reached but not shown (beyond the node limit; at least this many). */
  more: number;
  /** For a path: whether a call path was found within the depth. */
  found?: boolean;
  /** An unsuccessful search stopped before checking the full depth. */
  incomplete?: true;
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
      name: symbol.identity || symbol.name,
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
    const site: CallSite = { file: link.file, line: 0 };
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
  // Each declaration's links, counted per neighbour, busiest first.
  const links =
    direction === "out"
      ? `SELECT l.target AS other,l.kind AS kind,'resolved' AS class FROM graph_links l
         WHERE ${linkEnd("l.source", ":id")} AND l.target IS NOT NULL AND l.kind<>'${STRUCTURE}'
         UNION ALL SELECT c.symbol,l.kind,'all-of' FROM graph_links l
         JOIN graph_candidates c ON c.link=l.id WHERE ${linkEnd("l.source", ":id")} AND l.kind<>'${STRUCTURE}'`
      : `SELECT l.source AS other,l.kind AS kind,'resolved' AS class FROM graph_links l
         WHERE ${linkEnd("l.target", ":id")} AND l.source IS NOT NULL AND l.kind<>'${STRUCTURE}'
         UNION ALL SELECT l.source,l.kind,'all-of' FROM graph_candidates c
         JOIN graph_links l ON l.id=c.link
         WHERE c.symbol=:id AND l.source IS NOT NULL AND l.kind<>'${STRUCTURE}'`;
  const statement = store.db.prepare(
    `SELECT other,kind,class,count(*) AS n FROM (${links})
     WHERE other<>:id GROUP BY other,kind,class ORDER BY n DESC,other LIMIT ${NEIGHBOUR_LIMIT}`,
  );
  // Declarations are added nearest first until the node limit; links are
  // kept between the declarations shown, and the others are only counted.
  const hops = new Map<string, number>([[id, 0]]);
  const unshown = new Set<string>();
  const edges = new Map<string, CodeGraphEdge>();
  let frontier = [id];
  for (let hop = 1; hop <= depth && frontier.length; hop++) {
    const reached: string[] = [];
    for (const from of frontier) {
      store.readCheckpoint?.();
      for (const row of statement.iterate({ id: from })) {
        const other = row.other as string;
        if (!hops.has(other)) {
          if (hops.size >= NODE_LIMIT) {
            unshown.add(other);
            continue;
          }
          hops.set(other, hop);
          reached.push(other);
        }
        const [a, b] = direction === "out" ? [from, other] : [other, from];
        const key = JSON.stringify([a, b, row.kind, row.class]);
        const edge = edges.get(key);
        if (edge) edge.count += Number(row.n);
        else
          edges.set(key, {
            from: a,
            to: b,
            kind: row.kind as string,
            class: row.class as EdgeClass,
            count: Number(row.n),
          });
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
    ...(!route && search.incomplete && { incomplete: true as const }),
  };
}
