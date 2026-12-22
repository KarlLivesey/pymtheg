// SPDX-License-Identifier: MIT
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { compare } from "./identity.js";
import { linkFromBody, type LinkColumns } from "./store-link-body.js";
import { linkEnd } from "./store-link-ends.js";
import type {
  GraphLibrary,
  GraphLink,
  GraphSymbol,
  Neighbourhood,
} from "./types.js";

/** Prepares a statement, or returns the connection's prepared one. */
type Prepare = (sql: string) => StatementSync;

// Unary + keeps SQLite from scanning the module index for a path lookup.
export const linksAt =
  "l.file IN (SELECT value FROM json_each(?)) AND +l.module=?";

/**
 * Links as links() reports them: each stored link with its target, the
 * members of its target set and (where the store has them) library targets,
 * and the class they give.
 * `statusIndex` is the store's `fileStatusIndex` clause; `withLibraries` whether
 * the store has library targets.
 */
export function selectLinkRows(
  prepare: Prepare,
  statusIndex: string,
  withLibraries: boolean,
  where: string,
  values: string[],
  limit: number | undefined,
  order = "l.id",
): GraphLink[] {
  return Array.from(
    prepare(
      `SELECT l.body,l.id,l.file,l.module,l.origin,l.source,l.target,f.status AS sourceStatus,tf.status AS targetStatus,
      (SELECT json_group_array(json_object('id',id,'status',status)) FROM
        (SELECT c.symbol AS id,cf.status AS status FROM graph_candidates c
         JOIN graph_symbols cs ON cs.id=c.symbol JOIN graph_files cf${statusIndex} ON cf.path=cs.file
         WHERE c.link=l.id ORDER BY c.symbol)) AS candidates${
           withLibraries
             ? `,
      (SELECT json_group_array(json_object('id',id,'role',role,'ecosystem',ecosystem,'unit',unit,
        'symbol',symbol,'version',version,'versionSource',version_source,'evidence',evidence)) FROM
        (SELECT * FROM graph_library_targets WHERE link=l.id ORDER BY id)) AS libraries`
             : ""
         }
      FROM graph_links l JOIN graph_files f${statusIndex} ON f.path=l.file
      LEFT JOIN graph_symbols ts ON ts.id=l.target LEFT JOIN graph_files tf${statusIndex} ON tf.path=ts.file
      ${where ? `WHERE ${where}` : ""} ORDER BY ${order}${limit === undefined ? "" : ` LIMIT ${limit}`}`,
    ).iterate(...values),
    (row) => {
      const link = linkFromBody(
        row.body as string,
        row as unknown as LinkColumns,
      );
      const candidates = JSON.parse(
        row.candidates as string,
      ) as GraphLink["candidates"];
      const targetId = row.target as string | null;
      const stored = row.libraries
        ? (JSON.parse(row.libraries as string) as (Record<
            keyof GraphLibrary,
            string | null
          > & { role: string })[])
        : [];
      const libraries = stored.map(
        ({ symbol, version, versionSource, ...item }) =>
          ({
            id: item.id,
            ecosystem: item.ecosystem,
            unit: item.unit,
            ...(symbol === null ? {} : { symbol }),
            ...(version === null ? {} : { version, versionSource }),
            evidence: item.evidence,
          }) as GraphLibrary,
      );
      const result: GraphLink = {
        ...link,
        targetId,
        targetStatus: (row.targetStatus ?? null) as GraphLink["targetStatus"],
        sourceStatus: row.sourceStatus as GraphLink["sourceStatus"],
        candidates,
        resolution:
          targetId ||
          candidates.length ||
          stored.some((item) => item.role === "candidate")
            ? "resolved"
            : stored.length
              ? "library"
              : "unresolved",
      };
      delete result.libraries;
      if (libraries.length) result.libraries = libraries;
      return result;
    },
  );
}

/**
 * One module's parsed links as a resolver receives them: unresolved, with
 * no target, candidates or library targets, so none of those rows is read.
 * Each is the record moduleLinks() returns, with those fields cleared.
 */
export function selectModuleInputLinks(
  prepare: Prepare,
  statusIndex: string,
  where: string,
  values: string[],
): GraphLink[] {
  return Array.from(
    prepare(
      `SELECT l.body,l.id,l.file,l.module,l.origin,l.source,f.status AS sourceStatus FROM graph_links l JOIN graph_files f${statusIndex} ON f.path=l.file
        WHERE ${where} AND l.origin='parse' ORDER BY l.id`,
    ).iterate(...values),
    (row) => {
      const { libraries: _previous, ...link } = linkFromBody(
        row.body as string,
        row as unknown as LinkColumns,
      );
      void _previous;
      return {
        ...link,
        targetId: null,
        targetStatus: null,
        sourceStatus: row.sourceStatus as GraphLink["sourceStatus"],
        candidates: [],
        resolution: "unresolved" as const,
      };
    },
  );
}
/** Exact count of the same links as libraryUses. */
export function libraryUseCount(
  db: DatabaseSync,
  unit: string,
  symbol: string | undefined,
): number {
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT link) AS links
        FROM graph_library_targets WHERE unit=?${symbol === undefined ? "" : " AND symbol=?"}`,
    )
    .get(...(symbol === undefined ? [unit] : [unit, symbol]))!;
  return Number(row.links);
}
/** Exact count of a symbol's incoming calls, the same rows as
 * callLinks(id, "incoming"): links whose target, or one of whose several
 * targets, it is. Counting only; no link bodies are decoded. */
export function incomingCallCount(db: DatabaseSync, id: string): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS links FROM (SELECT id FROM graph_links WHERE ${linkEnd("target", "?")} AND kind='calls'
        UNION SELECT link FROM graph_candidates WHERE symbol=? AND kind='calls')`,
    )
    .get(id, id, id)!;
  return Number(row.links);
}
/** Exact counts by kind of the links to symbol `id` (its target, or one
 * of its set of targets) of `kinds`, every kind when omitted. */
export function incomingLinkCounts(
  db: DatabaseSync,
  id: string,
  kinds?: readonly string[],
): Record<string, number> {
  const filter = kinds
    ? ` AND kind IN (${kinds.map(() => "?").join(",")})`
    : "";
  const values = [id, ...(kinds ?? [])];
  const counts: Record<string, number> = {};
  for (const row of db
    .prepare(
      `SELECT kind, COUNT(*) AS links FROM (SELECT id, kind FROM graph_links WHERE ${linkEnd("target", "?")}${filter}
        UNION SELECT link, kind FROM graph_candidates WHERE symbol=?${filter}) GROUP BY kind ORDER BY kind`,
    )
    .all(id, ...values, ...values))
    counts[row.kind as string] = Number(row.links);
  return counts;
}
/** The symbols and links within `depth` links of symbol `id`; `linkById`
 * reads one link as links() reports it. */
export function neighbourhood(
  db: DatabaseSync,
  linkById: (id: string) => GraphLink,
  id: string,
  depth: number,
  kind?: string,
): Neighbourhood {
  if (!Number.isInteger(depth) || depth < 0 || depth > 100)
    throw Error("Depth must be an integer from 0 to 100");
  const symbolById = db.prepare("SELECT body FROM graph_symbols WHERE id=?");
  if (!symbolById.get(id)) return { symbols: [], links: [] };
  const filter = kind === undefined ? "" : " AND kind=?";
  const incident =
    db.prepare(`SELECT id FROM graph_links WHERE ${linkEnd("source", "?")}${filter}
      UNION SELECT id FROM graph_links WHERE ${linkEnd("target", "?")}${filter}
      UNION SELECT link AS id FROM graph_candidates WHERE symbol=?${filter}`);
  const visited = new Set([id]);
  const links = new Map<string, GraphLink>();
  let frontier = [id];
  for (let level = 0; level < depth && frontier.length; level++) {
    const next: string[] = [];
    for (const current of frontier)
      for (const row of incident.all(
        ...(kind === undefined
          ? [current, current, current, current, current]
          : [current, current, kind, current, current, kind, current, kind]),
      )) {
        const linkId = row.id as string;
        if (links.has(linkId)) continue;
        const link = linkById(linkId);
        links.set(link.id, link);
        for (const endpoint of [
          link.sourceId,
          link.targetId,
          ...link.candidates.map((candidate) => candidate.id),
        ])
          if (endpoint !== null && !visited.has(endpoint)) {
            visited.add(endpoint);
            next.push(endpoint);
          }
      }
    frontier = next;
  }
  return {
    symbols: [...visited]
      .sort(compare)
      .map(
        (key) => JSON.parse(symbolById.get(key)!.body as string) as GraphSymbol,
      ),
    links: [...links.values()].sort((a, b) => compare(a.id, b.id)),
  };
}
/** The unresolved call rows with a relevant spelling or explicit target
 * hint for any of `targets`, in id order, each with the indexes of the
 * targets it is relevant to. One scan serves every target, each judged by
 * its own condition: its module, and its name in the target name, its id
 * in the body, or a {file, key} hint naming it. A hint is looked for only
 * in a body holding the key's JSON text (bodies are JSON.stringify output).
 * SQL is a broad prefilter; the caller must classify the stored evidence. */
export function* unresolvedCallHintIds(
  db: DatabaseSync,
  targets: readonly GraphSymbol[],
  kinds: readonly string[] | undefined = ["calls"],
): Generator<{ id: string; targets: number[] }> {
  if (!targets.length) return;
  const kindFilter = kinds
    ? `kind IN (${kinds.map(() => "?").join(",")}) AND `
    : "";
  const relevant = (
    i: number,
  ) => `(module=? AND (instr(name,?)>0 OR instr(body,?)>0 OR (instr(body,?)>0 AND EXISTS(
        SELECT 1 FROM json_each(body,'$.data.targets') hint
        WHERE CASE WHEN hint.type='object' THEN json_extract(hint.value,'$.file') END=?
          AND CASE WHEN hint.type='object' THEN json_extract(hint.value,'$.key') END=?)))) AS t${i}`;
  const rows = db.prepare(`SELECT * FROM (
      SELECT id, ${targets.map((_, i) => relevant(i)).join(", ")} FROM (
        SELECT id, module, body, json_extract(body,'$.targetName') AS name
        FROM graph_links WHERE ${kindFilter}resolution='unresolved'))
      WHERE ${targets.map((_, i) => `t${i}`).join(" OR ")} ORDER BY id`);
  for (const row of rows.iterate(
    ...targets.flatMap((t) => [
      t.module,
      t.name,
      t.id,
      JSON.stringify(t.key),
      t.file,
      t.key,
    ]),
    ...(kinds ?? []),
  ))
    yield {
      id: row.id as string,
      targets: targets.flatMap((_, i) => (row[`t${i}`] ? [i] : [])),
    };
}

/**
 * C-43 (Sol review of 3d7fe37e, item 8): the toolchain answers the stored
 * links hold, so counts describe what was applied, never what was offered
 * and then withdrawn: upgrades by selection label, and confirmations.
 */
export function toolchainCounts(links: readonly GraphLink[]): {
  upgradedSeen: number;
  upgradedNoneSeen: number;
  confirmed: number;
} {
  const out = { upgradedSeen: 0, upgradedNoneSeen: 0, confirmed: 0 };
  for (const link of links) {
    const record = (
      link.data as
        | {
            toolchain?: {
              origin?: string;
              from?: string;
              selection?: string;
            };
          }
        | null
        | undefined
    )?.toolchain;
    if (record?.origin !== "toolchain") continue;
    if (record.from === "definite") out.confirmed++;
    else if (record.selection === "seen") out.upgradedSeen++;
    else out.upgradedNoneSeen++;
  }
  return out;
}
