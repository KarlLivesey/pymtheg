// SPDX-License-Identifier: MIT
// The reads of a graph, whichever way its file stores it. This is the one
// place that knows there are two layouts: a caller opens a graph and gets the
// same functions with the same answers. Only a first index of a graph stored
// by number answers from syntax until it finishes, and says so.
import { openDatabase } from "../storage/local.js";
import * as numbered from "./numbered/reads.js";
import { atSyntaxLevel } from "./numbered/read.js";
import { NUMBERED_SCHEMA } from "./numbered/schema.js";
import { closeNumberedStore, openNumberedStore } from "./numbered/store.js";
import * as folders from "./store-folders.js";
import * as runs from "./store-runs.js";
import * as search from "./store-search.js";
import * as view from "./store-view.js";
import * as store from "./store-today.js";

type Reads = typeof numbered;
/** What a read takes after its store. */
type Asked<F> = F extends (store: never, ...asked: infer A) => unknown
  ? A
  : never;
/** The reads of one layout: the names of the other's, and their answers. */
type ReadsOf<Store> = {
  [Name in keyof Reads]: (
    store: Store,
    ...asked: Asked<Reads[Name]>
  ) => ReturnType<Reads[Name]>;
};
/** The reads of one open graph. */
export type GraphReads = {
  [Name in keyof Reads]: (
    ...asked: Asked<Reads[Name]>
  ) => ReturnType<Reads[Name]>;
};
export interface OpenGraph {
  readonly projectId: string;
  readonly reads: GraphReads;
  /** Whether answers rest on syntax alone: no link has been decided yet. */
  atSyntaxLevel(): boolean;
  close(): void;
}

const stored: ReadsOf<store.SqliteGraphStore> = {
  ...store,
  ...view,
  ...search,
  ...folders,
  ...runs,
  currentRollup: (graph) => folders.currentRollup(graph)!,
};
const names = Object.keys(numbered) as (keyof Reads)[];
const bind = <Store>(reads: ReadsOf<Store>, graph: Store): GraphReads =>
  Object.fromEntries(
    names.map((name) => [
      name,
      (...asked: unknown[]) =>
        (reads[name] as (...all: unknown[]) => unknown)(graph, ...asked),
    ]),
  ) as GraphReads;

/** Opens the graph at `path` for reading. */
export function openGraphReads(path: string, projectId?: string): OpenGraph {
  const readOnly = { readOnly: true };
  if (isNumbered(path)) {
    const graph = openNumberedStore(path, projectId, readOnly);
    return {
      projectId: graph.projectId,
      reads: bind(numbered, graph),
      atSyntaxLevel: () => atSyntaxLevel(graph),
      close: () => closeNumberedStore(graph),
    };
  }
  const graph = store.openSqliteGraphStore(path, projectId, readOnly);
  return {
    projectId: graph.projectId,
    reads: bind(stored, graph),
    atSyntaxLevel: () => false,
    close: () => store.close(graph),
  };
}
function isNumbered(path: string): boolean {
  const db = openDatabase(path, { readOnly: true });
  try {
    return (
      !!db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='graph_meta'")
        .get() &&
      db.prepare("SELECT value FROM graph_meta WHERE key='schema'").get()
        ?.value === NUMBERED_SCHEMA
    );
  } finally {
    db.close();
  }
}
