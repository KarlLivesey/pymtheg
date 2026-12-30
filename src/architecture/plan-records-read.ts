// SPDX-License-Identifier: MIT
/** Planning records for plan-version reads: from the rows when they are
 * current (`plan-rows.ts`), a record or a page at a time; from the native
 * plan document otherwise (parsed once, as before rows existed). Both give
 * the same answers; the document stays the source of truth.
 *
 * Plan versions plan the records of the native plan document
 * (`architecture/plan.json`) and those an imported plan document defines
 * alone (`visible`): an imported record is scheduled under its own ID and
 * read where it is defined, never copied into the native plan. */
import type { DatabaseSync as Database } from "node:sqlite";
import { addToGroup } from "../shared/groups.js";
import { nativePlanPath } from "./import-merge.js";
import { nativeSql } from "./plan-pages.js";
import { jsonReadable, planRowsFresh, readFresh } from "./plan-rows.js";
import { statusSettled } from "./plan-progress.js";
import { planPathKey, type PlanItem } from "./schema.js";

export interface PlannedConnection {
  /** `plan:R1` */
  from: string;
  /** `plan:R2` */
  to: string;
  /** A connection kind, or `part-of` for the record's parent. */
  kind: string;
}

/** Facts for progress and work selection. Owner never affects progress. */
export type ProgressFacts = Pick<
  PlanItem,
  "kind" | "status" | "requires" | "owner"
>;

export interface PlanRecords {
  /** One record by ID (`R1`). */
  record(id: string): PlanItem | undefined;
  /** `record`'s kind, status, owner and `requires` alone, read without the rest
   * of the record. */
  progressFacts(id: string): ProgressFacts | undefined;
  /** IDs of the records that `satisfies` this one. */
  satisfiersOf(id: string): string[];
  /** IDs of the records whose parent is this one. */
  partsOf(id: string): string[];
  /** `partsOf`'s first ID alone, without reading the others. */
  firstPartOf(id: string): string | undefined;
  /** This reader with the records, satisfiers and parts of `ids` read
   * together (one chunk of a version's entries: a few queries rather than a
   * few per record). Every answer is the same; other IDs are read as before.
   * Satisfiers and first parts are read ahead only for `related` (by default all
   * of `ids`) whose own facts leave their progress to them: not a record
   * its status settles, or a superseded one. */
  near(ids: readonly string[], related?: readonly string[]): PlanRecords;
  /** Planned connections into this record, parts included (`part-of`). */
  connectionsInto(id: string): { from: string; kind: string }[];
  /** Each of `ids`' own planned connections, read together: its links to
   * planning records, then its parent (`part-of`), from the definition
   * `record` reads. An ID with no record has none. */
  connectionsNear(
    ids: readonly string[],
  ): ReadonlyMap<string, PlannedConnection[]>;
  /** Every planned connection between records, in plan order: each
   * record's connections, then its parent (`part-of`). */
  planned(): Iterable<PlannedConnection>;
  /** `planned`, only the connections from `ids` (`R1` or `plan:R1`): the
   * same connections, in the same order. */
  plannedFrom(ids: readonly string[]): Iterable<PlannedConnection>;
  /** Every record, one at a time, in plan order. */
  all(): Iterable<PlanItem>;
  /** `all`, of each only what its state is judged from. */
  facts(): Iterable<Pick<PlanItem, "id" | "kind" | "status">>;
  /** The records by the IDs they had before (`earlierIds`). It looks at every
   * record once: for an ID that no record has. */
  byEarlierId(): ReadonlyMap<string, readonly string[]>;
  /** Every record of one of `kinds`, one at a time, in plan order. */
  ofKinds(kinds: ReadonlySet<string>): Iterable<PlanItem>;
  /** How many records (as `all` gives them) there are of each kind and
   * status, in kind then status order. */
  kindStatusCounts(): { kind: string; status: string; count: number }[];
  /** One page of the records planned at a path, or under a folder
   * (`location.path` equal to it, or starting with it and "/"). */
  atPath(
    path: string,
    offset: number,
    limit: number,
    exact?: boolean,
  ): { total: number; items: PlanItem[] };
  /** Every record at a path (or under it unless `exact`), one at a time. */
  eachAtPath(path: string, exact?: boolean): Iterable<PlanItem>;
  /** How many records have this one as their parent. */
  partsCount(id: string): number;
  /** One page of a record's parts (records whose parent is it). */
  parts(
    id: string,
    offset: number,
    limit: number,
  ): { total: number; items: PlanItem[] };
  /** The plan document holding the record: the native plan, or the
   * imported plan document that alone defines it. */
  documentOf(id: string): string | undefined;
  /** Every plan document defining this ID, in path order (more than one
   * outside the native plan makes it ambiguous). */
  definedIn(id: string): string[];
  /** The native plan's documents (plan-pages.ts). */
  nativeDocuments: ReadonlySet<string>;
}

/** The IDs a record had before and no other record has now: what was written
 * under them is its own. */
export const earlierIds = (
  records: Pick<PlanRecords, "record">,
  { previousIds = [] }: Pick<PlanItem, "previousIds">,
) => previousIds.filter((one) => !records.record(one));
function ofEarlierIds(
  records: Pick<PlanRecords, "record">,
  items: Iterable<Pick<PlanItem, "id" | "previousIds">>,
) {
  const found = new Map<string, string[]>();
  for (const item of items)
    for (const one of earlierIds(records, item))
      addToGroup(found, one, item.id);
  return found;
}

/** At a path (or, unless `exact`, under it), both read by their keys; the
 * project root (the empty key) holds every placed record. */
const atLocation = (
  location: string | undefined,
  path: string,
  exact?: boolean,
) => {
  if (location === undefined) return false;
  const at = planPathKey(location),
    key = planPathKey(path);
  return exact ? at === key : !key || at === key || at.startsWith(key + "/");
};

export const bare = (id: string) => id.replace(/^plan:/, "");

/**
 * Whether the row of record `id` at `position` in `document` is one the
 * plan versions read: every native record, and a record another plan
 * document (an import) defines once while the native plan does not define
 * it. An ID defined more than once outside the native plan names no record.
 * SQL over the given columns. The native plan is `plan.json` or its pages
 * (plan-pages.ts).
 */
const visible = (
  native: readonly string[],
  document: string,
  id: string,
  position: string,
) =>
  `(${nativeSql(native, document)} OR (` +
  `NOT EXISTS (SELECT 1 FROM plan_records AS n WHERE ${nativeSql(native, "n.document")} AND n.id = ${id}) AND ` +
  `NOT EXISTS (SELECT 1 FROM plan_records AS o WHERE o.id = ${id} AND (o.document <> ${document} OR o.position <> ${position}))))`;
const recordVisible = (native: readonly string[], r: string) =>
  visible(native, `${r}.document`, `${r}.id`, `${r}.position`);
const linkVisible = (native: readonly string[], l: string) =>
  visible(native, `${l}.document`, `substr(${l}.source, 6)`, `${l}.position`);
/** Whether the row `r` is the one its ID stands for: visible, and the first of
 * those with it, as a record is read by its ID. */
export const recordCounts = (native: readonly string[], r: string) =>
  `${recordVisible(native, r)} AND NOT EXISTS (SELECT 1 FROM plan_records AS e WHERE e.id = ${r}.id AND (e.document, e.position) < (${r}.document, ${r}.position) AND ${nativeSql(native, "e.document")})`;
/** Plan order: the native plan's records, then other documents' by path. */
export const planOrder = (native: readonly string[], r: string) =>
  `NOT ${nativeSql(native, `${r}.document`)}, ${r}.document, ${r}.position`;

function fromRows(db: Database, native: readonly string[]): PlanRecords {
  const nativeSet = new Set(native);
  const one = db.prepare(
    `SELECT r.body FROM plan_records AS r WHERE r.id = ? AND ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")} LIMIT 1`,
  );
  const holder = db.prepare(
    `SELECT r.document FROM plan_records AS r WHERE r.id = ? AND ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")} LIMIT 1`,
  );
  const definers = db.prepare(
    "SELECT DISTINCT document FROM plan_records WHERE id = ? ORDER BY document",
  );
  const satisfiers = db.prepare(
    `SELECT l.source FROM plan_record_links AS l WHERE l.target = ? AND l.kind = 'satisfies' AND ${linkVisible(native, "l")} ORDER BY ${planOrder(native, "l")}, l.ordinal`,
  );
  const parts = db.prepare(
    `SELECT r.id FROM plan_records AS r WHERE r.parent = ? AND ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")}`,
  );
  // The three above for a set of records (a JSON array of bare IDs). Each
  // is driven by the IDs through an index, so a set costs its own rows, not
  // a walk of the plan; the caller puts the rows in plan order.
  // A record's progress facts: from its row's columns while the rows are of
  // this version's rule (plan-rows.ts writes them as `json_extract` reads
  // them from its body), so no body is parsed; else (rows an earlier
  // version wrote since this reader opened) from its body. Decided in the
  // read that uses them (`factsRead`).
  const facts = (r: string, columns: boolean) =>
    columns
      ? `${r}.kind AS kind, ${r}.status AS status, ${r}.requires AS requires, ${r}.owner AS owner`
      : `json_extract(${r}.body, '$.kind') AS kind, json_extract(${r}.body, '$.status') AS status, json_extract(${r}.body, '$.requires') AS requires, json_extract(${r}.body, '$.owner') AS owner`;
  const factsRead = <T>(read: (columns: boolean) => T): T =>
    readFresh(db, read);
  const byColumns = <T>(make: (columns: boolean) => T) => {
    const [columns, bodies] = [make(true), make(false)];
    return (use: boolean) => (use ? columns : bodies);
  };
  const factsOf = (
    kind: unknown,
    status: unknown,
    requires: unknown,
    owner: unknown,
  ): ProgressFacts => {
    const found = {
      kind: kind as PlanItem["kind"],
      owner: owner as string,
      status: status as PlanItem["status"],
    } as ProgressFacts;
    if (requires !== null) found.requires = requires as "parts";
    return found;
  };
  const oneFacts = byColumns((columns) =>
    db.prepare(
      `SELECT ${facts("r", columns)} FROM plan_records AS r WHERE r.id = ? AND ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")} LIMIT 1`,
    ),
  );
  // Each row an array: [the record it answers for, document, position, …].
  const nearRecords = byColumns((columns) => {
    const statement = db.prepare(
      `SELECT r.id, r.document, r.position, 0, ${facts("r", columns)} FROM json_each(?) AS j CROSS JOIN plan_records AS r ON r.id = j.value WHERE ${recordVisible(native, "r")}`,
    );
    statement.setReturnArrays(true);
    return statement;
  });
  const bodyAt = db.prepare(
    "SELECT body FROM plan_records WHERE document = ? AND position = ?",
  );
  const nearSatisfiers = db.prepare(
    `SELECT l.target, l.document, l.position, l.ordinal, l.source FROM json_each(?) AS j CROSS JOIN plan_record_links AS l ON l.target = 'plan:' || j.value AND l.kind = 'satisfies' WHERE ${linkVisible(native, "l")}`,
  );
  // A record's first part in plan order: its first native part, else its
  // first visible part another document defines. Each walks the parent
  // index in document and position order up to the first match (`+` keeps
  // the document list from probing the index once per document).
  const firstPart = db.prepare(
    `SELECT COALESCE((SELECT r.id FROM plan_records AS r WHERE r.parent = ?1 AND ${nativeSql(native, "+r.document")} ORDER BY r.document, r.position LIMIT 1), ` +
      `(SELECT r.id FROM plan_records AS r WHERE r.parent = ?1 AND NOT ${nativeSql(native, "+r.document")} AND ${recordVisible(native, "r")} ORDER BY r.document, r.position LIMIT 1)) AS id`,
  );
  /** The first part of the record whose `parent` key is given. */
  const firstPartUnder = (parent: string) => {
    const found = firstPart.get(parent)?.id;
    return found === null || found === undefined ? undefined : String(found);
  };
  // For a set of records, the first part in document and position order
  // and its document: plan order's first when that document is native
  // (native rows are always visible), else read by `firstPart`.
  const indexFirst = (column: string) =>
    `(SELECT r.${column} FROM plan_records AS r WHERE r.parent = 'plan:' || j.value ORDER BY r.document, r.position LIMIT 1)`;
  const nearFirstParts = db.prepare(
    `SELECT j.value, ${indexFirst("id")}, ${indexFirst("document")} FROM json_each(?) AS j`,
  );
  const nearParts = db.prepare(
    `SELECT r.parent, r.document, r.position, 0, r.id FROM json_each(?) AS j CROSS JOIN plan_records AS r ON r.parent = 'plan:' || j.value WHERE ${recordVisible(native, "r")}`,
  );
  for (const statement of [nearSatisfiers, nearFirstParts, nearParts])
    statement.setReturnArrays(true);
  /** `near`'s rows ([record, document, position, ordinal, …]) in plan
   * order: native first, then by document, position and ordinal. */
  const inOrder = (rows: unknown[][]) =>
    rows.sort((a, b) => {
      const [x, y] = [String(a[1]), String(b[1])];
      return (
        Number(!nativeSet.has(x)) - Number(!nativeSet.has(y)) ||
        (x < y ? -1 : x > y ? 1 : 0) ||
        Number(a[2]) - Number(b[2]) ||
        Number(a[3]) - Number(b[3])
      );
    });
  // `connectionsNear`: each record's definition `record` reads (the first
  // in plan order, as `one` orders them), then that definition's links.
  const definitions = db.prepare(
    `SELECT r.id, r.document, r.position, r.parent FROM json_each(?) AS j CROSS JOIN plan_records AS r ON r.id = j.value WHERE ${recordVisible(native, "r")}`,
  );
  definitions.setReturnArrays(true);
  // By source (indexed); only the chosen definition's rows are kept.
  const linksFrom = db.prepare(
    "SELECT l.document, l.position, l.kind, l.target FROM json_each(?) AS j CROSS JOIN plan_record_links AS l ON l.source = 'plan:' || j.value ORDER BY l.document, l.position, l.ordinal",
  );
  linksFrom.setReturnArrays(true);
  const into = db.prepare(
    `SELECT NOT ${nativeSql(native, "l.document")} AS imported, l.document, l.position, 0 AS part, l.ordinal, l.source AS from_record, l.kind FROM plan_record_links AS l WHERE l.target = ? AND ${linkVisible(native, "l")} ` +
      `UNION ALL SELECT NOT ${nativeSql(native, "r.document")}, r.document, r.position, 1, 0, 'plan:' || r.id, 'part-of' FROM plan_records AS r WHERE r.parent = ? AND ${recordVisible(native, "r")} ` +
      "ORDER BY imported, document, position, part, ordinal",
  );
  const plannedSql = (from: boolean) =>
    `SELECT NOT ${nativeSql(native, "l.document")} AS imported, l.document, l.position, 0 AS part, l.ordinal, l.source AS from_record, l.kind, l.target AS to_record FROM plan_record_links AS l WHERE substr(l.target, 1, 5) = 'plan:' AND ${linkVisible(native, "l")}${from ? " AND l.source IN (SELECT 'plan:' || value FROM json_each(:ids))" : ""} ` +
    `UNION ALL SELECT NOT ${nativeSql(native, "r.document")}, r.document, r.position, 1, 0, 'plan:' || r.id, 'part-of', r.parent FROM plan_records AS r WHERE r.parent IS NOT NULL AND ${recordVisible(native, "r")}${from ? " AND r.id IN (SELECT value FROM json_each(:ids))" : ""} ` +
    "ORDER BY imported, document, position, part, ordinal";
  const planned = db.prepare(plannedSql(false));
  // Read only when asked for: a plan that never asks prepares nothing more.
  let plannedFromQuery: ReturnType<Database["prepare"]> | undefined;
  const page = (
    where: string,
    args: string[],
    offset: number,
    limit: number,
  ) => {
    const total = Number(
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM plan_records AS r WHERE ${where} AND ${recordVisible(native, "r")}`,
        )
        .get(...args)?.n ?? 0,
    );
    const items = db
      .prepare(
        `SELECT r.body FROM plan_records AS r WHERE ${where} AND ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")} LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset)
      .map((r) => JSON.parse(String(r.body)) as PlanItem);
    return { total, items };
  };
  const every = db.prepare(
    `SELECT r.body FROM plan_records AS r WHERE ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")}`,
  );
  const everyFact = byColumns((columns) =>
    db.prepare(
      `SELECT r.id, r.kind, ${columns ? "r.status" : "json_extract(r.body, '$.status')"} AS status FROM plan_records AS r WHERE ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")}`,
    ),
  );
  const ofKinds = db.prepare(
    `SELECT r.body FROM plan_records AS r WHERE r.kind IN (SELECT value FROM json_each(?)) AND ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")}`,
  );
  const kindStatus = byColumns((columns) =>
    db.prepare(
      `SELECT r.kind AS kind, ${columns ? "r.status" : "json_extract(r.body, '$.status')"} AS status, COUNT(*) AS n FROM plan_records AS r WHERE ${recordVisible(native, "r")} GROUP BY 1, 2 ORDER BY 1, 2`,
    ),
  );
  const partCount = db.prepare(
    `SELECT COUNT(*) AS n FROM plan_records AS r WHERE r.parent = ? AND ${recordVisible(native, "r")}`,
  );
  /** The location condition: the path itself, or also anything under it. */
  // Rows hold each location's key (plan-rows.ts).
  const at = (path: string, exact?: boolean): [string, string[]] => {
    const key = planPathKey(path);
    if (exact) return ["r.location = ?", [key]];
    if (!key) return ["r.location IS NOT NULL", []];
    return [
      "(r.location = ? OR (r.location >= ? AND r.location < ?))",
      [key, key + "/", key + "/\uffff"],
    ];
  };
  const reader: PlanRecords = {
    nativeDocuments: nativeSet,
    all: function* () {
      for (const r of every.iterate())
        yield JSON.parse(String(r.body)) as PlanItem;
    },
    facts: function* () {
      for (const r of factsRead((columns) => everyFact(columns)).iterate())
        yield {
          id: String(r.id),
          kind: r.kind as PlanItem["kind"],
          status: r.status as PlanItem["status"],
        };
    },
    byEarlierId: () =>
      ofEarlierIds(
        reader,
        db
          .prepare(
            `SELECT r.id, json_extract(r.body, '$.previousIds') AS ids FROM plan_records AS r WHERE instr(r.body, '"previousIds"') > 0 AND json_type(r.body, '$.previousIds') = 'array' AND ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")}`,
          )
          .all()
          .map((r) => ({
            id: String(r.id),
            previousIds: JSON.parse(String(r.ids)) as string[],
          })),
      ),
    ofKinds: function* (kinds) {
      for (const r of ofKinds.iterate(JSON.stringify([...kinds])))
        yield JSON.parse(String(r.body)) as PlanItem;
    },
    kindStatusCounts: () =>
      factsRead((columns) => kindStatus(columns).all()).map((r) => ({
        kind: String(r.kind),
        status: String(r.status),
        count: Number(r.n),
      })),
    atPath: (path, offset, limit, exact) =>
      page(...at(path, exact), offset, limit),
    eachAtPath: function* (path, exact) {
      const [where, args] = at(path, exact);
      for (const r of db
        .prepare(
          `SELECT r.body FROM plan_records AS r WHERE ${where} AND ${recordVisible(native, "r")} ORDER BY ${planOrder(native, "r")}`,
        )
        .iterate(...args))
        yield JSON.parse(String(r.body)) as PlanItem;
    },
    partsCount: (id) => Number(partCount.get("plan:" + bare(id))?.n ?? 0),
    parts: (id, offset, limit) =>
      page("r.parent = ?", ["plan:" + bare(id)], offset, limit),
    record: (id) => {
      const row = one.get(bare(id));
      return row ? (JSON.parse(String(row.body)) as PlanItem) : undefined;
    },
    progressFacts: (id) => {
      const row = factsRead((columns) => oneFacts(columns).get(bare(id)));
      return row
        ? factsOf(row.kind, row.status, row.requires, row.owner)
        : undefined;
    },
    documentOf: (id) => {
      const row = holder.get(bare(id));
      return row ? String(row.document) : undefined;
    },
    definedIn: (id) => definers.all(bare(id)).map((r) => String(r.document)),
    satisfiersOf: (id) =>
      satisfiers.all("plan:" + bare(id)).map((r) => bare(String(r.source))),
    partsOf: (id) => parts.all("plan:" + bare(id)).map((r) => String(r.id)),
    firstPartOf: (id) => firstPartUnder("plan:" + bare(id)),
    near: (ids, related = ids) => {
      // An ID `json_each` would not read as stored (`jsonReadable`) is left
      // to the lookups by itself, bound as a parameter.
      const wanted = ids.map(bare).filter(jsonReadable);
      const batch = new Set(wanted);
      // Each record's row and progress facts; its body is read only when
      // the whole record is asked for.
      const records = new Map<string, unknown[]>();
      for (const r of inOrder(
        factsRead((columns) =>
          nearRecords(columns).all(JSON.stringify(wanted)),
        ) as unknown as unknown[][],
      ))
        if (!records.has(String(r[0]))) records.set(String(r[0]), r);
      // Satisfiers and parts only of the records whose progress can ask for
      // them (plan-progress.ts `basis`); any other is read when asked.
      const leads = related
        .map(bare)
        .filter((id) => batch.has(id))
        .filter((id) => {
          const at = records.get(id);
          return (
            !!at && at[5] !== "superseded" && !statusSettled.has(String(at[4]))
          );
        });
      // A lead's satisfiers and first part; a lead with none has no entry.
      // Every lead's parts are read together when one lead's are first asked
      // for: a walk that needs them past the first part for one record
      // likely needs them for the others.
      const asked = new Set(leads);
      const satisfied = new Map<string, string[]>();
      const firsts = new Map<string, string>();
      const add = (found: Map<string, string[]>, id: string, item: string) => {
        const list = found.get(id);
        if (list) list.push(item);
        else found.set(id, [item]);
      };
      if (leads.length) {
        const json = JSON.stringify(leads);
        for (const r of inOrder(
          nearSatisfiers.all(json) as unknown as unknown[][],
        ))
          add(satisfied, bare(String(r[0])), bare(String(r[4])));
        const firstRows = nearFirstParts.all(json) as unknown as [
          string,
          string | null,
          string | null,
        ][];
        for (const [lead, first, document] of firstRows) {
          const found =
            first === null
              ? undefined
              : nativeSet.has(String(document))
                ? String(first)
                : firstPartUnder("plan:" + lead);
          if (found !== undefined) firsts.set(lead, found);
        }
      }
      let made: Map<string, string[]> | undefined;
      const partsMade = () => {
        if (made) return made;
        const found = new Map<string, string[]>();
        for (const r of inOrder(
          nearParts.all(JSON.stringify(leads)) as unknown as unknown[][],
        ))
          add(found, bare(String(r[0])), String(r[4]));
        return (made = found);
      };
      // Each record's facts, made once however often they are asked for.
      const facts = new Map<string, ProgressFacts | undefined>();
      return {
        ...reader,
        record: (id) => {
          if (!batch.has(bare(id))) return reader.record(id);
          const at = records.get(bare(id));
          const row = at && bodyAt.get(String(at[1]), Number(at[2]));
          return row ? (JSON.parse(String(row.body)) as PlanItem) : undefined;
        },
        progressFacts: (id) => {
          const key = bare(id);
          if (!batch.has(key)) return reader.progressFacts(id);
          if (!facts.has(key)) {
            const at = records.get(key);
            facts.set(key, at && factsOf(at[4], at[5], at[6], at[7]));
          }
          return facts.get(key);
        },
        satisfiersOf: (id) =>
          asked.has(bare(id))
            ? (satisfied.get(bare(id))?.slice() ?? [])
            : reader.satisfiersOf(id),
        partsOf: (id) =>
          asked.has(bare(id))
            ? (partsMade().get(bare(id))?.slice() ?? [])
            : reader.partsOf(id),
        firstPartOf: (id) =>
          asked.has(bare(id)) ? firsts.get(bare(id)) : reader.firstPartOf(id),
      };
    },
    connectionsNear: (ids) => {
      const found = new Map<string, PlannedConnection[]>();
      const wanted = ids.filter((id) => jsonReadable(bare(id)));
      // The definition `record` reads: each ID's first row in plan order.
      const chosen = new Map<string, unknown[]>();
      for (const r of inOrder(
        definitions.all(
          JSON.stringify(wanted.map(bare)),
        ) as unknown as unknown[][],
      ))
        if (!chosen.has(String(r[0]))) chosen.set(String(r[0]), r);
      // Each chosen definition's links, by its document and position.
      const linksOf = new Map<string, PlannedConnection[]>();
      const place = (document: unknown, position: unknown) =>
        JSON.stringify([document, position]);
      const places = new Set(
        [...chosen.values()].map((r) => place(r[1], r[2])),
      );
      if (chosen.size)
        for (const [document, position, kind, target] of linksFrom.all(
          JSON.stringify([...chosen.keys()]),
        ) as unknown as [string, number, string, string][]) {
          const key = place(document, position);
          if (!target.startsWith("plan:") || !places.has(key)) continue;
          const list = linksOf.get(key) ?? [];
          list.push({ from: "", to: target, kind });
          linksOf.set(key, list);
        }
      for (const id of wanted) {
        const row = chosen.get(bare(id));
        const from = "plan:" + bare(id);
        found.set(
          id,
          row
            ? [
                ...(linksOf.get(place(row[1], row[2])) ?? []).map((c) => ({
                  ...c,
                  from,
                })),
                ...(typeof row[3] === "string"
                  ? [{ from, to: row[3], kind: "part-of" }]
                  : []),
              ]
            : [],
        );
      }
      // An ID `json_each` would not read as stored is read by itself.
      for (const id of ids)
        if (!found.has(id)) {
          const item = reader.record(id);
          found.set(id, item ? ownConnections(item) : []);
        }
      return found;
    },
    connectionsInto: (id) => {
      const target = "plan:" + bare(id);
      return into.all(target, target).map((r) => ({
        from: String(r.from_record),
        kind: String(r.kind),
      }));
    },
    planned: function* () {
      for (const r of planned.iterate())
        yield {
          from: String(r.from_record),
          to: String(r.to_record),
          kind: String(r.kind),
        };
    },
    plannedFrom: function* (ids) {
      const bares = ids.map(bare);
      // An ID `json_each` would not read as stored: every connection,
      // those from the IDs kept.
      if (!bares.every(jsonReadable)) {
        const wanted = new Set(bares);
        for (const c of reader.planned()) if (wanted.has(bare(c.from))) yield c;
        return;
      }
      plannedFromQuery ??= db.prepare(plannedSql(true));
      for (const r of plannedFromQuery.iterate({ ids: JSON.stringify(bares) }))
        yield {
          from: String(r.from_record),
          to: String(r.to_record),
          kind: String(r.kind),
        };
    },
  };
  return reader;
}

/** A record's own planned connections: its links to planning records, then
 * its parent (`part-of`). */
const ownConnections = (item: PlanItem): PlannedConnection[] => [
  ...item.links
    .filter((l) => l.target.startsWith("plan:"))
    .map((l) => ({ from: "plan:" + item.id, to: l.target, kind: l.kind })),
  ...(item.parent
    ? [{ from: "plan:" + item.id, to: item.parent, kind: "part-of" }]
    : []),
];

function fromItems(
  items: readonly PlanItem[],
  /** Records an imported plan document defined, by ID, with that document. */
  imported: ReadonlyMap<string, string> = new Map(),
): PlanRecords {
  const byId = new Map<string, PlanItem>();
  for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item);
  const connections = ownConnections;
  const page = (matching: PlanItem[], offset: number, limit: number) => ({
    total: matching.length,
    items: matching.slice(offset, offset + limit),
  });
  // Satisfiers and parts by record, built on first use: a status asks for
  // them once per item, so a scan of every item per question is quadratic.
  let satisfied: Map<string, string[]> | undefined;
  let made: Map<string, string[]> | undefined;
  const byTarget = () => {
    if (satisfied) return satisfied;
    satisfied = new Map();
    for (const item of items)
      for (const target of new Set(
        item.links.filter((l) => l.kind === "satisfies").map((l) => l.target),
      ))
        addToGroup(satisfied, target, item.id);
    return satisfied;
  };
  const byParent = () => {
    if (made) return made;
    made = new Map();
    for (const item of items)
      if (item.parent) addToGroup(made, item.parent, item.id);
    return made;
  };
  const reader: PlanRecords = {
    // The native plan's records only (the fallback reads the native plan).
    nativeDocuments: new Set([nativePlanPath]),
    all: () => items,
    facts: () => items,
    ofKinds: (kinds) => items.filter((i) => kinds.has(i.kind)),
    kindStatusCounts: () => {
      const counts = new Map<string, number>();
      for (const i of items) {
        const key = JSON.stringify([i.kind, i.status]);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return [...counts]
        .map(([key, count]) => {
          const [kind, status] = JSON.parse(key) as [string, string];
          return { kind, status, count };
        })
        .sort((a, b) =>
          a.kind < b.kind
            ? -1
            : a.kind > b.kind
              ? 1
              : a.status < b.status
                ? -1
                : a.status > b.status
                  ? 1
                  : 0,
        );
    },
    atPath: (path, offset, limit, exact) =>
      page(
        items.filter((i) => atLocation(i.location?.path, path, exact)),
        offset,
        limit,
      ),
    eachAtPath: (path, exact) =>
      items.filter((i) => atLocation(i.location?.path, path, exact)),
    partsCount: (id) =>
      items.filter((i) => i.parent === "plan:" + bare(id)).length,
    parts: (id, offset, limit) =>
      page(
        items.filter((i) => i.parent === "plan:" + bare(id)),
        offset,
        limit,
      ),
    record: (id) => byId.get(bare(id)),
    byEarlierId: () => ofEarlierIds(reader, items),
    progressFacts: (id) => byId.get(bare(id)),
    documentOf: (id) =>
      byId.has(bare(id))
        ? (imported.get(bare(id)) ?? nativePlanPath)
        : undefined,
    definedIn: (id) =>
      byId.has(bare(id)) ? [imported.get(bare(id)) ?? nativePlanPath] : [],
    satisfiersOf: (id) => [...(byTarget().get("plan:" + bare(id)) ?? [])],
    partsOf: (id) => [...(byParent().get("plan:" + bare(id)) ?? [])],
    firstPartOf: (id) => byParent().get("plan:" + bare(id))?.[0],
    // Every record is already in memory.
    near: () => reader,
    connectionsNear: (ids) =>
      new Map(
        ids.map((id) => {
          const item = byId.get(bare(id));
          return [id, item ? connections(item) : []];
        }),
      ),
    connectionsInto: (id) =>
      items
        .flatMap(connections)
        .filter((c) => c.to === "plan:" + bare(id))
        .map(({ from, kind }) => ({ from, kind })),
    planned: () => items.flatMap(connections),
    plannedFrom: (ids) => {
      const wanted = new Set(ids.map(bare));
      return items.filter((item) => wanted.has(item.id)).flatMap(connections);
    },
  };
  return reader;
}

/** The records of a plan read in full (an earlier revision's), with the
 * imported plan document of each record one defined. */
export function planRecordsOf(
  items: readonly PlanItem[],
  imported: ReadonlyMap<string, string> = new Map(),
): PlanRecords {
  return fromItems(items, imported);
}

/** The records from the rows when they are current, else from `plan` (the
 * plan's documents parsed, read only when needed): the native plan's
 * records and each one an imported plan document alone defines. */
export function planRecordsReader(
  db: Database,
  plan: () => {
    items: readonly PlanItem[];
    documents: ReadonlyMap<string, string>;
  },
  /** The active revision's native plan documents (plan-pages.ts). */
  native: readonly string[],
): PlanRecords {
  if (planRowsFresh(db)) return fromRows(db, native);
  const { items, documents } = plan();
  return fromItems(items, documents);
}
