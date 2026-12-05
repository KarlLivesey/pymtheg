// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import { compare } from "./identity.js";
import type {
  GraphLibrary,
  GraphLink,
  GraphSymbol,
  Neighbourhood,
} from "./types.js";

// Unary + keeps SQLite from scanning the module index for a path lookup.
export const linksAt =
  "l.file IN (SELECT value FROM json_each(?)) AND +l.module=?";

/**
 * Links as links() reports them: each stored link with its target, candidates
 * and (where the store has them) library targets, and the class they give.
 * `statusIndex` is the store's `fileStatusIndex` clause; `withLibraries` whether
 * the store has library targets.
 */
export function selectLinkRows(
  db: DatabaseSync,
  statusIndex: string,
  withLibraries: boolean,
  where: string,
  values: string[],
  limit: number | undefined,
): GraphLink[] {
  return Array.from(
    db
      .prepare(
        `SELECT l.body,l.target,f.status AS sourceStatus,tf.status AS targetStatus,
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
      ${where ? `WHERE ${where}` : ""} ORDER BY l.id${limit === undefined ? "" : ` LIMIT ${limit}`}`,
      )
      .iterate(...values),
    (row) => {
      const link = JSON.parse(row.body as string) as GraphLink;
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
        resolution: targetId
          ? "resolved"
          : candidates.length ||
              stored.some((item) => item.role === "candidate")
            ? "ambiguous"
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
  db: DatabaseSync,
  statusIndex: string,
  where: string,
  values: string[],
): GraphLink[] {
  return Array.from(
    db
      .prepare(
        `SELECT l.body,f.status AS sourceStatus FROM graph_links l JOIN graph_files f${statusIndex} ON f.path=l.file
        WHERE ${where} AND l.origin='parse' ORDER BY l.id`,
      )
      .iterate(...values),
    (row) => {
      const { libraries: _previous, ...link } = JSON.parse(
        row.body as string,
      ) as GraphLink;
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
/** Exact counts of the same links as libraryUses, by class. */
export function libraryUseCounts(
  db: DatabaseSync,
  unit: string,
  symbol: string | undefined,
): { library: number; candidateSet: number } {
  const row = db
    .prepare(
      `SELECT COUNT(DISTINCT CASE WHEN role='target' THEN link END) AS library,
          COUNT(DISTINCT CASE WHEN role='candidate' THEN link END) AS candidateSet
        FROM graph_library_targets WHERE unit=?${symbol === undefined ? "" : " AND symbol=?"}`,
    )
    .get(...(symbol === undefined ? [unit] : [unit, symbol]))!;
  return {
    library: Number(row.library),
    candidateSet: Number(row.candidateSet),
  };
}
/** Exact counts of a symbol's incoming calls by class, the same rows as
 * callLinks(id, "incoming"): definite (a target) and candidate set (no
 * target, with candidates). Counting only; no link bodies are decoded. */
export function incomingCallCounts(
  db: DatabaseSync,
  id: string,
): { definite: number; candidateSet: number } {
  const row = db
    .prepare(
      `SELECT COUNT(CASE WHEN l.target IS NOT NULL THEN 1 END) AS definite,
          COUNT(CASE WHEN l.target IS NULL AND EXISTS(SELECT 1 FROM graph_candidates c WHERE c.link=l.id) THEN 1 END) AS candidateSet
        FROM graph_links l WHERE l.id IN (SELECT id FROM graph_links WHERE target=? AND kind='calls' UNION SELECT link FROM graph_candidates WHERE symbol=? AND kind='calls')`,
    )
    .get(id, id)!;
  return {
    definite: Number(row.definite),
    candidateSet: Number(row.candidateSet),
  };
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
    db.prepare(`SELECT id FROM graph_links WHERE source=?${filter}
      UNION SELECT id FROM graph_links WHERE target=?${filter}
      UNION SELECT link AS id FROM graph_candidates WHERE symbol=?${filter}`);
  const visited = new Set([id]);
  const links = new Map<string, GraphLink>();
  let frontier = [id];
  for (let level = 0; level < depth && frontier.length; level++) {
    const next: string[] = [];
    for (const current of frontier)
      for (const row of incident.all(
        ...(kind === undefined
          ? [current, current, current]
          : [current, kind, current, kind, current, kind]),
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
/** The ids of unresolved call rows with a relevant spelling or explicit
 * target hint, in id order. SQL is a broad prefilter; the caller must
 * classify the stored evidence. */
export function* unresolvedCallHintIds(
  db: DatabaseSync,
  target: GraphSymbol,
): Generator<string> {
  const rows = db.prepare(`SELECT id FROM graph_links
      WHERE module=? AND kind='calls' AND resolution='unresolved' AND
      (instr(json_extract(body,'$.targetName'),?)>0 OR instr(body,?)>0 OR EXISTS(
        SELECT 1 FROM json_each(graph_links.body,'$.data.targets') hint
        WHERE CASE WHEN hint.type='object' THEN json_extract(hint.value,'$.file') END=?
          AND CASE WHEN hint.type='object' THEN json_extract(hint.value,'$.key') END=?)) ORDER BY id`);
  for (const row of rows.iterate(
    target.module,
    target.name,
    target.id,
    target.file,
    target.key,
  ))
    yield row.id as string;
}
