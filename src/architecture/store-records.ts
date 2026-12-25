// SPDX-License-Identifier: MIT
/** Shared records beside checkpoints: the active pointer, the recovery draft and code links. */
import { beforeDesignCommit } from "./design-look.js";
import { beginImmediate, rolledBack } from "../storage/write-lock.js";
import type { DatabaseSync as Database } from "node:sqlite";
import { sharedProjectPath } from "../storage/paths.js";
import {
  recordChange,
  type RecordedHistory,
} from "../storage/recorded-history.js";
import {
  architectureDraftSchema,
  architectureDraftViewSchema,
  draftTooLarge,
  draftWithinLimit,
} from "./draft.js";
import { ArchitectureConflict } from "./import-merge.js";

export function activeRevisionId(db: Database): string | null {
  const active = db
    .prepare("SELECT value FROM meta WHERE key='active'")
    .get()?.value;
  return typeof active === "string" ? active : null;
}

/** The draft slot of a session that names none: the one slot every tab
 * shared before drafts were kept per tab, and where a history import puts
 * its draft. */
export const sharedDraftKey = "active";
const hasDraftTable = (db: Database) =>
  !!db
    .prepare("SELECT name FROM sqlite_master WHERE name='authoring_draft'")
    .get();

/** The recovery draft of one session (a Studio tab), by its key. */
export function readDraft(db: Database, key = sharedDraftKey) {
  if (!hasDraftTable(db)) return { version: 0, draft: null };
  const row = db
    .prepare("SELECT version,json FROM authoring_draft WHERE key=?")
    .get(key);
  return architectureDraftViewSchema.parse(
    row
      ? {
          version: row.version,
          draft: row.json ? (JSON.parse(String(row.json)) as unknown) : null,
        }
      : { version: 0, draft: null },
  );
}

/** A draft another session left (another tab, open or since closed), which
 * `key`'s session may take over; the first by key, or null. */
export function otherDraft(
  db: Database,
  key: string,
  /** Which draft to give first (one whose Studio stopped): the first by key
   * that passes, else the first by key. */
  prefer: (writer: DraftWriter | null) => boolean = () => false,
) {
  if (!hasDraftTable(db)) return null;
  let first: ReturnType<typeof otherDraftAt> = null;
  for (const row of db
    .prepare(
      "SELECT key FROM authoring_draft WHERE key<>? AND json IS NOT NULL AND json<>'null' ORDER BY key",
    )
    .iterate(key)) {
    const found = otherDraftAt(db, String(row.key));
    if (found && prefer(found.writer ?? null)) return found;
    first ??= found;
  }
  return first;
}
function otherDraftAt(db: Database, tab: string) {
  const other = readDraft(db, tab),
    writer = draftWriter(db, tab);
  return other.draft ? { tab, ...other, ...(writer ? { writer } : {}) } : null;
}

/** Records `writer` as the Studio keeping session `key`'s draft (a tab
 * reloaded after its Studio restarted), its draft and version unchanged. */
export function claimDraft(
  db: Database,
  key: string,
  writer: DraftWriter,
  /** The version the session read: the claim moves it on, so another
   * session's take-over planned on that read is refused. */
  version: number,
): number | null {
  beginImmediate(db);
  try {
    const claimed = db
      .prepare(
        "UPDATE authoring_draft SET version=version+1 WHERE key=? AND version=? AND json IS NOT NULL AND json<>'null'",
      )
      .run(key, version).changes;
    if (!claimed) {
      db.exec("COMMIT");
      return null;
    }
    db.exec(writerTable);
    db.prepare(
      "INSERT INTO authoring_draft_writer VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET pid=excluded.pid,instance=excluded.instance",
    ).run(key, writer.pid, writer.instance);
    db.exec("COMMIT");
    return version + 1;
  } catch (error) {
    throw rolledBack(db, error);
  }
}

/** The Studio that last wrote a session's draft: its process and the
 * Studio instance in it. Drafts from before this was kept have none. */
export interface DraftWriter {
  pid: number;
  instance: string;
}
const writerTable =
  "CREATE TABLE IF NOT EXISTS authoring_draft_writer (key TEXT PRIMARY KEY,pid INTEGER NOT NULL,instance TEXT NOT NULL)";
export function draftWriter(db: Database, key: string): DraftWriter | null {
  if (
    !db
      .prepare(
        "SELECT name FROM sqlite_master WHERE name='authoring_draft_writer'",
      )
      .get()
  )
    return null;
  const row = db
    .prepare("SELECT pid,instance FROM authoring_draft_writer WHERE key=?")
    .get(key);
  return row ? { pid: Number(row.pid), instance: String(row.instance) } : null;
}

/** The draft a history export carries: the shared slot's, or else any
 * session's. */
export function exportedDraft(db: Database) {
  return readDraft(db).draft ?? otherDraft(db, sharedDraftKey)?.draft ?? null;
}

const changedElsewhere =
  "An architecture draft was changed in another session. Your local text is preserved; reload to review the other draft before replacing it.";

function putDraft(
  db: Database,
  recorded: RecordedHistory,
  key: string,
  version: number,
  before: unknown,
  text: string,
  draft: unknown,
  writer: DraftWriter | undefined,
) {
  db.prepare(
    "INSERT INTO authoring_draft VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET version=excluded.version,json=excluded.json",
  ).run(key, version, text);
  // Who keeps the draft: a draft whose writer is gone is offered to the
  // next tab as its own (service.ts architectureDraft).
  db.exec(writerTable);
  if (text === "null" || !writer)
    db.prepare("DELETE FROM authoring_draft_writer WHERE key=?").run(key);
  else
    db.prepare(
      "INSERT INTO authoring_draft_writer VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET pid=excluded.pid,instance=excluded.instance",
    ).run(key, writer.pid, writer.instance);
  if (JSON.stringify(before) !== text)
    recordChange(
      recorded,
      "architecture-draft",
      key,
      draft,
      activeRevisionId(db),
    );
}

export function saveDraft(
  db: Database,
  recorded: RecordedHistory,
  projectRoot: string,
  expectedVersion: number,
  raw: unknown,
  key = sharedDraftKey,
  writer?: DraftWriter,
) {
  const draft = architectureDraftSchema.nullable().parse(raw);
  if (draft?.kind === "document")
    draft.document.path = sharedProjectPath(projectRoot, draft.document.path);
  if (draft?.kind === "plan" && draft.target)
    draft.target.document = sharedProjectPath(
      projectRoot,
      draft.target.document,
    );
  const text = JSON.stringify(draft);
  // Path normalization may change the text the schema measured.
  if (!draftWithinLimit(text)) throw Error(draftTooLarge);
  beginImmediate(db);
  try {
    const current = readDraft(db, key);
    if (current.version !== expectedVersion)
      throw new ArchitectureConflict(changedElsewhere);
    putDraft(
      db,
      recorded,
      key,
      expectedVersion + 1,
      current.draft,
      text,
      draft,
      writer,
    );
    db.exec("COMMIT");
    return { version: expectedVersion + 1, draft };
  } catch (error) {
    throw rolledBack(db, error);
  }
}

/** Moves the draft of session `from` into session `key`'s slot in one
 * transaction, each at the version its session read: the draft is never in
 * both slots, nor lost between them. */
export function adoptDraft(
  db: Database,
  recorded: RecordedHistory,
  key: string,
  expectedVersion: number,
  from: string,
  fromVersion: number,
  writer?: DraftWriter,
) {
  beginImmediate(db);
  try {
    const current = readDraft(db, key),
      other = readDraft(db, from);
    if (
      current.version !== expectedVersion ||
      other.version !== fromVersion ||
      !other.draft ||
      // This session's own draft is never replaced by another's.
      current.draft ||
      key === from
    )
      throw new ArchitectureConflict(changedElsewhere);
    const text = JSON.stringify(other.draft);
    putDraft(
      db,
      recorded,
      key,
      expectedVersion + 1,
      current.draft,
      text,
      other.draft,
      writer,
    );
    putDraft(
      db,
      recorded,
      from,
      fromVersion + 1,
      other.draft,
      "null",
      null,
      undefined,
    );
    db.exec("COMMIT");
    return { version: expectedVersion + 1, draft: other.draft };
  } catch (error) {
    throw rolledBack(db, error);
  }
}

/** Whether the store has the code-link table: older or read-only stores
 * (a read-only open skips migrations) may not, and then hold no link. */
export const hasCodeLinkTable = (db: Database) =>
  !!db.prepare("SELECT name FROM sqlite_master WHERE name='code_links'").get();

/** Whether the store holds any active code link: one row looked up. */
export const hasActiveCodeLink = (db: Database) =>
  hasCodeLinkTable(db) &&
  !!db.prepare("SELECT 1 FROM code_links WHERE removed = 0 LIMIT 1").get();

/** How many records have a code link. */
export const linkedRecordCount = (db: Database): number =>
  hasCodeLinkTable(db)
    ? Number(
        db
          .prepare(
            "SELECT COUNT(DISTINCT json_extract(key, '$[0]')) AS n FROM code_links WHERE removed = 0",
          )
          .get()!.n,
      )
    : 0;

/** Stored code links (R1-D). Older or read-only stores without the table have none. */
export function codeLinkRows(db: Database): {
  id: string;
  key: string;
  body: string;
  removed: boolean;
}[] {
  if (!hasCodeLinkTable(db)) return [];
  return db
    .prepare("SELECT id,key,body,removed FROM code_links ORDER BY rowid")
    .all()
    .map((row) => ({
      id: String(row.id),
      key: String(row.key),
      body: String(row.body),
      removed: Number(row.removed) === 1,
    }));
}

type CodeLinkRow = ReturnType<typeof codeLinkRows>[number];
const toRow = (row: Record<string, unknown>): CodeLinkRow => ({
  id: String(row.id),
  key: String(row.key),
  body: String(row.body),
  removed: Number(row.removed) === 1,
});
/** A record's (`plan:R1`) active code links, by the key range its record
 * starts, so a lookup reads that record's links only. */
export function recordCodeLinkRows(db: Database, record: string) {
  if (
    !db.prepare("SELECT name FROM sqlite_master WHERE name='code_links'").get()
  )
    return [];
  const prefix = JSON.stringify([record]).slice(0, -1) + ",";
  return db
    .prepare(
      "SELECT id,key,body,removed FROM code_links WHERE removed = 0 AND key >= ? AND key < ? ORDER BY rowid",
    )
    .all(prefix, prefix + "\uffff")
    .map(toRow);
}
/** One code link by its ID, active or removed. */
export function codeLinkRowById(db: Database, id: string) {
  if (
    !db.prepare("SELECT name FROM sqlite_master WHERE name='code_links'").get()
  )
    return undefined;
  const row = db
    .prepare("SELECT id,key,body,removed FROM code_links WHERE id = ?")
    .get(id);
  return row ? toRow(row) : undefined;
}

/** How many active code links a record (`plan:R1`) has; a link's key
 * starts with its record. */
export function activeCodeLinkCount(db: Database, record: string): number {
  if (
    !db.prepare("SELECT name FROM sqlite_master WHERE name='code_links'").get()
  )
    return 0;
  return Number(
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM code_links WHERE removed = 0 AND json_extract(key, '$[0]') = ?",
      )
      .get(record)?.n ?? 0,
  );
}

/** One code link change under `key`, inside the caller's transaction:
 * adds, updates (value) or removes (null) the active link, with a recorded
 * change. Re-adding a removed key gets a new UUID with a `previous`
 * reference (recorded-history rule). `onlyIfAbsent` returns the existing
 * active link instead of updating it. */
function putCodeLink(
  db: Database,
  recorded: RecordedHistory,
  key: string,
  value: Record<string, unknown> | null,
  onlyIfAbsent: boolean,
  checkQuota = true,
): { id: string; changed: boolean } {
  const active = db
    .prepare("SELECT id,body FROM code_links WHERE key=? AND removed=0")
    .get(key);
  if (value === null && !active) throw Error("No active code link " + key);
  if (
    active &&
    (onlyIfAbsent || (value && JSON.stringify(value) === active.body))
  ) {
    return { id: String(active.id), changed: false };
  }
  recordChange(
    recorded,
    "code-link",
    key,
    value,
    activeRevisionId(db),
    checkQuota,
  );
  let id: string;
  if (value === null) {
    id = String(active!.id);
    db.prepare("UPDATE code_links SET removed=1 WHERE id=?").run(id);
  } else {
    id = String(
      db
        .prepare(
          "SELECT id FROM shared_record_ids WHERE kind='code-link' AND key=?",
        )
        .get(key)!.id,
    );
    db.prepare(
      "INSERT INTO code_links(id,key,body) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,removed=0",
    ).run(id, key, JSON.stringify(value));
  }
  return { id, changed: true };
}

/** One code link change (`putCodeLink`) in its own transaction. */
export function writeCodeLink(
  db: Database,
  recorded: RecordedHistory,
  key: string,
  value: Record<string, unknown> | null,
  onlyIfAbsent = false,
): { id: string; changed: boolean } {
  return writeCodeLinks(db, recorded, [{ key, value, onlyIfAbsent }])[0]!;
}

/** Code link changes inside the caller's transaction (a plan save that
 * links its records' code). */
export function writeCodeLinksIn(
  db: Database,
  recorded: RecordedHistory,
  changes: readonly {
    key: string;
    value: Record<string, unknown> | null;
    onlyIfAbsent?: boolean;
  }[],
): { id: string; changed: boolean }[] {
  // One quota check for the batch, inside its transaction (recordChange).
  const written = changes.map((c) =>
    putCodeLink(db, recorded, c.key, c.value, c.onlyIfAbsent ?? false, false),
  );
  if (written.some((w) => w.changed)) recorded.quota();
  return written;
}

/**
 * Moves record `from`'s active code links to its new ID `to`, inside the
 * caller's transaction: each link is keyed by its record, so it is recorded
 * as removed and added again under the new key. `reviewed` maps a link's
 * reviewed record hash to the renamed record's (or keeps it).
 */
export function renameCodeLinksIn(
  db: Database,
  recorded: RecordedHistory,
  from: string,
  to: string,
  reviewed: (hash: unknown) => unknown,
) {
  const prefix = JSON.stringify(["plan:" + from]).slice(0, -1) + ",";
  for (const row of db
    .prepare(
      "SELECT key, body FROM code_links WHERE removed = 0 AND key >= ? AND key < ?",
    )
    .all(prefix, prefix + "\uffff")) {
    const key = JSON.parse(String(row.key)) as unknown[];
    const body = JSON.parse(String(row.body)) as Record<string, unknown>;
    putCodeLink(db, recorded, String(row.key), null, false);
    putCodeLink(
      db,
      recorded,
      JSON.stringify(["plan:" + to, ...key.slice(1)]),
      {
        ...body,
        record: "plan:" + to,
        ...("reviewedRecordHash" in body
          ? { reviewedRecordHash: reviewed(body.reviewedRecordHash) }
          : {}),
      },
      false,
    );
  }
}

/** Several code link changes in one transaction: all are made, or none. */
export function writeCodeLinks(
  db: Database,
  recorded: RecordedHistory,
  changes: readonly {
    key: string;
    value: Record<string, unknown> | null;
    onlyIfAbsent?: boolean;
  }[],
): { id: string; changed: boolean }[] {
  beginImmediate(db);
  try {
    const written = writeCodeLinksIn(db, recorded, changes);
    beforeDesignCommit(db);
    db.exec("COMMIT");
    return written;
  } catch (error) {
    throw rolledBack(db, error);
  }
}
