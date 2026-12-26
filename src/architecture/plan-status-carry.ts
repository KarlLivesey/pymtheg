// SPDX-License-Identifier: MIT
/** Code statuses carried across a save: the statuses kept for the revision
 * before it, with only the records the save can have changed judged again.
 *
 * A record's shown status (`codeItemStatuses`) rests on its own facts and
 * code links and on the states of the records that satisfy it and of its
 * parts, and on nothing else (plan-progress.ts `basis`). So a change to
 * record X can change only X and the records X reaches through its parent
 * and its `satisfies` targets, then theirs, and so on: on its old edges and
 * its new ones, as a save can add or remove either. Every other record's
 * dependencies are the same before and after, and so is its status.
 *
 * The statuses are carried only where that holds and is cheap to show:
 * the same code graph and code links, the same native plan, and plan rows
 * that recorded each save's record changes; anything else is judged in
 * full. */
import type { DatabaseSync as Database } from "node:sqlite";
import { codeLinkMark } from "./code-link-changes.js";
import { planItemForms } from "./plan-text.js";
import { planRowsFresh } from "./plan-rows.js";
import type { PlanRecords } from "./plan-records-read.js";
import {
  codeItemStatuses,
  statusKinds,
  type CodeItemStatus,
} from "./plan-status.js";
import type { ItemLink } from "./plan-versions.js";
import type { PlanItem } from "./schema.js";
import { readStoreDocument, type ArchitectureStore } from "./store.js";

/** Code statuses with what they were read against. */
export interface StatusesRead {
  revision: string;
  statuses: Readonly<Record<string, CodeItemStatus>>;
  graphKey: string | null;
  /** `codeLinkMark` as read. */
  linkMark: string | null;
  /** The native plan's documents. */
  native: string;
  /** Read from current plan rows (the only reads carried from). */
  rows: boolean;
}

/** Bounds past which a save is judged in full: saves since the kept answer,
 * records a save changed, and records those reach. */
export const carryLimits = { saves: 16, changed: 200, affected: 5000 };

/** Test seam: how each status read was made. */
export const statusCarryHooks: {
  read?: (how: { carried: readonly string[] } | { full: string }) => void;
} = {};

type Code = {
  linksOf: (item: string) => readonly ItemLink[];
  linksNear?: (items: readonly string[]) => ReadonlyMap<string, ItemLink[]>;
  graphKey: string | null;
};

/** The head's code statuses: carried from `earlier` where the saves since
 * allow it, else read in full. */
export function readCodeStatuses(
  store: ArchitectureStore,
  plan: { revision: string; records: PlanRecords },
  code: Code,
  earlier: StatusesRead | undefined,
): StatusesRead {
  const db = store.db;
  const read: Omit<StatusesRead, "statuses"> = {
    revision: plan.revision,
    graphKey: code.graphKey,
    linkMark: codeLinkMark(db),
    native: JSON.stringify([...plan.records.nativeDocuments].sort()),
    rows: planRowsFresh(db),
  };
  const why =
    carryRefused(earlier, read) ??
    // A record whose own ID starts with `plan:` reads as a reference to
    // another (the reader takes `plan:Q1` for Q1's links): never carried.
    (prefixedId(db) ? "an ID starts with plan:" : null);
  let affected: Set<string> | string | null = null;
  if (!why)
    try {
      affected = affectedSince(store, earlier!.revision, plan.revision);
    } catch {
      // What the saves changed cannot be read (an earlier document's text
      // unreadable): judged in full.
      affected = "saves not readable";
    }
  if (!affected || typeof affected === "string") {
    statusCarryHooks.read?.({ full: why ?? affected ?? "" });
    return {
      ...read,
      statuses: Object.freeze(
        Object.fromEntries(
          codeItemStatuses(
            plan.records,
            code,
            // Only the kinds a status is given for: on rows, read by kind.
            plan.records.ofKinds(statusKinds),
          ),
        ),
      ),
    };
  }
  statusCarryHooks.read?.({ carried: [...affected].sort() });
  // By ID in a map, made an object as the full pass makes it: any ID
  // (`__proto__` too) is an own property.
  const statuses = new Map(Object.entries(earlier!.statuses));
  const judged: PlanItem[] = [];
  for (const id of affected) {
    statuses.delete(id);
    const record = plan.records.record(id);
    if (record && statusKinds.has(record.kind)) judged.push(record);
  }
  for (const [id, status] of codeItemStatuses(plan.records, code, judged))
    statuses.set(id, status);
  return { ...read, statuses: Object.freeze(Object.fromEntries(statuses)) };
}

/** Why `earlier` cannot be carried to `now` whatever the saves were. */
function carryRefused(
  earlier: StatusesRead | undefined,
  now: Omit<StatusesRead, "statuses">,
): string | null {
  if (!earlier) return "nothing kept";
  if (!earlier.rows || !now.rows) return "plan rows not current";
  if (earlier.graphKey === null || earlier.graphKey !== now.graphKey)
    return "code graph changed";
  if (earlier.linkMark === null || earlier.linkMark !== now.linkMark)
    return "code links changed";
  if (earlier.native !== now.native) return "native plan changed";
  return null;
}

const json = (path: string) => path.toLowerCase().endsWith(".json");
/** An ID SQLite stores otherwise than JavaScript holds it (a lone
 * surrogate, stored as U+FFFD): its rows are not found by it. */
const storedOtherwise = (id: string) => /[\p{Cs}\uFFFD]/u.test(id);
/** An ID this carry does not follow: one SQLite stores otherwise, or one
 * that itself starts with `plan:` (read as a reference's prefix). */
const unfollowed = (id: string) =>
  storedOtherwise(id) || id.startsWith("plan:");
const bare = (id: string) => id.replace(/^plan:/, "");

/** The records whose status the saves from revision `earlier` to `head` can
 * have changed, or why that is not known; with those that rest on `also`,
 * changed otherwise (their code links, their place in a version). */
export function affectedSince(
  store: ArchitectureStore,
  earlier: string,
  head: string,
  also: Iterable<string> = [],
): Set<string> | string {
  const db = store.db;
  const found = recordsSaved(db, earlier, head, also);
  if (typeof found === "string") return found;
  const { changed, first, last } = found;
  if (!changed.size) return new Set();
  // The changed records' edges before: in the documents that changed, as
  // the earlier revision held them; elsewhere they are the rows' now.
  const from = new Set(changed);
  for (const path of changedDocuments(db, first, last)) {
    if (!documentIn(db, first, path)) continue;
    const text = readStoreDocument(store, earlier, path).text;
    for (const item of planItemForms(text).items)
      if (changed.has(item.id))
        for (const target of edgesOf(item)) from.add(target);
  }
  // Then everything they reach along the rows' edges now.
  const affected = new Set<string>();
  let next = [...from];
  while (next.length) {
    if (next.some(unfollowed)) return "an ID not followed";
    const fresh = next.filter((id) => !affected.has(id));
    for (const id of fresh) affected.add(id);
    if (affected.size > carryLimits.affected) return "too many records reached";
    next = fresh.length ? rowEdges(db, fresh) : [];
  }
  // A record defined more than once is judged by whichever definition a
  // pass reads last: judged in full.
  if (definedTwice(db, [...affected])) return "an ID defined more than once";
  return affected;
}

/** A record that saves changed, as it was before them and as it is. */
export interface SavedRecord {
  id: string;
  before: PlanItem | undefined;
  after: PlanItem | undefined;
}
/** The records the saves from revision `earlier` to `head` changed, or why
 * that is not known: nothing may then be taken to be as it was. */
export function savedRecords(
  store: ArchitectureStore,
  earlier: string,
  head: string,
): SavedRecord[] | string {
  if (earlier === head) return [];
  const { db } = store;
  try {
    const found = recordsSaved(db, earlier, head);
    if (typeof found === "string") return found;
    const { changed, first, last } = found;
    if (definedTwice(db, [...changed])) return "an ID defined more than once";
    const paths = changedDocuments(db, first, last);
    const at = (snapshot: string, revision: string) => {
      const items = new Map<string, PlanItem>();
      for (const path of paths)
        if (documentIn(db, snapshot, path))
          for (const item of planItemForms(
            readStoreDocument(store, revision, path).text,
          ).items)
            if (changed.has(item.id)) items.set(item.id, item);
      return items;
    };
    const before = at(first, earlier),
      after = at(last, head);
    // One in no changed document is as it was: changed, and changed back.
    return [...changed].flatMap((id) =>
      before.has(id) || after.has(id)
        ? { id, before: before.get(id), after: after.get(id) }
        : [],
    );
  } catch {
    return "saves not readable";
  }
}
const plannedLinks = (item: PlanItem) =>
  item.links.map(({ kind, target }) => [kind, target]);
/** Whether each of `records` is as it was in all of its own that a comparison
 * of the plan with the code reads (plan-drift.ts): the wording is not. */
export const comparesAsBefore = (records: readonly SavedRecord[]) =>
  sameFacts(records, (item) => [
    item.kind,
    item.parent ?? null,
    plannedLinks(item),
  ]);
/** The same for how records stand and the order they are built in
 * (plan-progress.ts, plan-order.ts). */
export const standsAsBefore = (records: readonly SavedRecord[]) =>
  sameFacts(records, (item) => [
    item.kind,
    item.status,
    item.requires ?? null,
    item.parent ?? null,
    plannedLinks(item),
  ]);
const sameFacts = (
  records: readonly SavedRecord[],
  facts: (item: PlanItem) => unknown,
) =>
  records.every(
    ({ before, after }) =>
      before &&
      after &&
      JSON.stringify(facts(before)) === JSON.stringify(facts(after)),
  );

/** The IDs of the records those saves changed, by what each save recorded of
 * them, with the snapshots before and after them all; or why that is not
 * known. */
function recordsSaved(
  db: Database,
  earlier: string,
  head: string,
  also: Iterable<string> = [],
): { changed: Set<string>; first: string; last: string } | string {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_record_history'")
      .get()
  )
    return "no record changes kept";
  const steps = savesBetween(db, earlier, head);
  if (typeof steps === "string") return steps;
  // Each save's record changes, recorded only where the save updated the
  // rows document by document: every plan document it changed has some.
  const changed = new Set(also);
  if ([...changed].some(unfollowed)) return "an ID not followed";
  if (changed.size > carryLimits.changed) return "too many records changed";
  const history = db.prepare(
    "SELECT document, id FROM plan_record_history WHERE checkpoint = ?",
  );
  for (const step of steps) {
    const recorded = new Set<string>();
    for (const row of history.all(step.checkpoint)) {
      recorded.add(String(row.document));
      changed.add(String(row.id));
    }
    if ([...changed].some(unfollowed)) return "an ID not followed";
    for (const path of changedDocuments(db, step.before, step.after))
      if (!recorded.has(path)) return "save not recorded by record";
    if (changed.size > carryLimits.changed) return "too many records changed";
  }
  return {
    changed,
    first: steps[0]?.before ?? "",
    last: steps.at(-1)?.after ?? "",
  };
}

/** A record's parent and `satisfies` targets, by bare ID. */
function edgesOf(item: PlanItem): string[] {
  const parent = (item as { parent?: unknown }).parent;
  return [
    ...(typeof parent === "string" ? [bare(parent)] : []),
    ...item.links
      .filter((l) => l.kind === "satisfies" && l.target.startsWith("plan:"))
      .map((l) => bare(l.target)),
  ];
}

/** The parents and `satisfies` targets of every row of `ids`, whichever
 * document holds it (more than a record's own when an ID is defined twice:
 * a larger set judged again, never a smaller one). */
function rowEdges(db: Database, ids: readonly string[]): string[] {
  const list = JSON.stringify(ids);
  return [
    ...db
      .prepare(
        "SELECT r.parent AS target FROM json_each(?) AS j CROSS JOIN plan_records AS r ON r.id = j.value WHERE r.parent IS NOT NULL",
      )
      .all(list),
    ...db
      .prepare(
        "SELECT l.target AS target FROM json_each(?) AS j CROSS JOIN plan_record_links AS l ON l.source = 'plan:' || j.value WHERE l.kind = 'satisfies' AND l.target LIKE 'plan:%'",
      )
      .all(list),
  ].map((row) => bare(String(row.target)));
}

/** The saves from checkpoint `from` to `to`, oldest first, each with the
 * snapshots before and after it; or why they cannot be followed. */
function savesBetween(
  db: Database,
  from: string,
  to: string,
): { checkpoint: string; before: string; after: string }[] | string {
  const parent = db.prepare(
    "SELECT p.parent, c.snapshot FROM checkpoint_parents AS p JOIN checkpoints AS c ON c.id = p.checkpoint WHERE p.checkpoint = ?",
  );
  const snapshot = db.prepare("SELECT snapshot FROM checkpoints WHERE id = ?");
  const steps: { checkpoint: string; before: string; after: string }[] = [];
  for (let at = to; at !== from; ) {
    if (steps.length >= carryLimits.saves) return "too many saves";
    const row = parent.get(at);
    const before =
      typeof row?.parent === "string" ? snapshot.get(row.parent) : undefined;
    if (typeof before?.snapshot !== "string") return "saves not followed";
    steps.unshift({
      checkpoint: at,
      before: before.snapshot,
      after: String(row!.snapshot),
    });
    at = String(row!.parent);
  }
  return steps;
}

/** The plan documents (`.json`) added, removed or changed between two
 * revision snapshots. */
function changedDocuments(db: Database, before: string, after: string) {
  if (before === after) return [];
  return db
    .prepare(
      "SELECT path FROM (SELECT path, hash FROM documents WHERE revision = ?1 EXCEPT SELECT path, hash FROM documents WHERE revision = ?2) UNION SELECT path FROM (SELECT path, hash FROM documents WHERE revision = ?2 EXCEPT SELECT path, hash FROM documents WHERE revision = ?1)",
    )
    .all(before, after)
    .map((row) => String(row.path))
    .filter(json);
}

const documentIn = (db: Database, snapshot: string, path: string) =>
  !!db
    .prepare("SELECT 1 FROM documents WHERE revision = ? AND path = ?")
    .get(snapshot, path);

/** Whether any of `ids` has more than one row, in any plan document. */
const definedTwice = (db: Database, ids: readonly string[]) =>
  !!db
    .prepare(
      "SELECT 1 FROM json_each(?) AS j JOIN plan_records AS r ON r.id = j.value GROUP BY j.value HAVING count(*) > 1 LIMIT 1",
    )
    .get(JSON.stringify(ids));

/** Whether any plan record's own ID starts with `plan:`: one range of the
 * rows' ID index. */
export const prefixedId = (db: Database) =>
  !!db
    .prepare(
      "SELECT 1 FROM plan_records WHERE id >= 'plan:' AND id < 'plan;' LIMIT 1",
    )
    .get();
