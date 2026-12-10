// SPDX-License-Identifier: MIT
/**
 * A load of a design folder that differs from the one the store holds only
 * in a few record files (an edit outside Pymtheg: an editor, git, an agent),
 * made from those files alone: the store's documents as they are, with the
 * plan pages holding the edited records made again as a full load makes
 * them, saved by the same checkpoint a full load saves.
 *
 * Taken only when it is provably what a full load of the folder would store:
 * the store's head is a full load's checkpoint of the folder it holds (so
 * its documents are what parsing that folder gives), nothing was written
 * since, the folder's stat pass found exactly which files changed (no file
 * added, removed or respelled), every changed file is an existing record's
 * file, and each changed record parses as the full parse reads it, in its
 * store's own text, with its ID, parent and links as stored. Anything else
 * is left to the full load, which judges and reports it as always.
 */
import { join } from "node:path";
import { compareText } from "../shared/order.js";
import type { HistoryWriter } from "../storage/recorded-history.js";
import { designFolder } from "../storage/layout.js";
import { settledKey } from "../shared/file-stat.js";
import { withLocalDesign } from "./design-local.js";
import {
  fileDigest,
  folderDigest,
  readDesignFile,
  readManifest,
  writeManifest,
  type FolderFile,
  type Manifest,
} from "./design-folder.js";
import {
  dirty,
  heldPlan,
  heldRender,
  heldRule,
  loadedFolder,
  loadRule,
  loading,
  meta,
  setMeta,
  tracked,
  trackedForm,
  writing,
  written,
  writtenRevision,
} from "./design-marks.js";
import {
  forgetDesignChanges,
  headPlanKey,
  storeHeadDocuments,
  trackedChanges,
  tracksDesignChanges,
} from "./design-next.js";
import { fileName } from "./design-text.js";
import { sourceRegistry } from "./import-merge.js";
import { readOwn, renderWithOwn, writeOwn } from "./design-own.js";
import { withKnownJson } from "./json.js";
import { planRowsFresh } from "./plan-rows.js";
import { canonicalFrom, planItemSchema } from "./schema.js";
import {
  closeArchitectureStore,
  keepStoreCheckpoint,
  openArchitectureStore,
  storeActiveRevisionId,
  type ArchitectureStore,
} from "./store.js";

/** The checkpoint a load of the folder saves, and its source. */
export const loadLabel = "Loaded from .pymtheg/design";
export const loadSource = "design text";

/** Whether a design file's text holds Git merge conflict markers. */
export const conflictMarked = (text: string) =>
  /^<{7}( |$)/m.test(text) && /^>{7}( |$)/m.test(text);

const recordPath = /^plan\/records\/([^/]+)\.json$/;
const pretty = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Loads made this way in this process, counted (for tests). */
let contained = 0;
export const containedEdits = () => contained;

/** A changed record file, read and parsed as the full parse reads it. */
interface ChangedRecord {
  path: string;
  file: FolderFile;
  record: { id: string } & Record<string, unknown>;
}

/**
 * Loads the folder whose files differ from the store's manifest by
 * `changes` (path → the file as the stat pass found it, digest included),
 * under the design lock, when that is provably a full load's outcome;
 * "rebuilt" then, else undefined (nothing written) for the full load.
 */
export async function loadContainedEdit(
  root: string,
  changes: ReadonlyMap<string, FolderFile>,
  writer: HistoryWriter | undefined,
): Promise<"rebuilt" | undefined> {
  if (!changes.size) return undefined;
  const read = readChanged(root, changes);
  if (!read) return undefined;
  const store = await openArchitectureStore(root, writer ? { writer } : {});
  try {
    return await applyChanged(store, read, changes);
  } finally {
    closeArchitectureStore(store);
  }
}

/** Each changed file, when every one is a record file whose text is the
 * one the stat pass digested, parses, passes the plan-item schema, names
 * its own file and is the store's own text of the record; else null. */
function readChanged(
  root: string,
  changes: ReadonlyMap<string, FolderFile>,
): ChangedRecord[] | null {
  const out: ChangedRecord[] = [];
  for (const [path, file] of changes) {
    const name = recordPath.exec(path)?.[1];
    if (name === undefined) return null;
    let text: string;
    try {
      text = readDesignFile(join(root, designFolder, path));
    } catch {
      return null;
    }
    if (fileDigest(text) !== file.digest || conflictMarked(text)) return null;
    let record: unknown;
    try {
      record = JSON.parse(text);
    } catch {
      return null;
    }
    const id = (record as { id?: unknown } | null)?.id;
    if (typeof id !== "string" || fileName(id) !== name) return null;
    const valid = planItemSchema.safeParse(record);
    if (!valid.success || pretty(canonicalFrom(record, valid)) !== text)
      return null;
    out.push({
      path,
      file,
      record: record as ChangedRecord["record"],
    });
  }
  return out;
}

async function applyChanged(
  store: ArchitectureStore,
  changed: readonly ChangedRecord[],
  changes: ReadonlyMap<string, FolderFile>,
): Promise<"rebuilt" | undefined> {
  const db = store.db;
  const head = storeActiveRevisionId(store);
  // The head is a load's checkpoint of the folder the store holds, with
  // nothing written since (the folder it read is still the one the store
  // holds), nothing tracked and its rows current.
  const checkpoint = head
    ? db.prepare("SELECT label, source FROM checkpoints WHERE id = ?").get(head)
    : undefined;
  if (
    !head ||
    checkpoint?.label !== loadLabel ||
    checkpoint.source !== loadSource ||
    meta(store, written) === undefined ||
    meta(store, loadedFolder) !== meta(store, written) ||
    meta(store, writtenRevision) !== head ||
    meta(store, heldRule) !== loadRule ||
    // The folder is the store's own text, or the files kept in their
    // author's form are known (design-own.ts).
    (meta(store, heldRender) !== undefined &&
      !readOwn(db, meta(store, written))?.size) ||
    [dirty, loading, writing].some((key) => meta(store, key) !== undefined) ||
    trackedChanges(db).length ||
    !planRowsFresh(db)
  )
    return undefined;
  const documents = storeHeadDocuments(store);
  if (sourceRegistry(documents).sources.some((source) => source.private))
    return undefined;
  // Each record's place in the native plan's pages, from the rows.
  const at = db.prepare(
    "SELECT document, position FROM plan_records WHERE id = ?",
  );
  const pages = new Map<string, { value: { items: unknown[] } }>();
  const text = new Map(documents.map((d) => [d.path, d.text]));
  for (const { record } of changed) {
    const rows = at.all(record.id);
    if (rows.length !== 1) return undefined;
    const document = String(rows[0]!.document),
      position = Number(rows[0]!.position);
    let page = pages.get(document);
    if (!page) {
      const stored = text.get(document);
      if (stored === undefined) return undefined;
      const value = JSON.parse(stored) as { items?: unknown };
      // A page is the full load's text of its value (`nativePlanText`).
      if (
        !Array.isArray(value.items) ||
        JSON.stringify(value, null, 2) !== stored
      )
        return undefined;
      pages.set(document, (page = { value: value as { items: unknown[] } }));
    }
    const held = page.value.items[position] as
      | Record<string, unknown>
      | undefined;
    if (
      !held ||
      held.id !== record.id ||
      !same(held.parent, record.parent) ||
      !same(held.links, record.links)
    )
      return undefined;
    page.value.items[position] = record;
  }
  const values: (readonly [string, unknown])[] = [];
  for (const [path, { value }] of pages) {
    const made = JSON.stringify(value, null, 2);
    text.set(path, made);
    values.push([made, value]);
  }
  // In the order a load lists them (the store's is by UTF-8 bytes).
  const next = documents
    .map((d) => ({ path: d.path, text: text.get(d.path)! }))
    .sort((a, b) => compareText(a.path, b.path));
  // The folder's digest and manifest: the held ones, with the changed
  // files' entries as the stat pass found them.
  const manifest: Manifest = readManifest(db);
  const now = BigInt(Date.now()) * 1_000_000n;
  const nextManifest: Manifest = new Map(manifest);
  for (const [path, file] of changes)
    nextManifest.set(path, {
      digest: file.digest,
      stat: settledKey(file.stat, file.modifiedNs, now),
    });
  const digest = folderDigest(
    Array.from(nextManifest, ([path, entry]) => [path, entry.digest] as const),
  );
  // The files kept in their author's form, but for those changed now: a
  // changed record file is in the store's own form (`readChanged`).
  const own = readOwn(db, meta(store, written));
  const dropped = [...changes.keys()].filter((path) => own?.has(path));
  const kept = new Map(own);
  for (const path of dropped) kept.delete(path);
  // As a full load writes it (design-sync.ts `reconcile`).
  await setMeta(store, { [loading]: digest });
  await withKnownJson(values, () =>
    keepStoreCheckpoint(
      store,
      loadLabel,
      loadSource,
      withLocalDesign(next, documents),
      undefined,
      head,
      { skipUnchanged: true },
    ),
  );
  await setMeta(
    store,
    {
      [written]: digest,
      [writtenRevision]: storeActiveRevisionId(store) ?? null,
      [dirty]: null,
      [loading]: null,
      [heldPlan]: headPlanKey(store),
      [tracked]: tracksDesignChanges(db) ? trackedForm : null,
      [heldRule]: loadRule,
      [heldRender]: kept.size
        ? renderWithOwn(
            Array.from(nextManifest, ([path, entry]) => [path, entry.digest]),
            kept,
          )
        : null,
      [loadedFolder]: digest,
    },
    () => {
      writeManifest(db, manifest, nextManifest, digest);
      writeOwn(db, digest, own ? { drop: dropped } : { all: true });
      forgetDesignChanges(db, "all");
    },
  );
  contained++;
  return "rebuilt";
}
