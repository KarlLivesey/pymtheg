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
import { ArchitectureConflict } from "./import-merge.js";
import {
  ensurePlanVersionTables,
  hasPlanVersionTables,
} from "./plan-versions-table.js";
import { codeLinkRows } from "./store-records.js";
import { exportRecordedHistory } from "../storage/recorded-history.js";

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

export function exportDesignData(db: Database): DesignData {
  const tables = hasPlanVersionTables(db);
  const recorded = exportRecordedHistory(db);
  const records = recorded.records.filter((r) => designKinds.has(r.kind));
  const ids = new Set(records.map((r) => r.id));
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
    records: records.map((r) => ({ ...r })) as SharedRecord[],
    changes: recorded.changes.filter((c) =>
      c.changes.every((d) => ids.has(d.record)),
    ),
  };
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
    "INSERT OR IGNORE INTO recorded_changes VALUES (?,?,?)",
  );
  for (const c of design.changes)
    putChange.run(c.id, c.sequence, JSON.stringify(c));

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
