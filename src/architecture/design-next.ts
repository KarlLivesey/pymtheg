// SPDX-License-Identifier: MIT
/** The design text a store's head and design data give, as each file's
 * digest with its text made on demand: in full, or from what changed since
 * the folder was last held, reading only documents whose file differs. */
import { join } from "node:path";
import { designFolder, designFolderFiles } from "../storage/layout.js";
import {
  recordedChangeFacts,
  recordedChangeText,
} from "../storage/recorded-history.js";
import {
  fileDigest,
  readDesignFile,
  type FolderDigests,
  type FolderState,
} from "./design-folder.js";
import { createHash } from "node:crypto";
import type { DatabaseSync as Database } from "node:sqlite";
import {
  designDataText,
  designText,
  documentText,
  fileName,
  joinPlans,
  planFiles,
  planOrder,
  planTextChanges,
  sameRecordFile,
  splitPlan,
  type SplitPlan,
  type DesignContent,
  type DesignText,
} from "./design-text.js";
import { ownHeld, ownOf } from "./design-own.js";
import type { DesignData } from "./history.js";
import {
  nativePlanDocuments,
  nativePlanPath,
  sourceRegistryPath,
} from "./import-merge.js";
import { jsonReadable, planRowsFresh } from "./plan-rows.js";
import { ensurePlanVersionTables } from "./plan-versions-table.js";
import {
  designBoundary,
  privateConflictText,
  privateConflicts,
  sharedDesign,
} from "./design-local.js";
import {
  exportDesignData,
  exportDesignRows,
  exportDesignRowsOf,
} from "./store-design.js";
import {
  readStoreDocument,
  storeActiveRevisionId,
  storeDocumentHashes,
  storeTextOfHash,
  storeDocumentPaths,
  storeHasDocument,
  type ArchitectureStore,
} from "./store.js";

/** The store's head documents, all of them, private sources' included. */
export function storeHeadDocuments(store: ArchitectureStore) {
  const head = storeActiveRevisionId(store);
  return head
    ? storeDocumentPaths(store, head).map((path) =>
        readStoreDocument(store, head, path),
      )
    : [];
}

/** The paths the store's head holds in both the shared design and a
 * private source (design-local.ts), with the private source's label. */
export function storeConflicts(store: ArchitectureStore) {
  const head = storeActiveRevisionId(store);
  return head && storeHasDocument(store, sourceRegistryPath, head)
    ? privateConflicts([readStoreDocument(store, head, sourceRegistryPath)])
    : [];
}
/** The private-source conflicts of the store's head, as a reply states
 * them. */
export function storePrivateConflicts(store: ArchitectureStore): string[] {
  return storeConflicts(store).map(privateConflictText);
}

/** The store's head documents and design data as the committed folder
 * holds them: private sources' documents left out (design-local.ts). */
export function storeDesignContent(store: ArchitectureStore): DesignContent {
  return {
    documents: sharedDesign(storeHeadDocuments(store)),
    design: exportDesignData(store.db),
  };
}

export const empty = ({ documents, design }: DesignContent) =>
  !documents.length && Object.values(design).every((rows) => !rows.length);

/** Each file's digest in a folder state. */
export const digestsOfState = (state: FolderState) =>
  new Map([...state].map(([path, file]) => [path, file.digest]));

/** The store's design as the folder holds it: each file's digest, its
 * text on demand, whether there is any design, and the native plan's hash. */
export interface NextText {
  digests: Map<string, string>;
  /** The text of a file; of one that is as it was held, only of `fullNext`. */
  textOf: (path: string) => string;
  empty: boolean;
  plan: string | null;
}

const digestsOf = (files: DesignText) =>
  new Map([...files].map(([path, text]) => [path, fileDigest(text)]));

/** In full: every head document read and every file made. */
export function fullNext(store: ArchitectureStore): NextText {
  const content = storeDesignContent(store),
    files = designText(content);
  const head = storeActiveRevisionId(store);
  const hashes = head
    ? storeDocumentHashes(store, head)
    : new Map<string, string>();
  return {
    digests: digestsOf(files),
    textOf: (path) => files.get(path)!,
    empty: empty(content),
    plan: nativePlanKey(nativeOf(store, head, hashes), hashes),
  };
}

/** The native plan's documents at `head` (plan-pages.ts). */
function nativeOf(
  store: ArchitectureStore,
  head: string | null,
  hashes: ReadonlyMap<string, string>,
) {
  return nativePlanDocuments([...hashes.keys()], () =>
    head && hashes.has(sourceRegistryPath)
      ? readStoreDocument(store, head, sourceRegistryPath).text
      : undefined,
  );
}

/** What the folder's plan files were made from (meta `heldPlan`):
 * `plan.json`'s hash, or the pages' paths and hashes in plan order. */
function nativePlanKey(
  native: readonly string[],
  hashes: ReadonlyMap<string, string>,
): string | null {
  if (!native.length) return null;
  if (native[0] === nativePlanPath) return hashes.get(nativePlanPath) ?? null;
  return JSON.stringify(native.map((path) => [path, hashes.get(path)]));
}

/** The key (`heldPlan`) of the store head's native plan: what the folder's
 * plan files hold once the folder has been loaded into the store, or found
 * to hold the store's design, so the next save makes only the records that
 * change from it. */
export function headPlanKey(store: ArchitectureStore): string | null {
  const head = storeActiveRevisionId(store);
  const hashes = head
    ? storeDocumentHashes(store, head)
    : new Map<string, string>();
  return nativePlanKey(nativeOf(store, head, hashes), hashes);
}

/** The pages a plan key names, by path; null for `plan.json`'s key. */
function heldPages(key: string | undefined) {
  if (!key?.startsWith("[")) return null;
  try {
    return new Map(JSON.parse(key) as [string, string][]);
  } catch {
    return null;
  }
}

/** The next folder as what changed since the folder was held: the files
 * made, and which of the folder's other files stay as they are (every
 * other file is removed). Nothing is kept per file of the folder. */
export interface ChangedText {
  made: DesignText;
  /** Whether the folder's file at `path` stays as it is, when not made. */
  keep: (path: string) => boolean;
  empty: boolean;
  plan: string | null;
}

/** Each file's digest in the next folder a `ChangedText` describes over
 * `folder`, held whole: for a write that reads the folder whole anyway. */
export function nextDigests(
  next: ChangedText,
  folder: FolderDigests,
): Map<string, string> {
  const digests = new Map<string, string>();
  for (const [path, digest] of folder.under(""))
    if (next.keep(path)) digests.set(path, digest);
  for (const [name, digest] of digestsOf(next.made)) digests.set(name, digest);
  return digests;
}

/** `changedNext` as `NextText`, held whole. */
export function changedNextText(
  store: ArchitectureStore,
  folder: FolderDigests,
  heldPlan: string | undefined,
  changed: readonly string[] | null,
): NextText {
  const next = changedNext(store, folder, heldPlan, changed),
    digests = nextDigests(next, folder);
  // A file in its author's form that says the same stays as the folder has it.
  for (const [path, own] of ownHeld(store.db)) {
    const held = folder.get(path);
    if (held !== undefined && digests.get(path) === own)
      digests.set(path, held);
  }
  return {
    digests,
    // A file kept has the folder's digest, so it is never written.
    textOf: (path) => next.made.get(path)!,
    empty: next.empty,
    plan: next.plan,
  };
}

/** From what changed since the folder (path → digest) was last held: a
 * document whose stored hash is its file's digest is not read, and the
 * native plan is split into its files again only when its hash differs
 * from `heldPlan`, the one the folder was last held with. Design data is
 * made from the rows that changed. */
export function changedNext(
  store: ArchitectureStore,
  folder: FolderDigests,
  heldPlan: string | undefined,
  /** The tracked changes, read before anything else (`trackedChanges`),
   * or null when changes were not tracked since the folder was held. */
  changed: readonly string[] | null,
): ChangedText {
  const head = storeActiveRevisionId(store);
  const hashes = head
    ? storeDocumentHashes(store, head)
    : new Map<string, string>();
  const stored = (path: string) => readStoreDocument(store, head!, path);
  // Private sources' documents stay local, and the registries are written
  // in their shared form (design-local.ts).
  const boundary = designBoundary(
    (path) => (hashes.has(path) ? stored(path).text : undefined),
    hashes.keys(),
  );
  const read = (path: string) => {
    const text = boundary.shared(path);
    return text === undefined ? stored(path) : { path, text };
  };
  const made: DesignText = new Map(Object.entries(designFolderFiles));
  // Which folder files stay: each rule a set of them, decided by its path.
  const keeps: ((path: string) => boolean)[] = [];
  const keptDocuments = new Set<string>();
  keeps.push((path) => keptDocuments.has(path));
  // A plan kept in pages is written as one plan (`splitNativePlan`).
  const native = nativeOf(store, head, hashes);
  const pages = native[0] === nativePlanPath ? [] : native;
  const onPage = new Set(pages);
  for (const [path, hash] of hashes) {
    if (boundary.local.has(path) || onPage.has(path)) continue;
    const rewritten = boundary.shared(path);
    if (rewritten !== undefined) {
      for (const [name, text] of documentText({ path, text: rewritten }))
        made.set(name, text);
      continue;
    }
    const file = "documents/" + path;
    // A changed native plan the folder holds split: only the records that
    // changed are made again (`planTextChanges`), from the plan the folder
    // was last held with.
    const before =
      path === nativePlanPath &&
      heldPlan !== undefined &&
      hash !== heldPlan &&
      folder.has("plan/order")
        ? storeTextOfHash(store, heldPlan)
        : null;
    const changes =
      before !== null ? planTextChanges(before, read(path).text) : null;
    if (changes) {
      keeps.push(
        (held) =>
          held.startsWith("plan/") &&
          !changes.made.has(held) &&
          !changes.gone.has(held),
      );
      for (const [name, text] of changes.made) made.set(name, text);
    } else if (path === nativePlanPath && hash === heldPlan)
      keeps.push((held) => held.startsWith("plan/") || held === file);
    else if (path !== nativePlanPath && folder.get(file) === hash)
      keptDocuments.add(file);
    else
      for (const [name, text] of documentText(read(path))) made.set(name, text);
  }
  if (pages.length) {
    const files = pagedPlanFiles(
      store,
      pages,
      hashes,
      heldPages(heldPlan),
      folder,
      (path) => read(path).text,
    );
    keeps.push(
      (path) =>
        (path.startsWith("plan/") || onPage.has(path.slice(10))) &&
        !files.made.has(path) &&
        !files.gone.has(path) &&
        files.keep(path),
    );
    for (const [name, text] of files.made) made.set(name, text);
  }
  // Versions, entries and links are made from their rows: when changes
  // are tracked, only those of the versions and links they changed; the
  // others are kept as the folder holds them. History is made only for the
  // recorded changes added or removed since the folder was held; the rest
  // is kept. When they are not tracked, every design change is read.
  const change = (id: string) => {
    const text = recordedChangeText(store.db, id);
    return text === undefined ? undefined : (JSON.parse(text) as Change);
  };
  const kinds = recordKinds(store.db);
  // A folder still holding a version in an earlier release's one-file form
  // has its design data made whole once: the files a version's rows now
  // make are named for it, the old form need not be.
  let legacy = false;
  for (const [path] of folder.under("versions/"))
    if (!versionFile.test(path)) {
      legacy = true;
      break;
    }
  const touched = changed && !legacy && touchedDesign(changed);
  // A version the folder does not hold (made, or renamed to) has every
  // entry made with it: its entries' rows may not have changed.
  const arriving =
    touched &&
    new Set(
      [...touched.versions].filter(
        (v) => !folder.has(`versions/${fileName(v)}/version.json`),
      ),
    );
  const rows = touched
    ? exportDesignRowsOf(
        store.db,
        touched.versions,
        touched.links,
        touched.entries,
        arriving || new Set(),
      )
    : exportDesignRows(store.db);
  const changes = changed === null ? exportDesignData(store.db).changes : [];
  for (const [name, text] of designDataText({ ...rows, changes }))
    made.set(name, text);
  if (touched) {
    // A version whose row changed has its own file made again, and one
    // whose row is gone (removed, or renamed away) every file in its
    // folder removed; an entry whose row changed, its file. Every other
    // version file is kept.
    const versions = new Set([...touched.versions].map(fileName)),
      present = new Set(rows.planVersions.map((v) => fileName(v.id))),
      gone = new Set([...versions].filter((v) => !present.has(v))),
      entries = new Set(
        touched.entries.map(
          ([version, item]) =>
            `versions/${fileName(version)}/entries/${fileName(item)}.json`,
        ),
      ),
      links = new Set(
        [...touched.links].map((id) => `links/${fileName(id)}.json`),
      );
    keeps.push((held) => {
      if (held.startsWith("links/")) return !links.has(held);
      if (!held.startsWith("versions/")) return false;
      const version = held.slice(9, held.indexOf("/", 9));
      if (gone.has(version)) return false;
      // The version's own file is the one at its folder's top.
      return held === `versions/${version}/version.json`
        ? !versions.has(version)
        : !entries.has(held);
    });
  }
  if (changed !== null) {
    const redone = new Set<string>();
    for (const id of changed) {
      if (id.startsWith(rowChange)) continue;
      const file = `history/${fileName(id)}.json`;
      redone.add(file);
      // A change whose first record is not a design record is none: its
      // text (an index commit's may be large) is not read.
      const facts = recordedChangeFacts(store.db, id);
      if (
        facts &&
        facts.count > 0 &&
        !designKinds.has(kinds(facts.first ?? "")!)
      )
        continue;
      const now = change(id);
      if (now && now.changes.every((d) => designKinds.has(kinds(d.record)!))) {
        const { path, text } = historyText(now);
        made.set(path, text);
      }
    }
    keeps.push((held) => held.startsWith("history/") && !redone.has(held));
  }
  let history = false;
  for (const entry of folder.under("history/")) {
    void entry;
    history = true;
    break;
  }
  return {
    made,
    keep: (path) => keeps.some((keep) => keep(path)),
    empty:
      !hashes.size &&
      (touched
        ? !designRowsIn(store.db)
        : Object.values(rows).every((list) => !list.length)) &&
      (changed === null ? !changes.length : !history),
    plan: nativePlanKey(native, hashes),
  };
}

/**
 * The folder files of a native plan kept in pages: one plan's files
 * (`splitNativePlan`), or each page verbatim when the pages are not split.
 * When the folder holds the plan's files as made from `held` (the pages
 * they were made from), only the records of pages changed since are made
 * again and the order is made from the changed pages' text and the planning
 * rows; the rest of the folder's plan files are kept (`keep`).
 */
function pagedPlanFiles(
  store: ArchitectureStore,
  pages: readonly string[],
  hashes: ReadonlyMap<string, string>,
  held: ReadonlyMap<string, string> | null,
  folder: FolderDigests,
  text: (path: string) => string,
) {
  let all: DesignText | undefined;
  const whole = () => {
    if (all) return all;
    const joined = joinPlans(pages.map((path) => splitPlan(text(path))));
    return (all = joined
      ? planFiles(joined)
      : new Map(pages.map((path) => ["documents/" + path, text(path)])));
  };
  const changes =
    held && folder.has("plan/order")
      ? pageChanges(store, pages, hashes, held, folder, text)
      : null;
  return changes
    ? { ...changes, whole, keep: (path: string) => path.startsWith("plan/") }
    : { made: whole(), gone: new Set<string>(), whole, keep: () => false };
}

/** The plan files a change to some pages makes and removes, or null when
 * it must be made in full (a page not split, own fields that now differ
 * between pages, a record ID twice, or an earlier page's text not kept). */
function pageChanges(
  store: ArchitectureStore,
  pages: readonly string[],
  hashes: ReadonlyMap<string, string>,
  held: ReadonlyMap<string, string>,
  folder: FolderDigests,
  text: (path: string) => string,
): { made: DesignText; gone: Set<string> } | null {
  const changed = pages.filter((path) => held.get(path) !== hashes.get(path));
  const beforePaths = [
    ...changed.filter((path) => held.has(path)),
    ...[...held.keys()].filter((path) => !pages.includes(path)),
  ];
  const before = beforePaths.map((path) => {
    const was = storeTextOfHash(store, held.get(path)!);
    return was === null ? null : splitPlan(was);
  });
  const after = new Map(changed.map((path) => [path, splitPlan(text(path))]));
  const first = after.get(pages[0]!) ?? splitPlan(text(pages[0]!));
  if (!first || before.some((s) => !s) || [...after.values()].some((s) => !s))
    return null;
  const fields = JSON.stringify(first.document);
  if ([...after.values()].some((s) => JSON.stringify(s!.document) !== fields))
    return null;
  const made = planFiles({
    document: first.document,
    items: [...after.values()].flatMap((s) => s!.items),
  });
  // Unchanged pages keep the fields the folder holds: new fields are
  // written only when every page changed with them. Fields the same as
  // those the folder was held with keep its file, whatever its form.
  const heldDocument = before.find((split) => split)?.document;
  if (
    fileDigest(made.get("plan/document.json")!) ===
      folder.get("plan/document.json") ||
    !changed.length ||
    (heldDocument !== undefined &&
      JSON.stringify(heldDocument) === JSON.stringify(first.document))
  )
    made.delete("plan/document.json");
  else if (changed.length !== pages.length) return null;
  const was = new Map<string, { id: string }>();
  for (const s of before) for (const i of s!.items) was.set(i.id, i);
  const now = new Set<string>();
  for (const s of after.values())
    for (const item of s!.items) {
      now.add(item.id);
      // The same record but for its fields' order keeps its file as the
      // folder holds it (design-own.ts).
      const held = was.get(item.id);
      if (held && sameRecordFile(held, item))
        made.delete(`plan/records/${fileName(item.id)}.json`);
    }
  // The pages the folder was held with, in the same order, and each
  // changed page listing the same IDs in the same order (an edit that
  // adds, removes or moves no record): the order file is the folder's.
  const ids = (split: SplitPlan | null | undefined) =>
    JSON.stringify(split?.items.map((i) => i.id));
  const heldPages = [...held.keys()];
  const sameOrder =
    heldPages.length === pages.length &&
    pages.every((path, i) => heldPages[i] === path) &&
    beforePaths.every((path, i) => ids(before[i]) === ids(after.get(path)));
  // Every record ID in plan order: a changed page's from its text, the
  // others' from the planning rows (current after a save) or their text.
  const fresh = planRowsFresh(store.db);
  const unchanged = pages.filter((path) => !after.has(path));
  const changedIds = [...after.values()].flatMap((s) =>
    s!.items.map((i) => i.id),
  );
  const order =
    (fresh &&
      changedIds.every(jsonReadable) &&
      (heldOrder(
        store.projectRoot,
        folder,
        heldPages,
        pages,
        beforePaths,
        before,
        after,
        sameOrder,
        ownOf(store.db, "plan/order") !== undefined,
      ) ||
        streamedOrder(
          store.db,
          pages,
          after,
          unchanged,
          changedIds,
          folder,
          sameOrder,
        ))) ||
    wholeOrder(store.db, fresh, pages, after, text, folder);
  if (order.duplicate) return null;
  if (order.text === undefined) made.delete("plan/order");
  else made.set("plan/order", order.text);
  const gone = new Set(
    [...was.keys()]
      .filter((id) => !now.has(id))
      .map((id) => `plan/records/${fileName(id)}.json`),
  );
  return { made, gone };
}

/** The plan's order file after a change to some pages: its text, or
 * undefined when the folder holds it as it is; `duplicate` when two records
 * would name one file. */
interface NextOrder {
  duplicate: boolean;
  text?: string | undefined;
}

/**
 * `NextOrder` from the order file the folder holds, read once, when the
 * change leaves every record where it was: the order is the folder's
 * (`sameOrder`, an edit), or records are added at the end only (the pages
 * are the held ones, a new last page besides; only the last held page and
 * a new one changed; and that page's records before are the first of its
 * records now). The order is then the held one with the new IDs' lines
 * after it, as a full order lists them; a repeated file name among the
 * held lines or the new ones is a duplicate, as the rows would show it.
 * False otherwise, or when the file is not the one the folder's manifest
 * holds.
 */
function heldOrder(
  root: string,
  folder: FolderDigests,
  heldPaths: readonly string[],
  pages: readonly string[],
  beforePaths: readonly string[],
  before: readonly (SplitPlan | null)[],
  after: ReadonlyMap<string, SplitPlan | null>,
  /** The order is known to be the folder's. */
  sameOrder: boolean,
  /** The folder's order file is kept in its author's form. */
  authorForm: boolean,
): NextOrder | false {
  // The new IDs (none when the order is the folder's, whichever pages
  // changed): past the last held page's earlier records, then a new page's.
  const added: string[] = [];
  if (!sameOrder) {
    const n = heldPaths.length;
    const last = heldPaths[n - 1];
    if (
      !n ||
      pages.length > n + 1 ||
      heldPaths.some((path, i) => pages[i] !== path) ||
      [...after.keys()].some((path) => path !== last && path !== pages[n])
    )
      return false;
    const now = after.get(last!);
    if (now) {
      const was = before[beforePaths.indexOf(last!)];
      if (!was || was.items.length > now.items.length) return false;
      if (was.items.some((item, i) => item.id !== now.items[i]!.id))
        return false;
      for (const item of now.items.slice(was.items.length)) added.push(item.id);
    }
    const next = pages[n] === undefined ? undefined : after.get(pages[n]);
    if (pages[n] !== undefined && !next) return false;
    for (const item of next?.items ?? []) added.push(item.id);
    if (!added.length) return false;
  }
  // Read as the folder's other files are (`readDesignFile`: one
  // non-blocking open of a regular file within the size limit): anything
  // else in its place is left to the other paths.
  let text: string;
  try {
    text = readDesignFile(join(root, designFolder, "plan/order"));
  } catch {
    return false;
  }
  if (fileDigest(text) !== folder.get("plan/order")) return false;
  // Only an order file in the store's own form (one name a line, nothing
  // else) is added to; one kept in its author's form (design-own.ts) is
  // made whole instead.
  if (authorForm) return false;
  const lines = text.split("\n");
  if (lines.pop() !== "" || lines.includes("")) return false;
  const names = new Set(lines);
  if (names.size !== lines.length) return { duplicate: true };
  const appended = added.map(fileName);
  for (const name of appended) {
    if (names.has(name)) return { duplicate: true };
    names.add(name);
  }
  return {
    duplicate: false,
    text: appended.length
      ? text + appended.map((name) => name + "\n").join("")
      : undefined,
  };
}

/** `NextOrder` with the IDs of the pages left alone read from the rows a
 * page at a time and their file names checked in SQL: no list of every ID
 * is made. With the rows current and every changed ID well formed, a file
 * name is one ID's alone (`fileName` keeps every UTF-8 byte), so two
 * records naming one file share an ID. False when the IDs cannot be
 * checked so. */
function streamedOrder(
  db: Database,
  pages: readonly string[],
  after: ReadonlyMap<string, SplitPlan | null>,
  unchanged: readonly string[],
  changedIds: readonly string[],
  folder: FolderDigests,
  /** The order is known to be the folder's: only duplicates are checked. */
  sameOrder = false,
): NextOrder | false {
  const json = JSON.stringify(unchanged);
  const repeated =
    new Set(changedIds).size !== changedIds.length ||
    !!db
      .prepare(
        "SELECT 1 FROM plan_records WHERE document IN (SELECT value FROM json_each(?)) GROUP BY id HAVING count(*) > 1 LIMIT 1",
      )
      .get(json) ||
    !!db
      .prepare(
        "SELECT 1 FROM plan_records WHERE document IN (SELECT value FROM json_each(?)) AND id IN (SELECT value FROM json_each(?)) LIMIT 1",
      )
      .get(json, JSON.stringify(changedIds));
  if (repeated) return { duplicate: true };
  if (sameOrder) return { duplicate: false };
  const rows = db.prepare(
    "SELECT id FROM plan_records WHERE document = ? ORDER BY position",
  );
  rows.setReturnArrays(true);
  // Each ID's line, page by page, as `planOrder` writes it.
  function* lines() {
    for (const path of pages) {
      const split = after.get(path);
      if (split) for (const item of split.items) yield fileName(item.id) + "\n";
      else
        for (const row of rows.iterate(path) as Iterable<[string]>)
          yield fileName(row[0]) + "\n";
    }
  }
  const digest = createHash("sha256");
  for (const line of lines()) digest.update(line);
  if (digest.digest("hex") === folder.get("plan/order"))
    return { duplicate: false };
  return { duplicate: false, text: [...lines()].join("") };
}

/** `NextOrder` from every record ID listed at once. */
function wholeOrder(
  db: Database,
  fresh: boolean,
  pages: readonly string[],
  after: ReadonlyMap<string, SplitPlan | null>,
  text: (path: string) => string,
  folder: FolderDigests,
): NextOrder {
  const rows = db.prepare(
    "SELECT id FROM plan_records WHERE document = ? ORDER BY position",
  );
  const ids = pages.flatMap((path) =>
    after.has(path)
      ? after.get(path)!.items.map((i) => i.id)
      : fresh
        ? rows.all(path).map((r) => String(r.id))
        : (splitPlan(text(path))?.items.map((i) => i.id) ?? []),
  );
  if (new Set(ids.map(fileName)).size !== ids.length)
    return { duplicate: true };
  const order = planOrder(ids.map((id) => ({ id })));
  return {
    duplicate: false,
    text: fileDigest(order) === folder.get("plan/order") ? undefined : order,
  };
}

type Change = DesignData["changes"][number];
const designKinds = new Set(["plan-version", "code-link"]);

/** Each record's kind, by its ID (a record replaced by another included). */
function recordKinds(db: Database) {
  const current = db.prepare("SELECT kind FROM shared_record_ids WHERE id=?"),
    earlier = db.prepare(
      "SELECT kind FROM shared_record_lineage WHERE id=? LIMIT 1",
    );
  return (id: string) => {
    const row = current.get(id) ?? earlier.get(id);
    return row ? String(row.kind) : undefined;
  };
}

/** The plan versions, version entries (version and item) and code links
 * whose rows were added, changed or removed since the folder was held
 * (`rowTriggers`, `entryTriggers`). A version is also named for a change to
 * one of its entries (the triggers an older release reads). */
function touchedDesign(changed: readonly string[]) {
  const versions = new Set<string>(),
    links = new Set<string>(),
    entries: [string, string][] = [];
  for (const id of changed)
    if (id.startsWith(rowChange + "version:"))
      versions.add(id.slice(rowChange.length + 8));
    else if (id.startsWith(rowChange + "link:"))
      links.add(id.slice(rowChange.length + 5));
    else if (id.startsWith(entryChange))
      entries.push(
        JSON.parse(id.slice(entryChange.length)) as [string, string],
      );
  return { versions, links, entries };
}

/** Whether the store holds any plan version, entry, code link or design
 * record. */
function designRowsIn(db: Database) {
  const any = (table: string, where = "") =>
    !!db.prepare(`SELECT 1 FROM sqlite_master WHERE name=?`).get(table) &&
    !!db.prepare(`SELECT 1 FROM ${table} ${where} LIMIT 1`).get();
  return (
    any("plan_versions") ||
    any("plan_version_entries") ||
    any("code_links") ||
    any("shared_record_ids", "WHERE kind IN ('plan-version','code-link')") ||
    any("shared_record_lineage", "WHERE kind IN ('plan-version','code-link')")
  );
}
/** A recorded change's history file. */
function historyText(change: Change) {
  const [entry] = designDataText({
    planVersions: [],
    planVersionEntries: [],
    codeLinks: [],
    records: [],
    changes: [change],
  });
  return { path: entry![0], text: entry![1] };
}
/** Records which recorded changes are added or removed, so a save makes
 * only their history files. Made in its own transaction before a save
 * reads anything, so a change another writer adds meanwhile is recorded. */
export function trackDesignChanges(db: Database) {
  ensurePlanVersionTables(db);
  db.exec(`CREATE TABLE IF NOT EXISTS design_text_changes (id TEXT PRIMARY KEY);
    CREATE TRIGGER IF NOT EXISTS design_text_change_added AFTER INSERT ON recorded_changes
      BEGIN INSERT OR IGNORE INTO design_text_changes VALUES (NEW.id); END;
    CREATE TRIGGER IF NOT EXISTS design_text_change_removed AFTER DELETE ON recorded_changes
      BEGIN INSERT OR IGNORE INTO design_text_changes VALUES (OLD.id); END;
    ${rowTriggers("plan_versions", "version", "id")}
    ${rowTriggers("plan_version_entries", "version", "version")}
    ${rowTriggers("code_links", "link", "id")}
    ${entryTriggers}`);
}
/** Triggers recording each plan version entry added, changed or removed,
 * by its version and item, as `row:entry:["<version>","<item>"]`, so a save
 * makes only the entries that changed. Beside `rowTriggers`'s (by version),
 * which an older release reads. */
const entryChange = "row:entry:";
const entryTriggers = ["INSERT", "UPDATE", "DELETE"]
  .map((event) => {
    const rows = (
      event === "INSERT"
        ? ["NEW"]
        : event === "DELETE"
          ? ["OLD"]
          : ["NEW", "OLD"]
    ).map((row) => {
      const id = `'${entryChange}' || json_array(${row}.version, ${row}.item)`;
      return `INSERT INTO design_text_changes SELECT ${id} WHERE NOT EXISTS (SELECT 1 FROM design_text_changes WHERE id = ${id});`;
    });
    return `CREATE TRIGGER IF NOT EXISTS design_text_entries_${event.toLowerCase()} AFTER ${event} ON plan_version_entries BEGIN ${rows.join(" ")} END;`;
  })
  .join("\n");
/** Triggers recording each row of `table` added, changed or removed, as
 * `row:<kind>:<its column>`: a plan version by its ID (an entry by its
 * version's), a code link by its ID. Any writer's change is recorded, an
 * older release's too. */
const rowTriggers = (table: string, kind: string, column: string) =>
  ["INSERT", "UPDATE", "DELETE"]
    .map((event) => {
      const rows = (
        event === "INSERT"
          ? ["NEW"]
          : event === "DELETE"
            ? ["OLD"]
            : ["NEW", "OLD"]
      ).map((row) => {
        // No conflict to resolve: an outer statement's own conflict policy
        // would replace a trigger's (an upsert's).
        const id = `'${rowChange}${kind}:' || ${row}.${column}`;
        return `INSERT INTO design_text_changes SELECT ${id} WHERE NOT EXISTS (SELECT 1 FROM design_text_changes WHERE id = ${id});`;
      });
      return `CREATE TRIGGER IF NOT EXISTS design_text_${table}_${event.toLowerCase()} AFTER ${event} ON ${table} BEGIN ${rows.join(" ")} END;`;
    })
    .join("\n");
const rowChange = "row:";
/** A plan version's files as the folder now holds them. */
const versionFile = /^versions\/[^/]+\/(version\.json|entries\/[^/]+\.json)$/;
export const tracksDesignChanges = (db: Database) =>
  !!db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE name='design_text_entries_delete'",
    )
    .get();

/** The recorded changes added or removed since the folder was held, as
 * far as they are recorded: read before the rows they cover. */
export const trackedChanges = (db: Database): string[] =>
  tracksDesignChanges(db)
    ? db
        .prepare("SELECT id FROM design_text_changes")
        .all()
        .map((row) => String(row.id))
    : [];

/** Forgets the tracked changes a save has made the folder hold (`seen`, or
 * every one when the folder was loaded in the same transaction). */
export function forgetDesignChanges(
  db: Database,
  seen: readonly string[] | "all",
) {
  if (!tracksDesignChanges(db)) return;
  if (seen === "all") db.exec("DELETE FROM design_text_changes");
  else {
    const forget = db.prepare("DELETE FROM design_text_changes WHERE id=?");
    for (const id of seen) forget.run(id);
  }
}
