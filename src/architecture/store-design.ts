// SPDX-License-Identifier: MIT
/** Design data in history archives: plan versions with their entries, code
 * links, and the recorded changes of both, read and merged as stored rows.
 *
 * A merge adds what the store lacks. Where both sides hold a fact (a version
 * with its entries, a link, a record identity) differently, the recorded
 * changes decide: the side holding changes to it that the other lacks is
 * newer and its state is kept. When both sides changed it, or neither
 * history explains the difference, the whole import is refused, so nothing
 * is dropped or overwritten silently. Callers run both inside their own
 * transaction. */
import type { DatabaseSync as Database } from "node:sqlite";
import type { DesignData } from "./history.js";
import { hash as contentHash } from "../shared/identity.js";
import { ArchitectureConflict, nativePlanPath } from "./import-merge.js";
import {
  ensurePlanVersionTables,
  hasPlanVersionTables,
} from "./plan-versions-table.js";
import { blobText } from "./store-blobs.js";
import { storedVersion } from "./store-accounting.js";
import { codeLinkRows } from "./store-records.js";
import {
  compareRecordedChanges,
  hasChangeFacts,
  recordedChangeText,
  recordedRecords,
  type RecordedChange,
} from "../storage/recorded-history.js";

type Version = DesignData["planVersions"][number];
type Entry = DesignData["planVersionEntries"][number];
type SharedRecord = DesignData["records"][number];
type Row = Record<string, unknown>;

const designKinds = new Set(["code-link", "plan-version"]);
const nullableText = (value: unknown) =>
  typeof value === "string" ? value : null;
const toVersion = (r: Row): Version => ({
  id: String(r.id),
  title: String(r.title),
  note: String(r.note),
  status: r.status === "finished" ? "finished" : "open",
  startedFrom: String(r.started_from),
});
const toEntry = (r: Row): Entry => ({
  version: String(r.version),
  item: String(r.item),
  position: Number(r.position),
  group: String(r.grp),
  state: String(r.state) as Entry["state"],
  reason: nullableText(r.reason),
  baseline: nullableText(r.baseline),
  links: nullableText(r.links),
});

/** The design data without its recorded changes: plan versions and their
 * entries, code links, and their record identities, read without the rest
 * of the store's history. */
export function exportDesignRows(db: Database): Omit<DesignData, "changes"> {
  const tables = hasPlanVersionTables(db);
  const history = db
    .prepare("SELECT 1 FROM sqlite_master WHERE name='recorded_changes'")
    .get();
  return {
    planVersions: tables
      ? db
          .prepare("SELECT * FROM plan_versions ORDER BY ordinal")
          .all()
          .map(toVersion)
      : [],
    planVersionEntries: tables
      ? db
          .prepare(
            "SELECT e.* FROM plan_version_entries e JOIN plan_versions v ON v.id = e.version ORDER BY v.ordinal, e.position, e.item",
          )
          .all()
          .map(toEntry)
      : [],
    codeLinks: codeLinkRows(db),
    records: history
      ? recordedRecords(db, [...designKinds]).map(
          (r) => ({ ...r }) as SharedRecord,
        )
      : [],
  };
}

/** `exportDesignRows` of only the plan versions `versions`, the version
 * entries `entries` (by version and item) and every entry of the versions
 * `whole`, and the code links `links`, by ID, with the record identities
 * their files name. */
export function exportDesignRowsOf(
  db: Database,
  versions: ReadonlySet<string>,
  links: ReadonlySet<string>,
  entries: readonly (readonly [string, string])[],
  whole: ReadonlySet<string> = new Set(),
): Omit<DesignData, "changes"> {
  const rows = (sql: string, ids: ReadonlySet<string>) =>
    ids.size ? db.prepare(sql).all(JSON.stringify([...ids])) : [];
  const among = "IN (SELECT value FROM json_each(?))";
  const tables = hasPlanVersionTables(db),
    linked = db
      .prepare("SELECT name FROM sqlite_master WHERE name='code_links'")
      .get();
  return {
    planVersions: tables
      ? rows(
          `SELECT * FROM plan_versions WHERE id ${among} ORDER BY ordinal`,
          versions,
        ).map(toVersion)
      : [],
    planVersionEntries:
      tables && (entries.length || whole.size)
        ? db
            .prepare(
              "SELECT e.* FROM plan_version_entries e JOIN plan_versions v ON v.id = e.version WHERE (e.version, e.item) IN (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)) OR e.version IN (SELECT value FROM json_each(?)) ORDER BY v.ordinal, e.position, e.item",
            )
            .all(JSON.stringify(entries), JSON.stringify([...whole]))
            .map(toEntry)
        : [],
    codeLinks: linked
      ? rows(
          `SELECT id,key,body,removed FROM code_links WHERE id ${among} ORDER BY rowid`,
          links,
        ).map((row) => ({
          id: String(row.id),
          key: String(row.key),
          body: String(row.body),
          removed: Number(row.removed) === 1,
        }))
      : [],
    records: db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='recorded_changes'")
      .get()
      ? recordedRecords(db, [...designKinds])
          .filter((r) =>
            r.kind === "plan-version" ? versions.has(r.key) : links.has(r.id),
          )
          .map((r) => ({ ...r }) as SharedRecord)
      : [],
  };
}

/** Whether a recorded change is the design data's: every record it changes
 * is a design record (`ids`). */
export const designChange = (
  change: DesignData["changes"][number],
  ids: ReadonlySet<string>,
) => change.changes.every((d) => ids.has(d.record));

export function exportDesignData(db: Database): DesignData {
  const rows = exportDesignRows(db);
  const ids = new Set(rows.records.map((r) => r.id));
  return { ...rows, changes: designChanges(db, ids) };
}

/** Which recorded changes may be design changes (`designChange`), given
 * the design record IDs as a JSON array: a change whose first record is not
 * one is none, and is not read. A change without those facts (its text not
 * JSON, or an older store read before its upgrade) is read and decided as
 * any other. */
const mayBeDesignChange = (facts: boolean) =>
  facts
    ? "CASE WHEN change_count IS NULL THEN 1 ELSE change_count = 0 OR first_record IN (SELECT value FROM json_each(?)) END"
    : "CASE WHEN json_valid(body) THEN json_array_length(body, '$.changes') = 0 OR json_extract(body, '$.changes[0].record') IN (SELECT value FROM json_each(?)) ELSE 1 END";

/** The recorded changes that are the design data's (`designChange`), in
 * order. Only those that may be are read into memory: a commit of a whole
 * design's index is one change of every record, many megabytes. */
function designChanges(
  db: Database,
  ids: ReadonlySet<string>,
): DesignData["changes"] {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name='recorded_changes'")
      .get()
  )
    return [];
  // Each read whole: a long change's text is kept in parts.
  return db
    .prepare(
      `SELECT id FROM recorded_changes WHERE ${mayBeDesignChange(hasChangeFacts(db))}`,
    )
    .all(JSON.stringify([...ids]))
    .map(
      (row) =>
        JSON.parse(recordedChangeText(db, String(row.id))!) as RecordedChange,
    )
    .filter((c) => designChange(c, ids))
    .sort(compareRecordedChanges);
}

const conflict = (what: string) =>
  new ArchitectureConflict(
    `${what} was changed differently in this project and in the history archive. Neither history was changed.`,
  );
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Recorded change IDs touching one record. */
const touching = (data: DesignData, record: string) =>
  new Set(
    data.changes
      .filter((c) => c.changes.some((d) => d.record === record))
      .map((c) => c.id),
  );
/** Whether `from` holds changes to the record that `other` lacks. */
function extra(from: DesignData, other: DesignData, record: string) {
  const known = touching(other, record);
  return [...touching(from, record)].some((id) => !known.has(id));
}
/** Identities the record replaced, following `previous`. */
function ancestors(data: DesignData, record: string) {
  const byId = new Map(data.records.map((r) => [r.id, r]));
  const seen = new Set<string>();
  for (let r = byId.get(record)?.previous; r && !seen.has(r); )
    r = (seen.add(r), byId.get(r)?.previous);
  return seen;
}

export function mergeDesignData(db: Database, design: DesignData) {
  const current = exportDesignData(db);
  /** Which side's differing state of one record is newer; refuses divergence. */
  const newer = (record: string | undefined, what: string) => {
    if (record === undefined) throw conflict(what);
    const archiveOnly = extra(design, current, record),
      currentOnly = extra(current, design, record);
    if (archiveOnly === currentOnly) throw conflict(what);
    return archiveOnly ? "archive" : "current";
  };
  const identityOf = (data: DesignData, kind: string, key: string) =>
    data.records.find(
      (r) =>
        r.kind === kind &&
        r.key === key &&
        !data.records.some((o) => o.previous === r.id),
    );

  // Record identities: the current identity of each kind and key.
  const putIdentity = db.prepare(
    "INSERT INTO shared_record_ids VALUES (?,?,?,?) ON CONFLICT(kind,key) DO UPDATE SET id=excluded.id,hash=excluded.hash",
  );
  for (const record of design.records) {
    if (identityOf(design, record.kind, record.key) !== record) continue;
    const held = identityOf(current, record.kind, record.key);
    const what = `The recorded ${record.kind} ${record.key}`;
    let take: boolean;
    if (!held) take = true;
    else if (held.id === record.id)
      take = held.hash !== record.hash && newer(record.id, what) === "archive";
    else if (ancestors(design, record.id).has(held.id)) {
      // The archive replaced the identity this project holds.
      if (extra(current, design, held.id)) throw conflict(what);
      take = true;
    } else if (ancestors(current, held.id).has(record.id)) {
      if (extra(design, current, record.id)) throw conflict(what);
      take = false;
    } else throw conflict(what);
    if (take) putIdentity.run(record.kind, record.key, record.id, record.hash);
  }
  const putLineage = db.prepare(
    "INSERT OR IGNORE INTO shared_record_lineage VALUES (?,?,?,?)",
  );
  for (const record of design.records)
    if (record.previous !== undefined) {
      const before = design.records.find((r) => r.id === record.previous)!;
      putLineage.run(before.id, before.kind, before.key, null);
      putLineage.run(record.id, record.kind, record.key, record.previous);
    }

  // Code links: the row ID is the link's record identity.
  const links = new Map(current.codeLinks.map((l) => [l.id, l]));
  const putLink = db.prepare(
    "INSERT INTO code_links (id, key, body, removed) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET key=excluded.key,body=excluded.body,removed=excluded.removed",
  );
  for (const link of design.codeLinks) {
    const held = links.get(link.id);
    if (
      !held ||
      (!same(held, link) &&
        newer(link.id, `Code link ${link.id}`) === "archive")
    )
      putLink.run(link.id, link.key, link.body, link.removed ? 1 : 0);
  }

  // Plan versions with their entries (tables are created on first use).
  const versions = new Map(current.planVersions.map((v) => [v.id, v]));
  const entriesOf = (data: DesignData, id: string) =>
    data.planVersionEntries.filter((e) => e.version === id);
  if (design.planVersions.length) ensurePlanVersionTables(db);
  const putEntry = design.planVersions.length
    ? db.prepare(
        "INSERT INTO plan_version_entries (version, item, position, grp, state, reason, baseline, links) VALUES (?,?,?,?,?,?,?,?)",
      )
    : undefined;
  for (const version of design.planVersions) {
    const held = versions.get(version.id);
    const what = `Plan version ${version.id}`;
    if (held) {
      if (
        same(held, version) &&
        same(entriesOf(current, version.id), entriesOf(design, version.id))
      )
        continue;
      const record = identityOf(design, "plan-version", version.id)?.id;
      if (record !== identityOf(current, "plan-version", version.id)?.id)
        throw conflict(what);
      if (newer(record, what) === "current") continue;
      db.prepare(
        "UPDATE plan_versions SET title=?, note=?, status=?, started_from=? WHERE id=?",
      ).run(
        version.title,
        version.note,
        version.status,
        version.startedFrom,
        version.id,
      );
      db.prepare("DELETE FROM plan_version_entries WHERE version=?").run(
        version.id,
      );
    } else
      db.prepare(
        "INSERT INTO plan_versions (id, title, note, status, started_from) VALUES (?,?,?,?,?)",
      ).run(
        version.id,
        version.title,
        version.note,
        version.status,
        version.startedFrom,
      );
    for (const e of entriesOf(design, version.id))
      putEntry!.run(
        e.version,
        e.item,
        e.position,
        e.group,
        e.state,
        e.reason,
        e.baseline,
        e.links,
      );
  }

  const putChange = db.prepare(
    "INSERT OR IGNORE INTO recorded_changes VALUES (?,?,?,?,?,0)",
  );
  for (const c of design.changes)
    putChange.run(
      c.id,
      c.sequence,
      JSON.stringify(c),
      c.changes.length,
      c.changes[0]?.record ?? null,
    );

  // What both sides added independently must still hold together.
  const merged = exportDesignData(db);
  if (merged.planVersions.filter((v) => v.status === "open").length > 1)
    throw conflict("The open plan version");
  const active = merged.codeLinks.filter((l) => !l.removed).map((l) => l.key);
  if (new Set(active).size !== active.length)
    throw conflict("A code link for one record and symbol");
  return {
    planVersions: merged.planVersions.length - current.planVersions.length,
    codeLinks: merged.codeLinks.length - current.codeLinks.length,
    recordedChanges: merged.changes.length - current.changes.length,
  };
}

/** Replaces the store's design data with `design` (the committed text is
 * newer): design rows, their record identities, lineage and recorded
 * changes go, and `design` is merged into the emptied tables. */
export function replaceDesignData(db: Database, design: DesignData) {
  const current = exportDesignData(db);
  const kinds = [...designKinds];
  const marks = kinds.map(() => "?").join(",");
  if (hasPlanVersionTables(db))
    db.exec("DELETE FROM plan_version_entries; DELETE FROM plan_versions;");
  db.exec("DELETE FROM code_links");
  db.prepare(`DELETE FROM shared_record_ids WHERE kind IN (${marks})`).run(
    ...kinds,
  );
  db.prepare(`DELETE FROM shared_record_lineage WHERE kind IN (${marks})`).run(
    ...kinds,
  );
  const dropChange = db.prepare("DELETE FROM recorded_changes WHERE id=?");
  for (const change of current.changes) dropChange.run(change.id);
  mergeDesignData(db, design);
}

/** JSON with object keys sorted, so two orderings of one value compare equal. */
const sortedJson = (value: unknown): string =>
  JSON.stringify(value, (_, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : v,
  );

/** Whether every fact in `folder` is one this store has held: its recorded
 * changes, links and versions, its document texts, and each planning
 * record as some stored checkpoint had it. Such a folder is an older state
 * of this store's own design, not someone else's work. */
export function heldBefore(
  db: Database,
  folder: { documents: { path: string; text: string }[]; design: DesignData },
) {
  const held = exportDesignData(db);
  const has = <T>(rows: T[], key: (row: T) => string) => {
    const keys = new Set(rows.map(key));
    return (row: T) => keys.has(key(row));
  };
  const knownChange = has(held.changes, (c) => c.id),
    knownLink = has(held.codeLinks, (l) => l.id),
    knownVersion = has(held.planVersions, (v) => v.id);
  if (
    !folder.design.changes.every(knownChange) ||
    !folder.design.codeLinks.every(knownLink) ||
    !folder.design.planVersions.every(knownVersion)
  )
    return false;
  const blob = db.prepare("SELECT 1 FROM blobs WHERE hash=?");
  const plan = folder.documents.find((d) => d.path === nativePlanPath);
  if (
    folder.documents.some((d) => d !== plan && !blob.get(contentHash(d.text)))
  )
    return false;
  if (!plan) return true;
  // Every record as some stored plan had it, one stored plan at a time.
  const seen = new Set<string>();
  for (const row of db
    .prepare("SELECT DISTINCT hash FROM documents WHERE path=?")
    .iterate(nativePlanPath)) {
    try {
      const stored = JSON.parse(
        blobText(db, storedVersion(db, 7), String(row.hash)) ?? "",
      ) as { items?: unknown[] };
      for (const item of stored.items ?? [])
        seen.add(contentHash(sortedJson(item)));
    } catch {
      // A stored plan that does not parse holds no records to compare.
    }
  }
  const items = (JSON.parse(plan.text) as { items: unknown[] }).items;
  return items.every((item) => seen.has(contentHash(sortedJson(item))));
}
