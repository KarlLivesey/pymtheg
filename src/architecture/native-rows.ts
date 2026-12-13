// SPDX-License-Identifier: MIT
/**
 * The native plan's records (native-records.ts) read from the planning-record
 * rows (plan-rows.ts): a record, a record's links or a page of records at a
 * time, never every record held at once. The rows reflect one revision, the
 * active one when they are current (`planRowsFresh`); each answer is the one
 * reading that revision's documents gives.
 */
import type { DatabaseSync as Database, StatementSync } from "node:sqlite";
import { planEdges, planVisits } from "./model-documents.js";
import type { NativeRecord, NativeRecords } from "./native-records.js";
import { nativeSql } from "./import-merge.js";
import { exactBody, factsRule, jsonReadable, ownerSql } from "./plan-rows.js";
import type { PlanItem } from "./schema.js";

/** What `read()` reads from `db` while `current()` holds, checked before
 * and after: the store did not change between (`stateOf`), so every
 * statement read the state the check saw. Undefined when `current()` fails;
 * read again when the store changed between, and undefined when it keeps
 * changing. Outside a transaction, `current()` is asked again only once the
 * store has changed since it last held; inside one it is always asked, and
 * what it answers is not kept: a rollback undoes the writes without moving
 * the store's state back. */
export function readWhileCurrent<T>(
  db: Database,
  current: () => boolean,
  read: () => T,
): { value: T } | undefined {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = stateOf(db);
    const open = db.isTransaction;
    if (open || held.get(current) !== before) {
      if (!current()) return undefined;
      if (!open) held.set(current, before);
    }
    const value = read();
    if (stateOf(db) === before) return { value };
  }
  return undefined;
}
/** The state of `db` each check last held in. */
const held = new WeakMap<() => boolean, string>();
const states = new WeakMap<Database, StatementSync>();
/** Where `db` stands: SQLite's `data_version` (moved by another
 * connection's commit) and this connection's `total_changes()` (moved by
 * its own writes). Equal values mean nothing was written between. */
export function stateOf(db: Database): string {
  let statement = states.get(db);
  if (!statement)
    states.set(
      db,
      (statement = db.prepare(
        "SELECT (SELECT data_version FROM pragma_data_version) AS version, total_changes() AS changes",
      )),
    );
  const row = statement.get()!;
  return `${String(row.version)} ${String(row.changes)}`;
}

/** `rows` (read from `db`) while `current()` says they still reflect their
 * revision, else the records `own()` reads from that revision's own
 * documents. Each answer is read whole while the check holds
 * (`readWhileCurrent`). */
export function whileCurrent(
  db: Database,
  current: () => boolean,
  rows: NativeRecords,
  own: () => NativeRecords,
): NativeRecords {
  const read = <T>(fromRows: () => T, fromOwn: () => T): T => {
    const found = readWhileCurrent(db, current, fromRows);
    return found ? found.value : fromOwn();
  };
  return {
    paths: rows.paths,
    ofDocument: (path) =>
      read(
        () => [...rows.ofDocument(path)],
        () => own().ofDocument(path),
      ),
    withId: (id) =>
      read(
        () => rows.withId(id),
        () => own().withId(id),
      ),
    withIds: (ids) =>
      read(
        () => rows.withIds(ids),
        () => own().withIds(ids),
      ),
    counts: (ids) =>
      read(
        () => rows.counts(ids),
        () => own().counts(ids),
      ),
    withLongId: (bytes) =>
      read(
        () => rows.withLongId(bytes),
        () => own().withLongId(bytes),
      ),
    planFacts: (path) =>
      read(
        () => rows.planFacts(path),
        () => own().planFacts(path),
      ),
    inDocument: (path, ids) =>
      read(
        () => rows.inDocument(path, ids),
        () => own().inDocument(path, ids),
      ),
    withTitle: (title) =>
      read(
        () => rows.withTitle(title),
        () => own().withTitle(title),
      ),
    repeated: () =>
      read(
        () => [...rows.repeated()],
        () => own().repeated(),
      ),
    owners: () =>
      read(
        () => [...rows.owners()],
        () => own().owners(),
      ),
    count: () =>
      read(
        () => rows.count(),
        () => own().count(),
      ),
    kindsOf: (path) =>
      read(
        () => rows.kindsOf(path),
        () => own().kindsOf(path),
      ),
    edgeCount: () =>
      read(
        () => rows.edgeCount(),
        () => own().edgeCount(),
      ),
    visits: () =>
      read(
        () => rows.visits(),
        () => own().visits(),
      ),
    linkedTargets: (ids) =>
      read(
        () => rows.linkedTargets(ids),
        () => own().linkedTargets(ids),
      ),
    linksInto: (target) =>
      read(
        () => rows.linksInto(target),
        () => own().linksInto(target),
      ),
    linkingOutside: (path, known, conflicted) =>
      read(
        () => rows.linkingOutside(path, known, conflicted),
        () => own().linkingOutside(path, known, conflicted),
      ),
    withTargetPrefix: (prefix) =>
      read(
        () => rows.withTargetPrefix(prefix),
        () => own().withTargetPrefix(prefix),
      ),
  };
}

/** Each plan document's owners by its text's hash (`plan_documents`): they
 * follow from its text alone, so a save, which reads the owners of a whole
 * plan, reads again only those of the documents it changed. At most
 * `ownersKept` owner names are kept, the earliest read let go first. */
const ownersByHash = new Map<string, readonly string[]>();
const ownersKept = 65536;
let ownersHeld = 0;
const keepOwners = (hash: string, owners: readonly string[]) => {
  if (ownersByHash.has(hash) || owners.length > ownersKept) return;
  ownersByHash.set(hash, owners);
  ownersHeld += owners.length;
  for (const [oldest, list] of ownersByHash) {
    if (ownersHeld <= ownersKept) break;
    ownersByHash.delete(oldest);
    ownersHeld -= list.length;
  }
};
/** For a test: called before a document's owners are read from the rows. */
export const ownersReadHooks = {
  beforeRead: (() => {}) as (path: string) => void,
};

/** The rows of the native documents `paths` (a revision's native plan, in
 * index order). */
export function nativeRecordsOfRows(
  db: Database,
  paths: readonly string[],
): NativeRecords {
  const native = nativeSql(paths, "document");
  const order = new Map(paths.map((path, i) => [path, i]));
  const rowOf = (r: Record<string, unknown>): NativeRecord => ({
    path: String(r.document),
    position: Number(r.position),
    item: JSON.parse(String(r.body)) as PlanItem,
  });
  const select = (where: string) =>
    db.prepare(
      `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records WHERE ${where} AND ${native} ORDER BY document, position`,
    );
  const byLength = select("length(CAST(id AS BLOB)) > ?");
  // Facts kept under another rule are not this version's: none. A store an
  // earlier version wrote, opened only to read, has no table for them yet:
  // none either.
  let facts: StatementSync | null | undefined;
  const factsOf = (path: string) => {
    facts ??= db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_documents'")
      .get()
      ? db.prepare(
          "SELECT hash, exact_numbers FROM plan_documents WHERE document = ? AND rule = ?",
        )
      : null;
    return facts?.get(path, factsRule);
  };
  // A document's owners, each with the hash of the text its rows hold (none
  // in a store without the facts table).
  let ownersStatement: StatementSync | undefined;
  const ownersOf = (path: string) => {
    ownersStatement ??= db.prepare(
      db
        .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_documents'")
        .get()
        ? `SELECT (SELECT hash FROM plan_documents WHERE document = :path AND rule = '${factsRule}') AS hash, ${ownerSql(db, "plan_records")} AS owner FROM plan_records WHERE document = :path GROUP BY 2`
        : `SELECT NULL AS hash, ${ownerSql(db, "plan_records")} AS owner FROM plan_records WHERE document = :path GROUP BY 2`,
    );
    return ownersStatement.all({ path });
  };
  const byId = select("id = ?"),
    byTitle = select("title = ?"),
    byParent = select("parent = ?");
  const inDocument = db.prepare(
    `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY position`,
  );
  // Driven by the IDs asked (`CROSS JOIN`), each found by the ID index; the
  // native documents only filter (`+`), so one ID is not looked up once
  // per page.
  const asked = "(SELECT DISTINCT value FROM json_each(?)) AS asked",
    nativeOnly = nativeSql(paths, "+plan_records.document");
  const byIds = db.prepare(
    `SELECT plan_records.id, document, position, ${exactBody("plan_records")} AS body FROM ${asked} CROSS JOIN plan_records ON plan_records.id = asked.value WHERE ${nativeOnly} ORDER BY document, position`,
  );
  const ofDocument = db.prepare(
    `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ? ORDER BY position`,
  );
  // A target that may not resolve: not known, and not a native record's ID
  // unless conflicted. One holding U+FFFD is always given: a lone surrogate
  // is stored so, and then compares otherwise than JavaScript compares it.
  // A native ID is looked up by its index alone (`+`): its document is only
  // checked.
  const outside = (target: string) =>
    `(instr(${target}, char(65533)) > 0 OR (${target} NOT IN (SELECT value FROM json_each(:known)) AND (substr(${target}, 1, 5) <> 'plan:' OR ${target} IN (SELECT value FROM json_each(:conflicted)) OR NOT EXISTS (SELECT 1 FROM plan_records AS p WHERE p.id = substr(${target}, 6) AND ${nativeSql(paths, "+p.document")}))))`;
  // Driven by the indexes: each of the document's parents judged once, the
  // records under one that may not resolve found from it (not every record
  // checked against those), its links by their own rows, then the records
  // they belong to.
  const linkingOutside = db.prepare(
    `SELECT r.document, r.position, ${exactBody("r")} AS body FROM plan_records AS r WHERE r.document = :path AND r.position IN (` +
      `SELECT q.position FROM (SELECT DISTINCT parent FROM plan_records WHERE document = :path AND parent IS NOT NULL) AS d CROSS JOIN plan_records AS q ON q.document = :path AND q.parent = d.parent WHERE ${outside("d.parent")} ` +
      `UNION SELECT l.position FROM plan_record_links AS l WHERE l.document = :path AND ${outside("l.target")}) ORDER BY r.position`,
  );

  // Probe the two target indexes in one statement. Only fetch bodies
  // for targets with incoming plan edges, one target at a time.
  let linkedTargets: StatementSync | undefined;
  const linksInto = db.prepare(
    `SELECT l.ordinal, r.document, r.position, ${exactBody("r")} AS body FROM plan_record_links AS l JOIN plan_records AS r ON r.document = l.document AND r.position = l.position WHERE l.target = ? AND ${nativeSql(paths, "l.document")}`,
  );
  // The records with a link or parent whose target starts with a prefix,
  // found by the target indexes (`GLOB` with the prefix's special
  // characters bracketed), checked exactly once read.
  const withTarget = db.prepare(
    `SELECT r.document, r.position, ${exactBody("r")} AS body FROM plan_records AS r WHERE ${nativeSql(paths, "r.document")} AND ((r.document, r.position) IN (SELECT l.document, l.position FROM plan_record_links AS l WHERE l.target GLOB ?) OR r.parent GLOB ?)`,
  );
  const count = (sql: string) => Number(db.prepare(sql).get()?.n ?? 0);
  // A document's kinds, each where it first appears.
  const kindsOf = db.prepare(
    "SELECT kind, count(*) AS n FROM plan_records WHERE document = ? GROUP BY kind ORDER BY min(position)",
  );
  const counts = db.prepare(
    `SELECT plan_records.id, count(*) AS n FROM ${asked} CROSS JOIN plan_records ON plan_records.id = asked.value WHERE ${nativeOnly} GROUP BY plan_records.id`,
  );
  const countOne = db.prepare(
    `SELECT count(*) AS n FROM plan_records WHERE id = ? AND ${native}`,
  );
  const inDocumentOne = db.prepare(
    `SELECT document, position, ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ? AND id = ? ORDER BY position`,
  );
  return {
    paths,
    ofDocument: function* (path) {
      for (const r of ofDocument.iterate(path)) yield rowOf(r);
    },
    withId: (id) => byId.all(id).map(rowOf),
    withIds: (ids) => {
      const found = new Map<string, NativeRecord[]>();
      const readable = ids.filter(jsonReadable);
      if (readable.length)
        for (const r of byIds.all(JSON.stringify(readable))) {
          const list = found.get(String(r.id));
          if (list) list.push(rowOf(r));
          else found.set(String(r.id), [rowOf(r)]);
        }
      for (const id of ids)
        if (!jsonReadable(id)) {
          const list = byId.all(id).map(rowOf);
          if (list.length) found.set(id, list);
        }
      return found;
    },
    planFacts: (path) => {
      const row = factsOf(path);
      return row
        ? { hash: String(row.hash), exactNumbers: Number(row.exact_numbers) }
        : undefined;
    },
    withLongId: (bytes) => byLength.all(bytes).map(rowOf),
    inDocument: (path, ids) => {
      const readable = ids.filter(jsonReadable);
      const rows = [
        ...(readable.length
          ? inDocument.all(path, JSON.stringify(readable))
          : []),
        ...[...new Set(ids.filter((id) => !jsonReadable(id)))].flatMap((id) =>
          inDocumentOne.all(path, id),
        ),
      ];
      return rows.map(rowOf).sort((a, b) => a.position - b.position);
    },
    counts: (ids) => {
      const readable = ids.filter(jsonReadable);
      const found = new Map(
        readable.length
          ? counts
              .all(JSON.stringify(readable))
              .map((r) => [String(r.id), Number(r.n)] as const)
          : [],
      );
      for (const id of ids)
        if (!jsonReadable(id)) {
          const n = Number(countOne.get(id)?.n ?? 0);
          if (n) found.set(id, n);
        }
      return found;
    },
    withTitle: (title) => byTitle.all(title).map(rowOf),
    // An ID the native documents repeat is repeated among all the rows:
    // those, found by the ID index alone, are the only ones counted in the
    // native documents.
    repeated: () =>
      db
        .prepare(
          `SELECT id FROM plan_records WHERE id IN (SELECT id FROM plan_records GROUP BY id HAVING count(*) > 1) AND ${native} GROUP BY id HAVING count(*) > 1`,
        )
        .all()
        .map((r) => String(r.id)),
    // A document at a time, each known by its text's hash read once.
    owners: () => {
      const found = new Set<string>();
      for (const path of paths) {
        const hash = factsOf(path)?.hash;
        let owners =
          hash === undefined ? undefined : ownersByHash.get(String(hash));
        if (!owners) {
          ownersReadHooks.beforeRead(path);
          // Its hash and owners read by one statement, so of one state of
          // the store: kept only under the hash of the text they come from.
          const rows = ownersOf(path);
          owners = rows.map((r) => String(r.owner));
          const read = rows[0]?.hash;
          if (read !== undefined && read !== null)
            keepOwners(String(read), owners);
        }
        for (const owner of owners) found.add(owner);
      }
      return found;
    },
    count: () =>
      count(`SELECT count(*) AS n FROM plan_records WHERE ${native}`),
    kindsOf: (path) =>
      kindsOf
        .all(path)
        .map((r) => ({ kind: String(r.kind), count: Number(r.n) })),
    // A record's edges are its links and, when it has one, its parent.
    edgeCount: () =>
      count(`SELECT count(*) AS n FROM plan_record_links WHERE ${native}`) +
      count(
        `SELECT count(*) AS n FROM plan_records WHERE ${native} AND parent IS NOT NULL AND parent <> ''`,
      ),
    // A document's total kept with its facts (`plan_visits`), while they
    // are its text's under this release's rule; else its records counted
    // one at a time.
    visits: () => {
      const kept = db
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'plan_visits'",
        )
        .get()
        ? db.prepare(
            "SELECT v.visits FROM plan_visits AS v JOIN plan_documents AS f ON f.document = v.document AND f.hash = v.hash AND f.rule = ? WHERE v.document = ?",
          )
        : null;
      const bodies = db.prepare(
        `SELECT ${exactBody("plan_records")} AS body FROM plan_records WHERE document = ?`,
      );
      let visits = 0;
      for (const path of paths) {
        const total = kept?.get(factsRule, path)?.visits;
        if (total !== undefined && total !== null) {
          visits += Number(total);
          continue;
        }
        for (const r of bodies.iterate(path))
          visits += planVisits(JSON.parse(String(r.body)) as PlanItem);
      }
      return visits;
    },
    withTargetPrefix: (prefix) => {
      const glob = prefix.replace(/[*?[]/g, (c) => `[${c}]`) + "*";
      // A prefix SQLite would store otherwise (a lone surrogate) is matched
      // against every record, read a document at a time.
      const candidates = jsonReadable(prefix)
        ? withTarget.all(glob, glob).map(rowOf)
        : paths.flatMap((path) => ofDocument.all(path).map(rowOf));
      return candidates
        .filter((r) =>
          planEdges(r.item, r.path, r.position).some((e) =>
            e.to.startsWith(prefix),
          ),
        )
        .sort(
          (a, b) =>
            order.get(a.path)! - order.get(b.path)! || a.position - b.position,
        );
    },
    linkingOutside: (path, known, conflicted) =>
      linkingOutside
        .all({
          path,
          known: JSON.stringify(known),
          conflicted: JSON.stringify(conflicted),
        })
        .map(rowOf),
    linkedTargets: (ids) => {
      // Leave IDs SQLite might decode differently to the single lookup.
      if (ids.some((id) => !jsonReadable(id) || id.includes("\0")))
        return new Set(ids);
      linkedTargets ??= db.prepare(
        `SELECT value FROM json_each(?) AS asked
         WHERE EXISTS (SELECT 1 FROM plan_record_links WHERE target = asked.value AND ${nativeSql(paths, "+document")})
            OR EXISTS (SELECT 1 FROM plan_records WHERE parent = asked.value AND ${nativeOnly})`,
      );
      return new Set(
        linkedTargets.all(JSON.stringify(ids)).map((r) => String(r.value)),
      );
    },
    linksInto: (target) => {
      const found = [
        ...linksInto.all(target).map((r) => ({
          record: rowOf(r),
          edge: Number(r.ordinal),
        })),
        ...byParent.all(target).map((r) => {
          const record = rowOf(r);
          // The parent edge follows the record's links (`planEdges`).
          return {
            record,
            edge:
              planEdges(record.item, record.path, record.position).length - 1,
          };
        }),
      ];
      return found.sort(
        (a, b) =>
          order.get(a.record.path)! - order.get(b.record.path)! ||
          a.record.position - b.record.position ||
          a.edge - b.edge,
      );
    },
  };
}
