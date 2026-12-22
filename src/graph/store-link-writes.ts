// SPDX-License-Identifier: MIT
import type { StatementSync } from "node:sqlite";
import type { fileFacts } from "./identity.js";
import { count } from "./work.js";
import type { GraphFile, GraphLink } from "./types.js";
import { samePlain } from "./command-fingerprint.js";
import { linkBody } from "./store-link-body.js";

/** A write operation's statements, each prepared once (see `writer`). */
export type Sql = (sql: string) => StatementSync;

/** Compare one persisted row at a time: never allocate a module-sized JSON string. */
export function sameLinks(
  a: readonly GraphLink[],
  b: readonly GraphLink[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (link, i) =>
        // By value first: that costs a third of making the texts.
        samePlain(link, b[i]) || JSON.stringify(link) === JSON.stringify(b[i]),
    )
  );
}
/** One link's rows: the link, its candidates and its library targets. */
export function insertLinkRows(link: GraphLink, sql: Sql): void {
  count("store.linkRowsInserted");
  sql("INSERT INTO graph_links VALUES (?,?,?,?,?,?,?,?,?)").run(
    link.id,
    link.file,
    link.sourceId,
    link.targetId,
    link.kind,
    linkBody(link),
    link.module,
    link.origin,
    link.resolution,
  );
  for (const candidate of link.candidates)
    sql("INSERT INTO graph_candidates VALUES (?,?,?)").run(
      link.id,
      candidate.id,
      link.kind,
    );
  insertLibraries(link, sql);
}
export function insertLibraries(link: GraphLink, sql: Sql): void {
  for (const library of link.libraries ?? [])
    sql("INSERT INTO graph_library_targets VALUES (?,?,?,?,?,?,?,?,?,?)").run(
      link.id,
      library.id,
      link.resolution === "library" ? "target" : "candidate",
      link.kind,
      library.ecosystem,
      library.unit,
      library.symbol ?? null,
      library.version ?? null,
      library.versionSource ?? null,
      library.evidence,
    );
}
/**
 * A first index publishes unresolved parse links before analysis. If those
 * rows still match the incoming ids in order, rewrite what changed of their
 * contents in place. An id names a position, so even the source and kind can
 * change; when they did not, only the body is written, since setting them
 * rewrites the row's source and target index entries too.
 * Any other layout or prior resolution takes the usual cascade-delete path.
 */
function replaceParsedLinks(
  path: string,
  links: readonly GraphLink[],
  sql: Sql,
  insertLink: (link: GraphLink) => void,
): void {
  let prefix = 0;
  const moved: GraphLink[] = [];
  const rewritten: { id: string; body: string }[] = [];
  for (const row of sql(
    "SELECT id,module,origin,resolution,source,kind,body FROM graph_links WHERE file=? ORDER BY rowid",
  ).iterate(path)) {
    const link = links[prefix];
    if (
      row.origin !== "parse" ||
      row.resolution !== "unresolved" ||
      !link ||
      row.id !== link.id ||
      row.module !== link.module
    ) {
      prefix = -1;
      break;
    }
    prefix++;
    if (row.source !== link.sourceId || row.kind !== link.kind)
      moved.push(link);
    else {
      const body = linkBody(link);
      if (row.body !== body) rewritten.push({ id: link.id, body });
    }
  }
  if (prefix < 0) {
    count(
      "store.linkRowsDeleted",
      Number(sql("DELETE FROM graph_links WHERE file=?").run(path).changes),
    );
    prefix = 0;
  }
  if (prefix) {
    const update = sql(
      "UPDATE graph_links SET source=?,kind=?,body=? WHERE id=?",
    );
    for (const link of moved)
      update.run(link.sourceId, link.kind, linkBody(link), link.id);
    const updateBody = sql("UPDATE graph_links SET body=? WHERE id=?");
    for (const { id, body } of rewritten) updateBody.run(body, id);
    count("store.linkRowsUpdated", moved.length + rewritten.length);
  }
  for (let i = prefix; i < links.length; i++) insertLink(links[i]!);
}
/**
 * One file's rows (the record, its parse-failure marker, symbols and links),
 * written inside the store's transaction; `insertLink` writes one link's rows,
 * and `beforeRemoval` runs before the links of a symbol are looked up to
 * remove it or its uses.
 */
export function writeFileRows(
  file: GraphFile,
  facts: ReturnType<typeof fileFacts>,
  parseFailure: boolean,
  sql: Sql,
  insertLink: (link: GraphLink) => void,
  beforeRemoval: () => void,
): void {
  // A new file has no symbols or links, and nothing refers to its symbols.
  const known = !!sql("SELECT 1 FROM graph_files WHERE path=?").get(file.path);
  sql(
    "INSERT INTO graph_files VALUES (?,?,?) ON CONFLICT(path) DO UPDATE SET body=excluded.body,status=excluded.status",
  ).run(file.path, JSON.stringify(file), file.result.status);
  sql("DELETE FROM graph_parse_failures WHERE path=?").run(file.path);
  if (
    parseFailure &&
    file.result.status === "failed" &&
    file.result.failureKind !== "transient"
  )
    sql(
      "INSERT INTO graph_parse_failures (path,hash,module,version) VALUES (?,?,?,?)",
    ).run(file.path, file.hash, file.module, file.version);
  // A symbol stored as it is now (a first index publishes a file's parsed
  // symbols before its analysis writes them again) is not written again.
  const stored = new Map(
    (known
      ? sql("SELECT id,name,kind,body FROM graph_symbols WHERE file=?").all(
          file.path,
        )
      : []
    ).map((row) => [row.id as string, row]),
  );
  const insert = sql(
    "INSERT INTO graph_symbols VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,kind=excluded.kind,body=excluded.body",
  );
  // Only the body of a symbol whose name and kind are unchanged: setting
  // them as well rewrites every name and kind index entry of the row.
  const updateBody = sql("UPDATE graph_symbols SET body=? WHERE id=?");
  for (const symbol of facts.symbols) {
    const body = JSON.stringify(symbol);
    const row = stored.get(symbol.id);
    if (row?.name === symbol.name && row.kind === symbol.kind) {
      if (row.body !== body) updateBody.run(body, symbol.id);
      continue;
    }
    insert.run(symbol.id, file.path, symbol.name, symbol.kind, body);
  }
  if (!known) {
    for (const link of facts.links) insertLink(link);
    return;
  }
  // New sources now exist. Move links off old sources before their deletion.
  replaceParsedLinks(file.path, facts.links, sql, insertLink);
  const retained = new Set(facts.symbols.map((symbol) => symbol.id));
  const removed = [...stored.keys()].filter((id) => !retained.has(id));
  const failed = file.result.status === "failed";
  if (removed.length || (failed && facts.symbols.length)) beforeRemoval();
  for (const id of removed) sql("DELETE FROM graph_symbols WHERE id=?").run(id);
  if (failed)
    for (const symbol of facts.symbols) {
      sql("UPDATE graph_links SET target=NULL WHERE target=?").run(symbol.id);
      sql("DELETE FROM graph_candidates WHERE symbol=?").run(symbol.id);
    }
}
/** Rewrites the targets, candidates and library targets of the links of
 * `desired` that differ from `current`, each link in one `write` step.
 * `withClass` writes a link's class with its target, in one row write: for
 * a store without the trigger that derives it (`deferredTriggers`). */
export function writeTargets(
  current: readonly GraphLink[],
  desired: readonly GraphLink[],
  sql: Sql,
  write: (step: () => void) => void,
  withClass: boolean,
): void {
  const byId = new Map(current.map((link) => [link.id, link]));
  for (const link of desired)
    write(() => {
      const before = byId.get(link.id);
      if (before && before.data !== link.data)
        sql("UPDATE graph_links SET body=? WHERE id=?").run(
          linkBody(link),
          link.id,
        );
      // An unresolved link has no target rows. The library insert triggers
      // the class update, so there are no old relationships to clear.
      if (
        before?.resolution === "unresolved" &&
        link.resolution === "library"
      ) {
        insertLibraries(link, sql);
        return;
      }
      if (
        before?.targetId === link.targetId &&
        JSON.stringify(before.candidates.map((item) => item.id)) ===
          JSON.stringify(link.candidates.map((item) => item.id)) &&
        before.resolution === link.resolution &&
        JSON.stringify(before.libraries ?? []) ===
          JSON.stringify(link.libraries ?? [])
      )
        return;
      count("store.linkTargetsRewritten");
      if (withClass)
        sql("UPDATE graph_links SET target=?,resolution=? WHERE id=?").run(
          link.targetId,
          link.resolution,
          link.id,
        );
      else
        sql("UPDATE graph_links SET target=? WHERE id=?").run(
          link.targetId,
          link.id,
        );
      if (!before || before.candidates.length)
        sql("DELETE FROM graph_candidates WHERE link=?").run(link.id);
      for (const candidate of link.candidates)
        sql("INSERT INTO graph_candidates VALUES (?,?,?)").run(
          link.id,
          candidate.id,
          link.kind,
        );
      if (before?.libraries || link.libraries) {
        sql("DELETE FROM graph_library_targets WHERE link=?").run(link.id);
        insertLibraries(link, sql);
      }
    });
}
/** Writes only the rows of `desired` that differ from `current`, each
 * change in one `write` step; `insertLink` writes one link's rows. */
export function writeAnalysisRows(
  current: readonly GraphLink[],
  desired: readonly GraphLink[],
  sql: Sql,
  write: (step: () => void) => void,
  insertLink: (link: GraphLink) => void,
  withClass: boolean,
): void {
  const wanted = new Map(desired.map((link) => [link.id, link]));
  const previous = new Map(current.map((link) => [link.id, link]));
  for (const link of current)
    if (
      link.origin === "analysis" &&
      (!wanted.has(link.id) ||
        JSON.stringify(link) !== JSON.stringify(wanted.get(link.id)))
    )
      write(() => {
        count("store.linkRowsDeleted");
        sql("DELETE FROM graph_links WHERE id=?").run(link.id);
      });
  for (const link of desired)
    if (
      link.origin === "analysis" &&
      JSON.stringify(previous.get(link.id)) !== JSON.stringify(link)
    )
      write(() => insertLink(link));
  writeTargets(
    current,
    desired.filter((link) => link.origin === "parse"),
    sql,
    write,
    withClass,
  );
}
