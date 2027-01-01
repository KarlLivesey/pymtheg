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
 * status may hold) or whose exact body differs from its body (the owner and
 * status kept beside a row are read from the exact one), a query holding a
 * lone surrogate, a status SQLite would
 * lower-case otherwise (outside ASCII), and a query that could run across a
 * shown status into the text either side of it (`crossesStatus`). */
import type { DatabaseSync as Database } from "node:sqlite";
import type { SearchListing } from "./plan-entity.js";
import type { Frozen } from "./schema.js";
import { exactBody, readFresh } from "./plan-rows.js";

/** What the browser asks of the records. */
export interface RecordsAsk {
  owner?: string | undefined;
  /** One kind; without it every kind but documents. */
  kind?: string | undefined;
  /** A shown status. */
  state?: string | undefined;
  /** Only these shown statuses. */
  states?: readonly string[] | undefined;
  /** Only records of a plan: what a design says of its own is left out. */
  ofPlan?: boolean | undefined;
  /** Only the records in this group of a version. */
  group?: { version: string; name: string; has: (id: string) => boolean };
  /** Sections of documents are left out unless they are the kind asked. */
  sections?: boolean | undefined;
  /** Only records with a conflicting identity. */
  conflicts?: boolean | undefined;
  /** Lower-cased; empty for none. */
  query: string;
  /** Already counted first, so omit it from the remaining matches. */
  first?: Frozen<SearchListing>;
  /** Code items' shown status, by plan item ID. */
  codeStatuses: Readonly<Record<string, string>>;
  /** What a record's own status is told as, by what it is: of an earlier plan,
   * of which nothing else is known. */
  told?: ((status: string, kind: string) => string) | undefined;
  /** Every record's shown state instead, by plan item ID, where a table of
   * the connection keeps them (`id`, `state`). */
  kept?: { table: string; of: (id: string) => string | undefined } | undefined;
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
): string => {
  // A record's own entry only: an ID such as `constructor` names no code
  // status by inheritance.
  const id = e.id.startsWith("plan:") ? e.id.slice(5) : undefined;
  return (
    (id !== undefined && Object.hasOwn(codeStatuses, id)
      ? codeStatuses[id]
      : undefined) ?? e.status
  );
};

/** A record's status as `ask` has it shown. */
export const askedStatus = (
  e: Pick<Filtered, "id" | "kind" | "status">,
  ask: Pick<RecordsAsk, "codeStatuses" | "kept" | "told">,
): string =>
  ask.told && e.id.startsWith("plan:")
    ? ask.told(e.status, e.kind)
    : ask.kept
      ? ((e.id.startsWith("plan:") ? ask.kept.of(e.id.slice(5)) : undefined) ??
        e.status)
      : shownStatus(e, ask.codeStatuses);

/** The condition that a row `r` is in a group of a version; without a version
 * there may be no table to ask, and nothing is in a group. */
export const inGroup = ({
  version,
  name,
}: NonNullable<RecordsAsk["group"]>): [string, ...string[]] =>
  version
    ? [
        "EXISTS (SELECT 1 FROM plan_version_entries AS e WHERE e.version = ? AND e.item = r.id AND e.grp = ?)",
        version,
        name,
      ]
    : ["0"];

/** Whether a record (shown as `status`) is one the browser lists. */
export function recordMatches(
  e: Filtered,
  status: string,
  ask: RecordsAsk,
): boolean {
  return (
    e.id !== ask.first?.id &&
    (!ask.owner || e.owner === ask.owner) &&
    (ask.kind
      ? e.kind === ask.kind
      : e.kind !== "document" &&
        (ask.sections !== false || e.kind !== "heading")) &&
    (!ask.state || status === ask.state) &&
    (!ask.states || ask.states.includes(status)) &&
    (!ask.ofPlan || e.id.startsWith("plan:")) &&
    (!ask.group || ask.group.has(e.id)) &&
    (!ask.conflicts || !!e.conflictOf) &&
    (!ask.query || matchesText(e, status, ask.query))
  );
}

function matchesText(e: Filtered, status: string, query: string): boolean {
  // Spaces separate the fields, so only phrases containing a space can
  // cross a boundary. Keep the original joined text for those searches.
  if (query.includes(" "))
    return `${e.name} ${e.key} ${e.summary} ${status} ${e.searchText ?? ""}`
      .toLowerCase()
      .includes(query);
  // The indexed text often contains the result on its own.
  return (
    !!e.searchText?.toLowerCase().includes(query) ||
    status.toLowerCase().includes(query) ||
    String(e.name).toLowerCase().includes(query) ||
    String(e.key).toLowerCase().includes(query) ||
    String(e.summary).toLowerCase().includes(query)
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
  page(offset: number, limit: number): Frozen<SearchListing>[];
}

/**
 * Whether `query` could match text running across a shown status `status`
 * into the text either side of it. A record's text is the text before (its
 * last character a space), the status, then the text after (its first a
 * space), and only the status is the request's: a match inside one side
 * or inside the status alone is found in SQL; one overlapping the status
 * and either side, or both sides around an empty one, only by reading the
 * record. Such a match holds a space beside the status: the query holds the
 * status with both its spaces, starts with the status's end (from inside
 * it) and the space after, or ends with the space before and the status's
 * start (into it). Linear in the query; the status is short.
 */
export function crossesStatus(query: string, status: string): boolean {
  const spaced = " " + status + " ",
    s = status.length;
  if (query.includes(spaced)) return true;
  for (let k = 1; k <= s; k++)
    if (query.startsWith(spaced.slice(k))) return true;
  for (let k = 2; k <= s + 1; k++)
    if (query.endsWith(spaced.slice(0, k))) return true;
  return false;
}

// Without code overrides, a document's owner counts and shown statuses
// depend only on its text. Keep only SQL-readable documents, bounded by
// the number of names held across searches and projects.
type Choices = Omit<ReturnType<RowsBlock["tally"]>, "matched">;
const choicesByHash = new Map<string, Choices>();
const nameLimit = 65536;
let namesHeld = 0;
function keepChoices(hash: string, { owners, statuses }: Choices) {
  const size = owners.length + statuses.length;
  if (!size || size > nameLimit) return;
  choicesByHash.set(hash, { owners, statuses });
  namesHeld += size;
  for (const [oldest, entry] of choicesByHash) {
    if (namesHeld <= nameLimit) break;
    choicesByHash.delete(oldest);
    namesHeld -= entry.owners.length + entry.statuses.length;
  }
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
  /** A document's records read whole, for one SQL could read otherwise. */
  listings: (path: string) => Iterable<SearchListing>,
  ask: RecordsAsk,
): ((path: string) => RowsBlock) | undefined {
  if (/\p{Cs}/u.test(ask.query)) return undefined;
  const codes = Object.entries(ask.codeStatuses);
  // Only ASCII statuses are lower-cased in SQL.
  if (codes.some(([, status]) => !ascii(status))) return undefined;
  // The row's own status and owner, as its brief reads them from its body
  // (plan-rows.ts keeps them beside it; a document whose exact body differs
  // from its body is read whole, below).
  const own = "IFNULL(CAST(r.status AS TEXT), 'null')";
  // The request's code statuses and the repeated IDs, joined only when
  // there are any; this connection's own tables, replaced for each request.
  const codesJoined = !!ask.kept || codes.length > 0,
    repeatedJoined = duplicates.size > 0;
  if (codesJoined || repeatedJoined)
    db.exec(
      "CREATE TEMP TABLE IF NOT EXISTS search_codes (id TEXT PRIMARY KEY, status TEXT NOT NULL) WITHOUT ROWID;" +
        "CREATE TEMP TABLE IF NOT EXISTS search_repeated (id TEXT PRIMARY KEY) WITHOUT ROWID;" +
        "DELETE FROM temp.search_codes; DELETE FROM temp.search_repeated;",
    );
  if (codesJoined && !ask.kept) {
    const code = db.prepare("INSERT INTO temp.search_codes VALUES (?, ?)");
    for (const [id, status] of codes) code.run(id, status);
  }
  if (repeatedJoined) {
    const repeated = db.prepare("INSERT INTO temp.search_repeated VALUES (?)");
    for (const id of duplicates) repeated.run(id);
  }
  // A repeated ID's record is listed under another ID, which no code status
  // names (`shownStatus`): its own status is shown.
  const code = ask.kept ? "c.state" : "c.status";
  const shown = !codesJoined
    ? own
    : repeatedJoined
      ? `CASE WHEN d.id IS NOT NULL THEN ${own} ELSE COALESCE(${code}, ${own}) END`
      : `COALESCE(${code}, ${own})`;
  const from =
    "FROM plan_records AS r" +
    (repeatedJoined
      ? " LEFT JOIN temp.search_repeated AS d ON d.id = r.id"
      : "") +
    (codesJoined
      ? ` LEFT JOIN ${ask.kept?.table ?? "temp.search_codes"} AS c ON c.id = r.id`
      : "") +
    " WHERE r.document = ? AND r.kind <> 'owner'";
  const owner = "IFNULL(CAST(r.owner AS TEXT), 'null')";
  // Each condition with its arguments, in the order they are bound.
  const conditions: [string, ...string[]][] = [];
  if (ask.first) conditions.push(["r.id <> ?", ask.first.id.slice(5)]);
  if (ask.owner) conditions.push([`${owner} = ?`, ask.owner]);
  conditions.push(
    ask.kind ? ["r.kind = ?", ask.kind] : ["r.kind <> 'document'"],
  );
  if (ask.state) conditions.push([`${shown} = ?`, ask.state]);
  const within = (value: string, among: readonly string[]) =>
    conditions.push([
      `${value} IN (SELECT value FROM json_each(?))`,
      JSON.stringify(among),
    ]);
  if (ask.states) within(shown, ask.states);
  if (ask.group) conditions.push(inGroup(ask.group));
  if (ask.conflicts)
    conditions.push([repeatedJoined ? "d.id IS NOT NULL" : "0"]);
  if (ask.query)
    conditions.push([
      `(instr(r.search_pre, ?) > 0 OR instr(lower(${shown}), ?) > 0 OR instr(r.search_post, ?) > 0)`,
      ask.query,
      ask.query,
      ask.query,
    ]);
  const where = conditions.map(([sql]) => sql).join(" AND "),
    args = conditions.flatMap(([, ...bound]) => bound);
  // One pass over a document's rows: its records by owner and shown status,
  // with where each pair first appears, how many of them match, and how many
  // SQLite reads otherwise than JavaScript (a lone surrogate in its text, a
  // `\u` escape, an exact body that differs).
  const groups = db.prepare(
    `SELECT ${owner} AS owner, ${shown} AS status, COUNT(*) AS n, MIN(r.position) AS first, SUM(${where}) AS matched, SUM(r.search_pre IS NULL OR r.exact IS NOT NULL OR instr(r.body, '\\u') > 0) AS unread ${from} GROUP BY 1, 2`,
  );
  const documentHash = codesJoined
    ? undefined
    : db.prepare(
        "SELECT hash FROM documents WHERE revision = (SELECT value FROM meta WHERE key = 'plan_rows') AND path = ?",
      );
  const matches = db.prepare(`SELECT COUNT(*) AS n ${from} AND ${where}`);
  const page = db.prepare(
    `SELECT r.document, r.position, ${exactBody("r")} AS body ${from} AND ${where} ORDER BY r.position LIMIT ? OFFSET ?`,
  );
  // Whether the query could run across each shown status, once a request.
  const crossing = new Map<string, boolean>();
  const crosses = (status: string) => {
    let found = crossing.get(status);
    if (found === undefined)
      crossing.set(
        status,
        (found = crossesStatus(ask.query, status.toLowerCase())),
      );
    return found;
  };
  const inOrder = <K>(firsts: Map<K, number>) =>
    [...firsts].sort(([, a], [, b]) => a - b).map(([key]) => key);
  /** The document's tally in SQL, or undefined when its records must be
   * read: one SQL reads otherwise, a shown status outside ASCII, or one a
   * query could run across (`crossesStatus`). */
  const tallied = (
    path: string,
  ): ReturnType<RowsBlock["tally"]> | undefined => {
    const owners = new Map<string, number>(),
      counts = new Map<string, number>(),
      statuses = new Map<string, number>();
    let matched = 0;
    for (const r of groups.all(...args, path)) {
      const name = String(r.owner),
        status = String(r.status),
        first = Number(r.first);
      if (
        Number(r.unread) > 0 ||
        !ascii(status) ||
        (ask.query.includes(" ") && crosses(status))
      )
        return undefined;
      owners.set(name, Math.min(owners.get(name) ?? first, first));
      counts.set(name, (counts.get(name) ?? 0) + Number(r.n));
      statuses.set(status, Math.min(statuses.get(status) ?? first, first));
      matched += Number(r.matched ?? 0);
    }
    return {
      owners: inOrder(owners).map((name) => [name, counts.get(name)!]),
      statuses: inOrder(statuses),
      matched,
    };
  };
  // The hash and the rows must come from one read, even if a save lands
  // during a search. Match counts and cross-status phrases are per query.
  const tallyFor = (path: string) => {
    if (!documentHash) return tallied(path);
    return readFresh(db, (fresh) => {
      const hash = fresh && documentHash.get(path)?.hash;
      if (typeof hash !== "string") return tallied(path);
      const choices = choicesByHash.get(hash);
      if (!choices) {
        const tally = tallied(path);
        if (tally) keepChoices(hash, tally);
        return tally;
      }
      if (ask.query.includes(" ") && choices.statuses.some(crosses))
        return undefined;
      return { ...choices, matched: Number(matches.get(path, ...args)!.n) };
    });
  };
  return (path) => {
    // Decided by the document's tally, which the browser asks first.
    let answer: RowsBlock | undefined;
    const decided = () => {
      if (answer) return answer;
      const tally = tallyFor(path);
      return (answer = tally
        ? {
            document: path,
            tally: () => tally,
            page: (offset, limit) =>
              page.all(path, ...args, limit, offset).map(toSearchListing),
          }
        : readBlock(path, () => listings(path), ask));
    };
    return {
      document: path,
      tally: () => decided().tally(),
      page: (offset, limit) => decided().page(offset, limit),
    };
  };
}

/** `RowsBlock` from a document's records read whole (a revision's own,
 * once its rows no longer reflect it). */
export function readBlock(
  document: string,
  records: () => Iterable<Frozen<SearchListing>>,
  ask: RecordsAsk,
): RowsBlock {
  const each = function* () {
    for (const e of records()) {
      if (e.kind === "owner") continue;
      const status = askedStatus(e, ask);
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
      const page: Frozen<SearchListing>[] = [];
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
