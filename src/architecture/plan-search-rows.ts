// SPDX-License-Identifier: MIT
/** The record browser's filters over one plan document's rows, in SQL: its
 * owner and status tallies, how many records match, and one page of them,
 * without reading every record (service-architecture-records.ts). A
 * record's text is matched by its search columns (plan-rows.ts
 * `searchColumns`), its shown status by the request's code statuses.
 *
 * The answer is the one reading every record gives (`recordMatches`). Where
 * SQL could answer otherwise it does not answer, and the records are read:
 * a document holding a record whose text SQLite stores otherwise than
 * JavaScript holds it (a lone surrogate, or a `\u` escape its owner or
 * status may hold), a query holding a lone surrogate, a status SQLite would
 * lower-case otherwise (outside ASCII), and a query that could run across a
 * shown status into the text either side of it (`crossesStatus`). */
import type { DatabaseSync as Database, StatementSync } from "node:sqlite";
import type { SearchListing } from "./plan-entity.js";
import { exactBody } from "./plan-rows.js";

/** What the browser asks of the records. */
export interface RecordsAsk {
  owner?: string | undefined;
  /** One kind; without it every kind but documents. */
  kind?: string | undefined;
  /** A shown status. */
  state?: string | undefined;
  /** Only records with a conflicting identity. */
  conflicts?: boolean | undefined;
  /** Lower-cased; empty for none. */
  query: string;
  /** Code items' shown status, by plan item ID. */
  codeStatuses: Readonly<Record<string, string>>;
}

/** A record as the browser filters it. */
export interface Filtered {
  id: string;
  kind: string;
  owner: string;
  status: string;
  conflictOf?: string | undefined;
  name?: string | undefined;
  key?: string | undefined;
  summary?: string | undefined;
  searchText?: string | undefined;
}

/** A record's status as shown: a code item's from its code links. */
export const shownStatus = (
  e: Pick<Filtered, "id" | "status">,
  codeStatuses: Readonly<Record<string, string>>,
): string =>
  (e.id.startsWith("plan:") ? codeStatuses[e.id.slice(5)] : undefined) ??
  e.status;

/** Whether a record (shown as `status`) is one the browser lists. */
export function recordMatches(
  e: Filtered,
  status: string,
  ask: RecordsAsk,
): boolean {
  return (
    (!ask.owner || e.owner === ask.owner) &&
    (ask.kind ? e.kind === ask.kind : e.kind !== "document") &&
    (!ask.state || status === ask.state) &&
    (!ask.conflicts || !!e.conflictOf) &&
    // Every text holds the empty query: none is made for it.
    (!ask.query ||
      `${e.name} ${e.key} ${e.summary} ${status} ${e.searchText ?? ""}`
        .toLowerCase()
        .includes(ask.query))
  );
}

/** One document's records as the browser counts and pages them. */
export interface RowsBlock {
  document: string;
  /** Owners with their record counts and shown statuses, each in the order
   * the document first gives it, and how many records match. */
  tally(): {
    owners: [string, number][];
    statuses: string[];
    matched: number;
  };
  /** Matching records `offset` to `offset + limit` of the document. */
  page(offset: number, limit: number): SearchListing[];
}

/**
 * Whether `query` could match text running across a shown status `status`
 * into the text either side of it. A record's text is the text before (its
 * last character a space), the status, then the text after (its first a
 * space), and only the status is the request's: a match inside one side
 * or inside the status alone is found in SQL; one overlapping the status
 * and either side, or both sides around an empty one, only by reading the
 * record. Each placement of the query over the status and its two spaces
 * is tried against the characters known there.
 */
export function crossesStatus(query: string, status: string): boolean {
  const n = query.length,
    s = status.length;
  // Position -1 and s are the spaces either side; 0..s-1 the status.
  for (let start = -n; start <= s; start++) {
    const end = start + n - 1;
    if (end <= -1 || start >= s || (start >= 0 && end <= s - 1)) continue;
    let fits = true;
    for (let i = 0; i < n && fits; i++) {
      const at = start + i;
      if (at === -1 || at === s) fits = query[i] === " ";
      else if (at >= 0 && at < s) fits = query[i] === status[at];
    }
    if (fits) return true;
  }
  return false;
}

const ascii = (text: string) => /^[\x20-\x7e]*$/.test(text);

/**
 * The SQL answer for `ask` over the rows of `db`, or undefined when it
 * could differ from reading the records (see above). It fills this
 * connection's temporary tables for the request, so it is called before
 * the rows are read (a read checks that nothing was written while it ran);
 * the answer is for the document paths it is asked for, or undefined for a
 * document whose records must be read.
 */
export function searchRows(
  db: Database,
  duplicates: ReadonlySet<string>,
  toSearchListing: (row: Record<string, unknown>) => SearchListing,
  ask: RecordsAsk,
): ((path: string) => RowsBlock | undefined) | undefined {
  if (/\p{Cs}/u.test(ask.query)) return undefined;
  const codes = Object.entries(ask.codeStatuses);
  if (codes.some(([, status]) => !ascii(status))) return undefined;
  const own = "IFNULL(CAST(json_extract(r.body, '$.status') AS TEXT), 'null')";
  // Only ASCII statuses are lower-cased in SQL.
  if (
    db
      .prepare(
        `SELECT 1 FROM plan_records AS r WHERE ${own} GLOB '*[^ -~]*' LIMIT 1`,
      )
      .get()
  )
    return undefined;
  if (ask.query.includes(" ")) {
    const shown = new Set(codes.map(([, status]) => status));
    for (const r of db
      .prepare(`SELECT DISTINCT ${own} AS status FROM plan_records AS r`)
      .all())
      shown.add(String(r.status));
    for (const status of shown)
      if (crossesStatus(ask.query, status.toLowerCase())) return undefined;
  }
  // The request's code statuses and the repeated IDs, for every statement
  // below; this connection's own, replaced for each request.
  db.exec(
    "CREATE TEMP TABLE IF NOT EXISTS search_codes (id TEXT PRIMARY KEY, status TEXT NOT NULL) WITHOUT ROWID;" +
      "CREATE TEMP TABLE IF NOT EXISTS search_repeated (id TEXT PRIMARY KEY) WITHOUT ROWID;" +
      "DELETE FROM temp.search_codes; DELETE FROM temp.search_repeated;",
  );
  const code = db.prepare("INSERT INTO temp.search_codes VALUES (?, ?)");
  for (const [id, status] of codes) code.run(id, status);
  const repeated = db.prepare("INSERT INTO temp.search_repeated VALUES (?)");
  for (const id of duplicates) repeated.run(id);
  // Documents whose records are read: SQL could read them otherwise.
  const unread = new Set(
    db
      .prepare(
        "SELECT DISTINCT document FROM plan_records WHERE search_pre IS NULL OR instr(body, '\\u') > 0",
      )
      .all()
      .map((r) => String(r.document)),
  );
  // A repeated ID's record is listed under another ID, which no code status
  // names (`shownStatus`): its own status is shown.
  const shown = `CASE WHEN d.id IS NOT NULL THEN ${own} ELSE COALESCE(c.status, ${own}) END`;
  const from =
    "FROM plan_records AS r LEFT JOIN temp.search_repeated AS d ON d.id = r.id LEFT JOIN temp.search_codes AS c ON c.id = r.id WHERE r.document = ? AND r.kind <> 'owner'";
  const owner = "IFNULL(CAST(json_extract(r.body, '$.owner') AS TEXT), 'null')";
  // Each condition with its arguments, in the order they are bound.
  const conditions: [string, ...string[]][] = [];
  if (ask.owner) conditions.push([`${owner} = ?`, ask.owner]);
  conditions.push(
    ask.kind ? ["r.kind = ?", ask.kind] : ["r.kind <> 'document'"],
  );
  if (ask.state) conditions.push([`${shown} = ?`, ask.state]);
  if (ask.conflicts) conditions.push(["d.id IS NOT NULL"]);
  if (ask.query)
    conditions.push([
      `(instr(r.search_pre, ?) > 0 OR instr(lower(${shown}), ?) > 0 OR instr(r.search_post, ?) > 0)`,
      ask.query,
      ask.query,
      ask.query,
    ]);
  const where = conditions.map(([sql]) => sql),
    args = conditions.flatMap(([, ...bound]) => bound);
  const matching = `${from} AND ${where.join(" AND ")}`;
  const statements: Record<string, StatementSync> = {
    owners: db.prepare(
      `SELECT ${owner} AS owner, COUNT(*) AS n, MIN(r.position) AS first ${from} GROUP BY 1 ORDER BY first`,
    ),
    statuses: db.prepare(
      `SELECT ${shown} AS status, MIN(r.position) AS first ${from} GROUP BY 1 ORDER BY first`,
    ),
    matched: db.prepare(`SELECT COUNT(*) AS n ${matching}`),
    page: db.prepare(
      `SELECT r.document, r.position, ${exactBody("r")} AS body ${matching} ORDER BY r.position LIMIT ? OFFSET ?`,
    ),
  };
  return (path) =>
    unread.has(path)
      ? undefined
      : {
          document: path,
          tally: () => ({
            owners: statements
              .owners!.all(path)
              .map((r) => [String(r.owner), Number(r.n)]),
            statuses: statements
              .statuses!.all(path)
              .map((r) => String(r.status)),
            matched: Number(statements.matched!.get(path, ...args)?.n ?? 0),
          }),
          page: (offset, limit) =>
            statements
              .page!.all(path, ...args, limit, offset)
              .map(toSearchListing),
        };
}

/** `RowsBlock` from a document's records read whole (a revision's own,
 * once its rows no longer reflect it). */
export function readBlock(
  document: string,
  records: () => Iterable<SearchListing>,
  ask: RecordsAsk,
): RowsBlock {
  const each = function* () {
    for (const e of records()) {
      if (e.kind === "owner") continue;
      const status = shownStatus(e, ask.codeStatuses);
      yield { e, status, matches: recordMatches(e, status, ask) };
    }
  };
  return {
    document,
    tally: () => {
      const owners = new Map<string, number>(),
        statuses = new Set<string>();
      let matched = 0;
      for (const { e, status, matches } of each()) {
        owners.set(e.owner, (owners.get(e.owner) ?? 0) + 1);
        statuses.add(status);
        if (matches) matched++;
      }
      return { owners: [...owners], statuses: [...statuses], matched };
    },
    page: (offset, limit) => {
      const page: SearchListing[] = [];
      let at = 0;
      for (const { e, matches } of each()) {
        if (!matches) continue;
        if (at >= offset && page.length < limit) page.push(e);
        if (++at >= offset + limit) break;
      }
      return page;
    },
  };
}
