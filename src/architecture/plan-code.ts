// SPDX-License-Identifier: MIT
/** Planning records' code links, read from the store a record at a time (or
 * as one stream in key order) and resolved against one graph snapshot, so
 * plan-version reads never hold every code link.
 *
 * A code link's key is a JSON array that starts with its record, so one
 * record's links are a key range; the index on `code_links(key)` is created
 * with the plan-version tables. Without it the range is still correct. */
import type { DatabaseSync as Database } from "node:sqlite";
import { graphView, syncGraph } from "./code-links-graph.js";
import { openGraph } from "./stored-graph.js";
import type { GraphView } from "./code-links-graph.js";
import { resolveOne } from "./code-links-resolve.js";
import type {
  CodeLinkOptions,
  GraphSummary,
  ResolvedCodeLink,
  StoredCodeLink,
} from "./code-links-types.js";
import { ownedMembers } from "./plan-ownership.js";
import { jsonReadable, readFresh } from "./plan-rows.js";
import {
  fingerprintHash,
  type ItemLink,
  type LinkPlace,
} from "./plan-versions.js";
import { madeByCall } from "../graph/symbol-code.js";
import * as graphStore from "../graph/store.js";
import type { SqliteGraphStore } from "../graph/store.js";
import type { GraphSymbol } from "../graph/types.js";

export interface PlanCode {
  /** One item's active code links, resolved now (`R1`, not `plan:R1`). */
  linksOf: (item: string) => ItemLink[];
  /** Each of `items`' links as linksOf gives them, read in one query (one
   * chunk of a version's entries). */
  linksNear: (items: readonly string[]) => Map<string, ItemLink[]>;
  /** The same, without a fingerprint of the code (`records`). */
  placesNear: (items: readonly string[]) => Map<string, LinkPlace[]>;
  /** Every active code link, grouped by record in key order: how it stands,
   * without a fingerprint of its code, which reads all of that. */
  records: () => Generator<{ record: string; links: LinkPlace[] }>;
  /** The graph snapshot the links were resolved against; null without one. */
  graph: SqliteGraphStore | null;
  view: GraphView | null;
  summary: GraphSummary | null;
  /** What the links were resolved against, for answers kept between calls:
   * equal keys mean equal links. Null when nothing may be kept (a graph
   * with no published completion). */
  graphKey: string | null;
  /** Whether code links were read: false when the store had none to read
   * (`readsCode`) as this was made. */
  readsCode: boolean;
}

const hasTable = (db: Database) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='code_links'").get();

export function ensureCodeLinkIndex(db: Database) {
  if (hasTable(db))
    db.exec(
      "CREATE INDEX IF NOT EXISTS code_links_key ON code_links (key);" +
        "CREATE INDEX IF NOT EXISTS code_links_path ON code_links (json_extract(body, '$.symbol.path'));",
    );
}

const toLink = (row: Record<string, unknown>): StoredCodeLink => ({
  ...(JSON.parse(String(row.body)) as Omit<StoredCodeLink, "id" | "removed">),
  id: String(row.id),
  removed: false,
});

/** A hash of a symbol's code and of the members it holds, which a version's
 * baseline keeps. Its own text covers what macro calls in it declare. */
export function heldCode(
  graph: SqliteGraphStore,
  view: GraphView,
  symbol: GraphSymbol,
): string {
  const own = view.fingerprint(symbol);
  const members = ownedMembers(graph, symbol)
    .filter((m) => !madeByCall(m))
    .map((m): [string, string] => [
      `${m.file}|${m.kind}|${m.identity}|${m.ordinal}`,
      fingerprintHash(view.fingerprint(m)),
    ])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return fingerprintHash(members.length ? [own, members] : own);
}

const linkPlace = (r: ResolvedCodeLink): LinkPlace => ({
  id: r.link.id,
  state: r.state,
  identity: r.current?.identity ?? r.link.symbol.identity,
  path: r.current?.path ?? r.link.symbol.path,
  graphId: r.current?.graphId ?? null,
});
/** The current code of a resolved link, so built-ness sees a change since a
 * baseline. */
function itemLink(
  r: ResolvedCodeLink,
  graph: SqliteGraphStore | null,
  view: GraphView | null,
): ItemLink {
  let fingerprint = fingerprintHash(r.link.fingerprint);
  const symbol =
    graph && view && r.current
      ? graphStore.getSymbol(graph, r.current.graphId)
      : undefined;
  if (symbol && view && graph) fingerprint = heldCode(graph, view, symbol);
  return { ...linkPlace(r), fingerprint };
}

/**
 * Resolved code links kept between calls in a long-lived process (the MCP
 * server, Studio), for one published graph: the key is the completion the
 * graph published (any graph write removes it; an index publishes a new
 * one) with the failed files the call was given, so a link is reused only
 * for the graph it was resolved on, and nothing is kept while the graph
 * has no published completion. Bounded; the oldest entries go first.
 */
const resolvedLinks: {
  graph: string | null;
  links: Map<string, ItemLink>;
  /** Those only looked up. */
  places: Map<string, LinkPlace>;
} = {
  graph: null,
  links: new Map(),
  places: new Map(),
};
const resolvedLimit = 50_000;
function remember<T>(kept: Map<string, T>, key: string, link: T) {
  if (kept.size >= resolvedLimit) kept.delete(kept.keys().next().value!);
  kept.set(key, link);
}

/** Runs `use` with code links readable a record at a time. The graph is
 * synced once (unless `noSync`) and read in one snapshot for the whole call;
 * a project with no code links never touches the graph. */
/** Whether anything in the project is linked to code. */
export const hasCodeLinks = (db: Database): boolean =>
  hasTable(db) &&
  !!db.prepare("SELECT 1 FROM code_links WHERE removed = 0 LIMIT 1").get();
/** Whether it is known what is built. That rests on the code of links alone:
 * while it was never read, it is not known, and without a link anywhere it is
 * known that nothing is. The one answer for whoever says what is built, or that
 * it is not known. */
export const isBuiltKnown = (db: Database, isCodeRead: boolean): boolean =>
  isCodeRead || !hasCodeLinks(db);

/** Whether a plan reads the code graph: it has a code link, or a planned
 * location, which proposes links read from the graph (code-links-planned.ts). */
export function readsCode(db: Database): boolean {
  return (
    hasCodeLinks(db) ||
    (!!db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='plan_records'")
      .get() &&
      readFresh(
        db,
        (fresh) =>
          !!db
            .prepare(
              fresh
                ? // The rows keep it for each record (plan-rows.ts
                  // `located`), decided in the read that uses it.
                  "SELECT 1 FROM plan_records WHERE located = 1 LIMIT 1"
                : // A body with a location holds its key as text: only
                  // those are parsed (a quote inside a value is escaped, so
                  // a value cannot hold `"location"` but as the whole value,
                  // which the parse then tells apart).
                  `SELECT 1 FROM plan_records WHERE instr(body, '"location"') > 0 AND json_extract(body, '$.location') IS NOT NULL LIMIT 1`,
            )
            .get(),
      ))
  );
}

/** Every active code link in key order, read a page at a time: a query that is
 * still open keeps the plan from being saved. */
function* eachLink(db: Database) {
  const page = db.prepare(
    "SELECT rowid AS place, id, key, body FROM code_links WHERE removed = 0 AND (key, rowid) > (?, ?) ORDER BY key, rowid LIMIT 256",
  );
  for (let key = "", place = 0; ; ) {
    const rows = page.all(key, place);
    yield* rows;
    const last = rows.at(-1);
    if (!last || rows.length < 256) return;
    key = String(last.key);
    place = Number(last.place);
  }
}

export async function withPlanCode<T>(
  root: string,
  db: Database,
  present: (record: string) => boolean,
  options: CodeLinkOptions,
  use: (code: PlanCode) => T,
  /** Runs right before `use` (after the graph sync): a writer takes its lock here. */
  beforeUse: () => Promise<void> = () => Promise.resolve(),
): Promise<T> {
  if (!readsCode(db)) {
    await beforeUse();
    return use({
      linksOf: () => [],
      linksNear: (items) => new Map(items.map((item) => [item, []])),
      placesNear: (items) => new Map(items.map((item) => [item, []])),
      records: function* () {},
      graph: null,
      view: null,
      summary: null,
      graphKey: "no code links",
      readsCode: false,
    });
  }
  const { summary } = await syncGraph(root, options);
  const graph = openGraph(root);
  const range = db.prepare(
    "SELECT id, key, body FROM code_links WHERE removed = 0 AND key >= ? AND key < ? ORDER BY rowid",
  );
  // The same ranges for several records (a JSON array of key prefixes).
  const ranges = db.prepare(
    "SELECT r.key AS n, c.id, c.key, c.body FROM json_each(?) r JOIN code_links c ON c.key >= r.value AND c.key < r.value || char(65535) WHERE c.removed = 0 ORDER BY r.key, c.rowid",
  );
  const keyPrefix = (item: string) =>
    JSON.stringify(["plan:" + item]).slice(0, -1) + ",";
  const resolve = (
    view: GraphView | null,
    link: StoredCodeLink,
    recordPresent: boolean,
  ) =>
    view
      ? resolveOne(link, view, summary.failedFiles, recordPresent)
      : ({
          link,
          // Not indexed yet: the link cannot be checked; the code may be there.
          state: "unverifiable",
          recordPresent,
          current: null,
          differs: [],
          suggestions: [],
          unverifiableFile: null,
          mayBeHiddenBy: [],
          message: "The code has not been indexed yet.",
        } satisfies ResolvedCodeLink);
  // The graph this call reads, as published; null means nothing is reused.
  let graphKey: string | null = null;
  // What is kept is shared between calls, so never changed after it is made.
  const readLink = (row: Record<string, unknown>) => {
    const link = toLink(row);
    const there = present(link.record);
    const key =
      graphKey === null
        ? null
        : `${String(row.id)}\u0000${String(row.body)}\u0000${there}`;
    return { link, there, key };
  };
  const linkOf = (view: GraphView | null, row: Record<string, unknown>) => {
    const { link, there, key } = readLink(row);
    const known = key === null ? undefined : resolvedLinks.links.get(key);
    if (known) return known;
    const resolved = Object.freeze(
      itemLink(resolve(view, link, there), graph, view),
    );
    if (key !== null) remember(resolvedLinks.links, key, resolved);
    return resolved;
  };
  const placeOf = (view: GraphView | null, row: Record<string, unknown>) => {
    const { link, there, key } = readLink(row);
    const known =
      key === null
        ? undefined
        : (resolvedLinks.links.get(key) ?? resolvedLinks.places.get(key));
    if (known) return { record: link.record, place: known };
    const place = Object.freeze(linkPlace(resolve(view, link, there)));
    if (key !== null) remember(resolvedLinks.places, key, place);
    return { record: link.record, place };
  };
  const rowsOf = (item: string) => {
    const prefix = keyPrefix(item);
    return range.all(prefix, prefix + "\uffff");
  };
  const linksOf = (view: GraphView | null, item: string) =>
    rowsOf(item).map((row) => linkOf(view, row));
  const near = <T>(
    items: readonly string[],
    of: (row: Record<string, unknown>) => T,
  ) => {
    const found = new Map(items.map((item) => [item, [] as T[]]));
    // An ID `json_each` would not read as stored (`jsonReadable`) is read
    // by itself, bound as a parameter.
    const together = items.filter(jsonReadable);
    for (const row of ranges.iterate(JSON.stringify(together.map(keyPrefix))))
      found.get(together[Number(row.n)]!)!.push(of(row));
    for (const item of items)
      if (!jsonReadable(item)) found.set(item, rowsOf(item).map(of));
    return found;
  };
  const code = (view: GraphView | null): PlanCode => ({
    linksOf: (item) => linksOf(view, item),
    linksNear: (items) => near(items, (row) => linkOf(view, row)),
    placesNear: (items) => near(items, (row) => placeOf(view, row).place),
    records: function* () {
      let record = "";
      let links: LinkPlace[] = [];
      for (const row of eachLink(db)) {
        const { record: linkRecord, place } = placeOf(view, row);
        if (linkRecord !== record && links.length) {
          yield { record, links };
          links = [];
        }
        record = linkRecord;
        links.push(place);
      }
      if (links.length) yield { record, links };
    },
    graph,
    view,
    summary,
    graphKey: graph ? graphKey : `${root}\u0000no graph`,
    readsCode: true,
  });
  await beforeUse();
  if (!graph) return use(code(null));
  try {
    return graphStore.readCommandSnapshot(graph, () => {
      // Read in the same snapshot as the links it keys.
      const published = graphStore.publishedCompletion(graph);
      graphKey =
        published === null
          ? null
          : `${root}\u0000${published}\u0000${JSON.stringify(summary.failedFiles)}`;
      if (graphKey !== resolvedLinks.graph) {
        resolvedLinks.graph = graphKey;
        resolvedLinks.links.clear();
        resolvedLinks.places.clear();
      }
      return use(code(graphView(graph, summary.failedFiles)));
    });
  } finally {
    graphStore.close(graph);
  }
}

/** The records (`plan:R1`) with an active code link recorded in a file, or
 * under a folder, one at a time in record order. The path is the one the
 * link recorded (a moved link keeps it until refreshed). */
export function* recordsWithCodeAt(
  db: Database,
  path: string,
): Generator<string> {
  if (!hasTable(db)) return;
  const prefix = path.replace(/\/+$/, "") + "/";
  for (const row of db
    .prepare(
      "SELECT DISTINCT json_extract(body, '$.record') AS record FROM code_links WHERE removed = 0 AND (json_extract(body, '$.symbol.path') = ? OR (json_extract(body, '$.symbol.path') >= ? AND json_extract(body, '$.symbol.path') < ?)) ORDER BY record",
    )
    .iterate(path, prefix, prefix + "\uffff"))
    yield String(row.record);
}
