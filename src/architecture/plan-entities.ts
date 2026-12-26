// SPDX-License-Identifier: MIT
/** Planning records as architecture entities, one at a time.
 *
 * Entities come from `planEntity` (`plan-entity.ts`), as the index's do.
 * `planningRecordsReader` answers lookups and streams from the
 * planning-record rows when they are current (`plan-rows.ts`), and from the
 * architecture index otherwise, so a caller never needs every record at
 * once. Duplicate IDs follow the index's rule: every definition stays
 * visible under `id@hash(document, pointer)` with `conflictOf` set. */
import type { DatabaseSync as Database } from "node:sqlite";
import { hash } from "../shared/identity.js";
import {
  namedRevisions,
  planEntity,
  planListing,
  planSearchListing,
  type PlanListing,
  type SearchListing,
} from "./plan-entity.js";
import {
  exactBody,
  factsRule,
  jsonReadable,
  planRowsById,
  planRowsFresh,
  readFresh,
  type WorkFacts,
  type WorkSummary,
} from "./plan-rows.js";
import { readWhileCurrent } from "./native-rows.js";
import {
  readBlock,
  searchRows,
  type RecordsAsk,
  type RowsBlock,
} from "./plan-search-rows.js";
import type {
  ArchitectureEntity,
  Frozen,
  FrozenEntity,
  FrozenIndex,
  PlanItem,
} from "./schema.js";
import {
  readStoreView,
  storeActiveRevisionId,
  type ArchitectureStore,
} from "./store.js";
import { asView, type ArchitectureView } from "./view.js";

/** What a list of records filters and counts by: a record's ID (under the
 * conflict's ID the index gives a repeated one), kind, owner, status and
 * document. */
export type RecordBrief = Pick<
  ArchitectureEntity,
  "id" | "kind" | "owner" | "status" | "document" | "conflictOf"
>;

/** A planning record as the open-work walk reads it (work.ts): its ID
 * (under the conflict's ID the index gives a repeated one), kind, status,
 * document and planning fields. */
export type WorkListing = Pick<
  ArchitectureEntity,
  "id" | "kind" | "status" | "document" | "conflictOf"
> &
  Required<Pick<ArchitectureEntity, "planning">>;

export interface PlanningRecords {
  /** A record by its entity ID (`plan:R1`, or `plan:R1@…` for a conflict). */
  get(id: string): FrozenEntity | undefined;
  /** `get` of each of `ids`, read together. */
  getMany(
    ids: readonly string[],
  ): ReadonlyMap<string, FrozenEntity | undefined>;
  /** Records whose title is `title`. */
  byTitle(title: string): FrozenEntity[];
  /** Every planning record, in document and position order, optionally only
   * of these kinds. */
  each(kinds?: ReadonlySet<string>): Iterable<FrozenEntity>;
  /** The planning records that name a revision (`namedRevisions`), in
   * `each`'s order. */
  naming(): Iterable<FrozenEntity>;
  /** The documents that hold planning records, in path order. */
  documents(): string[];
  /** One document's planning records, in position order. */
  ofDocument(path: string): Iterable<FrozenEntity>;
  /** `ofDocument`, each record without its hashes (`SearchListing`). */
  searchListingOfDocument(path: string): Iterable<Frozen<SearchListing>>;
  /** `ofDocument`, each record as its brief (`RecordBrief`): read without
   * the rest of the record. */
  briefOfDocument(path: string): Iterable<RecordBrief>;
  /** `ofDocument`, each record as the open-work walk reads it
   * (`WorkListing`): read without the rest of the record. */
  workOfDocument(path: string): Iterable<WorkListing>;
  /** A document's work summary (`documentWork`) while it was made from the
   * document's text the rows hold; none otherwise, and the walk reads every
   * record of it. */
  workSummary?(path: string): WorkSummary | undefined;
  /** The records at `positions` of a document, as `workOfDocument` gives
   * them, each with its position, in position order. */
  workAt?(path: string, positions: readonly number[]): [number, WorkListing][];
  /** The record browser's answer for a document's rows in SQL
   * (`searchRows`), where the rows can give it; asked once per request,
   * before any record is read. */
  searchRows?(
    ask: RecordsAsk,
  ): ((path: string) => RowsBlock | undefined) | undefined;
}

export { namedRevisions };

/** How many IDs a reader asks for one by one before it reads them all. */
const aloneAtMost = 50;

function fromRows(db: Database): PlanningRecords {
  // IDs defined more than once (rare). Finding them all reads every row's:
  // the first few IDs are asked for alone, so that reading one record of a
  // large plan costs that record.
  let everyRepeated: ReadonlySet<string> | undefined;
  const allRepeated = () =>
    (everyRepeated ??= new Set(
      db
        .prepare("SELECT id FROM plan_records GROUP BY id HAVING COUNT(*) > 1")
        .all()
        .map((r) => String(r.id)),
    ));
  const second = db.prepare(
    "SELECT id FROM plan_records WHERE id = ? LIMIT 1 OFFSET 1",
  );
  let askedAlone = 0;
  const repeated = (id: string) =>
    everyRepeated || askedAlone >= aloneAtMost
      ? allRepeated().has(id)
      : // Compared here too: SQLite holds IDs with unlike broken characters
        // as one text.
        (askedAlone++, second.get(id)?.id === id);
  // A record whose ID another record also has, under the ID the index
  // gives it.
  const renamed = <T extends PlanListing>(item: PlanItem, entity: T): T => {
    if (repeated(item.id)) {
      entity.conflictOf = entity.id;
      entity.id =
        entity.id +
        "@" +
        hash(JSON.stringify([entity.document, entity.pointer]));
    }
    return entity;
  };
  const toEntity = (row: Record<string, unknown>) => {
    const item = JSON.parse(String(row.body)) as PlanItem;
    return renamed(
      item,
      planEntity(item, String(row.document), Number(row.position)),
    );
  };
  const toSearchListing = (row: Record<string, unknown>) => {
    const item = JSON.parse(String(row.body)) as PlanItem;
    return renamed(
      item,
      planSearchListing(item, String(row.document), Number(row.position)),
    );
  };
  const byId = db.prepare(
    `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records WHERE id = ? ORDER BY document, position`,
  );
  // A document's briefs: no body parsed, its owner and status read by SQL.
  // SQLite decodes a lone surrogate (only ever written as a `\u` escape)
  // otherwise than JSON.parse (`jsonReadable`), so a row whose body holds
  // any `\u` comes with its body, read as `ofDocument` reads it.
  const briefs = db.prepare(
    `SELECT id, kind, json_extract(body, '$.owner') AS owner, json_extract(body, '$.status') AS status, position, CASE WHEN instr(body, '\\u') > 0 THEN ${exactBody("plan_records")} END AS body FROM plan_records WHERE document = ? ORDER BY position`,
  );
  const byTitle = db.prepare(
    `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records WHERE title = ? ORDER BY document, position`,
  );
  const byIds = planRowsById(db);
  // A record's own ID may hold `@` (`R1@v2`); a conflict's adds the last
  // one. `rowsOf` reads the rows declaring a bare ID.
  const found = (
    id: string,
    rowsOf: (bare: string) => readonly Record<string, unknown>[],
  ) => {
    const bare = id.replace(/^plan:/, "");
    const at = bare.lastIndexOf("@");
    const named = (key: string) =>
      rowsOf(key)
        .map(toEntity)
        .find((e) => e.id === id);
    return named(bare) ?? (at < 0 ? undefined : named(bare.slice(0, at)));
  };
  // A document's records as the open-work walk reads them: from the
  // columns the rows keep for it while they are of this rule, reading the
  // body only of a row without them; else from each body.
  const works = {
    columns: db.prepare(
      `SELECT position, work_facts, CASE WHEN work_facts IS NULL THEN ${exactBody("plan_records")} END AS body FROM plan_records WHERE document = ? ORDER BY position`,
    ),
    bodies: db.prepare(
      `SELECT position, NULL AS work_facts, ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ? ORDER BY position`,
    ),
    columnsAt: db.prepare(
      `SELECT position, work_facts, CASE WHEN work_facts IS NULL THEN ${exactBody("plan_records")} END AS body FROM plan_records WHERE document = ? AND position IN (SELECT value FROM json_each(?)) ORDER BY position`,
    ),
    bodiesAt: db.prepare(
      `SELECT position, NULL AS work_facts, ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ? AND position IN (SELECT value FROM json_each(?)) ORDER BY position`,
    ),
  };
  // A document's work summary, while it was made from the text the rows
  // were written from (the rows' revision's document) under this rule.
  const summaries = db
    .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_work'")
    .get()
    ? db.prepare(
        "SELECT w.summary FROM plan_work AS w JOIN plan_documents AS f ON f.document = w.document AND f.hash = w.hash AND f.rule = ? JOIN documents AS d ON d.path = w.document AND d.hash = w.hash AND d.revision = (SELECT value FROM meta WHERE key = 'plan_rows') WHERE w.document = ?",
      )
    : undefined;
  /** A record's work facts read from its body, as its listing has them. */
  const bodyFacts = (body: string, path: string, position: number) => {
    const item = JSON.parse(body) as PlanItem;
    const { kind, status, planning } = planListing(item, path, position);
    return { id: item.id, kind, status, planning } satisfies WorkFacts;
  };
  const toWork = (row: Record<string, unknown>, path: string): WorkListing => {
    const position = Number(row.position);
    const facts: WorkFacts =
      row.work_facts === null
        ? bodyFacts(String(row.body), path, position)
        : (JSON.parse(row.work_facts as string) as WorkFacts);
    const id = "plan:" + facts.id;
    const work: WorkListing = {
      id,
      kind: facts.kind,
      status: facts.status,
      document: path,
      planning: facts.planning!,
    };
    // As `renamed` gives it (the pointer `planListing` makes).
    if (repeated(facts.id)) {
      work.conflictOf = id;
      work.id = id + "@" + hash(JSON.stringify([path, ["items", position]]));
    }
    return work;
  };
  const inDocument = db.prepare(
    `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ? ORDER BY position`,
  );
  return {
    searchRows: (ask) =>
      searchRows(
        db,
        allRepeated(),
        toSearchListing,
        function* (path) {
          for (const row of inDocument.iterate(path))
            yield toSearchListing(row);
        },
        ask,
      ),
    // From one document to the next in the index, not row by row.
    documents: () =>
      db
        .prepare(
          "WITH RECURSIVE d (document) AS (SELECT min(document) FROM plan_records UNION ALL SELECT (SELECT min(document) FROM plan_records WHERE document > d.document) FROM d WHERE d.document IS NOT NULL) SELECT document FROM d WHERE document IS NOT NULL",
        )
        .all()
        .map((r) => String(r.document)),
    ofDocument: function* (path) {
      for (const row of inDocument.iterate(path)) yield toEntity(row);
    },
    searchListingOfDocument: function* (path) {
      for (const row of inDocument.iterate(path)) yield toSearchListing(row);
    },
    briefOfDocument: function* (path) {
      for (const row of briefs.iterate(path)) {
        if (row.body !== null) {
          const { id, kind, owner, status, document, conflictOf } = toEntity({
            ...row,
            document: path,
          });
          yield conflictOf === undefined
            ? { id, kind, owner, status, document }
            : { id, kind, owner, status, document, conflictOf };
          continue;
        }
        const id = "plan:" + String(row.id);
        const brief: RecordBrief = {
          id,
          // The row's kind is its record's (plan-rows.ts writes it so).
          kind: String(row.kind) as RecordBrief["kind"],
          owner: String(row.owner),
          status: String(row.status),
          document: path,
        };
        // As `renamed` gives it (the pointer `planListing` makes).
        if (repeated(String(row.id))) {
          brief.conflictOf = id;
          brief.id =
            id +
            "@" +
            hash(JSON.stringify([path, ["items", Number(row.position)]]));
        }
        yield brief;
      }
    },
    workOfDocument: (path) =>
      readFresh(db, (fresh) =>
        (fresh ? works.columns : works.bodies).all(path),
      ).map((row) => toWork(row, path)),
    workSummary: (path) => {
      const row = summaries?.get(factsRule, path);
      return row && planRowsFresh(db)
        ? (JSON.parse(String(row.summary)) as WorkSummary)
        : undefined;
    },
    workAt: (path, positions) =>
      readFresh(db, (fresh) =>
        (fresh ? works.columnsAt : works.bodiesAt).all(
          path,
          JSON.stringify(positions),
        ),
      ).map((row): [number, WorkListing] => [
        Number(row.position),
        toWork(row, path),
      ]),
    get: (id) => found(id, (bare) => byId.all(bare)),
    getMany: (ids) => {
      const bares = new Set<string>();
      for (const id of ids) {
        const bare = id.replace(/^plan:/, "");
        bares.add(bare);
        const at = bare.lastIndexOf("@");
        if (at >= 0) bares.add(bare.slice(0, at));
      }
      const rows = new Map<string, Record<string, unknown>[]>();
      const readable = [...bares].filter(jsonReadable);
      if (readable.length)
        for (const r of byIds.all(JSON.stringify(readable))) {
          const list = rows.get(String(r.id));
          if (list) list.push(r);
          else rows.set(String(r.id), [r]);
        }
      for (const bare of bares)
        if (!jsonReadable(bare)) rows.set(bare, byId.all(bare));
      return new Map(
        ids.map((id) => [id, found(id, (bare) => rows.get(bare) ?? [])]),
      );
    },
    byTitle: (title) => byTitle.all(title).map(toEntity),
    each: function* (kinds) {
      const sql = kinds?.size
        ? `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records WHERE kind IN (${[...kinds].map(() => "?").join(", ")}) ORDER BY document, position`
        : `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records ORDER BY document, position`;
      for (const row of db.prepare(sql).iterate(...(kinds ? [...kinds] : [])))
        yield toEntity(row);
    },
    // Only the rows whose record names one, as the rows were written
    // (`names_revision`), checked again once read.
    naming: function* () {
      for (const row of db
        .prepare(
          `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records WHERE names_revision = 1 ORDER BY document, position`,
        )
        .iterate()) {
        const entity = toEntity(row);
        if (namedRevisions(entity).length) yield entity;
      }
    },
  };
}

function fromEntities(entities: Iterable<FrozenEntity>): PlanningRecords {
  const planning = [...entities].filter((e) => e.planning);
  let byId: Map<string, FrozenEntity> | undefined;
  const get = (id: string) => {
    if (!byId) {
      byId = new Map();
      for (const e of planning) if (!byId.has(e.id)) byId.set(e.id, e);
    }
    return byId.get(id);
  };
  return {
    documents: () => [...new Set(planning.map((e) => e.document))].sort(),
    ofDocument: (path) => planning.filter((e) => e.document === path),
    searchListingOfDocument: (path) =>
      planning.filter((e) => e.document === path),
    briefOfDocument: (path) => planning.filter((e) => e.document === path),
    workOfDocument: (path) =>
      planning.filter((e) => e.document === path) as WorkListing[],
    get,
    getMany: (ids) => new Map(ids.map((id) => [id, get(id)])),
    byTitle: (title) => planning.filter((e) => e.key === title),
    each: (kinds) =>
      kinds?.size ? planning.filter((e) => kinds.has(e.kind)) : planning,
    naming: () => planning.filter((e) => namedRevisions(e).length),
  };
}

/** Planning records from the rows when they are current, else from the
 * architecture index (read only then); none without a store. */
export function planningRecordsReader(
  store: ArchitectureStore | null,
): PlanningRecords {
  if (!store) return fromEntities([]);
  if (planRowsFresh(store.db)) return fromRows(store.db);
  return fromEntities(readStoreView(store)?.entities() ?? []);
}

// The index lists each document's own entities (the document, its headings
// and types, catalogue entries) then its planning records, document by
// document; the entities named by catalogues and the owners come after
// every document (`indexArchitecture`).
const afterDocuments = new Set([
  "route",
  "command",
  "review",
  "profile",
  "release",
  "owner",
]);

/** Every entity of `index`, in the index's order, with the planning records
 * taken from `records`, where the index places them. The answer is the same
 * whether or not the index still holds planning records. */
export function entitiesInIndexOrder(
  source: FrozenIndex | ArchitectureView,
  records: PlanningRecords,
): Generator<FrozenEntity> {
  return inIndexOrder(source, records, (path) => records.ofDocument(path));
}

/** `entitiesInIndexOrder`, each planning record as the open-work walk reads
 * it (`workOfDocument`). */
export function workInIndexOrder(
  source: FrozenIndex | ArchitectureView,
  records: PlanningRecords,
  /** The planning documents read (by default all); the others are skipped. */
  wanted: (path: string) => boolean = () => true,
  /** A document's work summary, when it is to stand for its records: the
   * document is given as one `SummarizedWork` in their place. */
  summaryOf: (path: string) => WorkSummary | undefined = () => undefined,
): Generator<WorkListing | FrozenEntity | SummarizedWork> {
  return inIndexOrder<WorkListing | SummarizedWork>(source, records, (path) => {
    if (!wanted(path)) return [];
    const summary = summaryOf(path);
    return summary
      ? [{ summarized: path, summary }]
      : records.workOfDocument(path);
  });
}
/** A plan document the open-work walk counts by its summary. */
export interface SummarizedWork {
  summarized: string;
  summary: WorkSummary;
}

/** `entitiesInIndexOrder`, each planning record as its search listing
 * (`searchListingOfDocument`, without its hashes): for a pass that matches
 * a query. */
export function searchListingInIndexOrder(
  source: FrozenIndex | ArchitectureView,
  records: PlanningRecords,
): Generator<Frozen<SearchListing>> {
  return inIndexOrder(source, records, (path) =>
    records.searchListingOfDocument(path),
  );
}

/** What the record browser reads, in the index's order: each planning
 * document as one SQL answer (`RowsBlock`) where its rows give one, else
 * its records (search listings with a query, briefs without). */
export function recordsInIndexOrder(
  source: FrozenIndex | ArchitectureView,
  records: PlanningRecords,
  ask: RecordsAsk,
): Generator<RecordBrief | Frozen<SearchListing> | FrozenEntity | RowsBlock> {
  // Asked before any record is read (it fills temporary tables).
  const blocks = records.searchRows?.(ask);
  return inIndexOrder<RecordBrief | Frozen<SearchListing> | RowsBlock>(
    source,
    records,
    (path) => {
      const block = blocks?.(path);
      if (block) return [block];
      return ask.query
        ? records.searchListingOfDocument(path)
        : records.briefOfDocument(path);
    },
  );
}

/** Each planning document as `blocks` answers it (one SQL answer for all
 * its records, `searchRows`), else its records as search listings; every
 * other entity as it is; in the index's order: a pass that counts and
 * pages without reading every record. */
export function blocksInIndexOrder(
  source: FrozenIndex | ArchitectureView,
  records: PlanningRecords,
  blocks: (path: string) => RowsBlock | undefined,
): Generator<RowsBlock | Frozen<SearchListing> | FrozenEntity> {
  return inIndexOrder<RowsBlock | Frozen<SearchListing>>(
    source,
    records,
    (path) => {
      const block = blocks(path);
      return block ? [block] : records.searchListingOfDocument(path);
    },
  );
}

function* inIndexOrder<T>(
  source: FrozenIndex | ArchitectureView,
  records: PlanningRecords,
  ofDocument: (path: string) => Iterable<T>,
): Generator<T | FrozenEntity> {
  const view = asView(source);
  const order = new Map(view.documents.map((d, i) => [d.path, i]));
  const at = (path: string) => order.get(path) ?? Infinity;
  const plans = records.documents().sort((a, b) => at(a) - at(b));
  let next = 0;
  // Planning records come from `records`: a view that reads its native
  // ones from the store skips them unread.
  for (const entity of view.residentEntities?.() ?? view.entities()) {
    if (entity.planning) continue;
    const before = afterDocuments.has(entity.kind)
      ? Infinity
      : (order.get(entity.document) ?? -1);
    while (next < plans.length && at(plans[next]!) < before)
      yield* ofDocument(plans[next++]!);
    yield entity;
  }
  while (next < plans.length) yield* ofDocument(plans[next++]!);
}

/** The planning records of the revision `index` shows: its own entities
 * while the index holds them (they are already read), else the rows when it
 * is the active revision and they are current. */
export function planningRecordsFor(
  store: ArchitectureStore | null,
  source: FrozenIndex | ArchitectureView,
): PlanningRecords {
  const view = asView(source);
  const rowsCurrent = () =>
    !!store &&
    storeActiveRevisionId(store) === view.id &&
    planRowsFresh(store.db);
  const own = () => fromEntities(view.entities());
  // A view reading its native records from the rows: the rows answer.
  if (view.nativeRows && rowsCurrent())
    return rowsWhileCurrent(store!.db, rowsCurrent, own);
  for (const e of view.entities()) if (e.planning) return own();
  return rowsCurrent() ? rowsWhileCurrent(store!.db, rowsCurrent, own) : own();
}

/** The rows' planning records while `current()` says they reflect the
 * revision asked for, each answer read whole while that holds
 * (`readWhileCurrent`); else those `own()` reads from the revision itself. */
function rowsWhileCurrent(
  db: Database,
  current: () => boolean,
  own: () => PlanningRecords,
): PlanningRecords {
  // The reader is kept once it has answered for the revision: what it
  // reads once (the repeated IDs) is that revision's.
  let rows: PlanningRecords | undefined;
  let fallback: PlanningRecords | undefined;
  const read = <T>(ask: (r: PlanningRecords) => T): T => {
    const found = readWhileCurrent(db, current, () => {
      const reader = rows ?? fromRows(db);
      return { reader, value: ask(reader) };
    });
    if (found) {
      rows = found.value.reader;
      return found.value.value;
    }
    return ask((fallback ??= own()));
  };
  const page = (path: string) => read((r) => [...r.ofDocument(path)]);
  // Each block's answer read while the rows hold, else from the revision's
  // own records, filtered as the browser filters them.
  const guarded = <T>(fromRows: () => T, fromOwn: () => T): T => {
    const found = readWhileCurrent(db, current, fromRows);
    return found ? found.value : fromOwn();
  };
  return {
    searchRows: (ask) => {
      const reader = readWhileCurrent(db, current, () => rows ?? fromRows(db));
      if (!reader) return undefined;
      rows = reader.value;
      // Fills the request's temporary tables: before any guarded read.
      const answer = rows.searchRows?.(ask);
      if (!answer) return undefined;
      return (path) => {
        const block = answer(path);
        if (!block) return undefined;
        const readWhole = () =>
          readBlock(
            path,
            () => (fallback ??= own()).searchListingOfDocument(path),
            ask,
          );
        return {
          document: path,
          tally: () =>
            guarded(
              () => block.tally(),
              () => readWhole().tally(),
            ),
          page: (offset, limit) =>
            guarded(
              () => block.page(offset, limit),
              () => readWhole().page(offset, limit),
            ),
        };
      };
    },
    get: (id) => read((r) => r.get(id)),
    getMany: (ids) => read((r) => r.getMany(ids)),
    byTitle: (title) => read((r) => r.byTitle(title)),
    documents: () => read((r) => r.documents()),
    ofDocument: page,
    searchListingOfDocument: (path) =>
      read((r) => [...r.searchListingOfDocument(path)]),
    briefOfDocument: (path) => read((r) => [...r.briefOfDocument(path)]),
    workOfDocument: (path) => read((r) => [...r.workOfDocument(path)]),
    workSummary: (path) => read((r) => r.workSummary?.(path)),
    workAt: (path, positions) =>
      read((r) => {
        if (r.workAt) return r.workAt(path, positions);
        const wanted = new Set(positions);
        return [...r.workOfDocument(path)]
          .map((work, position): [number, WorkListing] => [position, work])
          .filter(([position]) => wanted.has(position));
      }),
    naming: () => read((r) => [...r.naming()]),
    // A document at a time, each read whole while the rows hold.
    each: function* (kinds) {
      for (const path of read((r) => r.documents()))
        for (const e of page(path))
          if (!kinds?.size || kinds.has(e.kind)) yield e;
    },
  };
}
