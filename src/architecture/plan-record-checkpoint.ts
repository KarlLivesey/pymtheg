// SPDX-License-Identifier: MIT
/** Read the pages a record edit needs and save the change against that revision. */
import type { StudioService } from "../studio/service.js";
import { lockError, projectRoot, withStore } from "./code-links-store.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  ArchitectureConflict,
  DocumentChanged,
  nativePlanDocuments,
  nativePlanPath,
  retryableWhenStale,
  sourceRegistryPath,
  StaleRevision,
  withNativeDocuments,
} from "./import-merge.js";
import { readWhileCurrent } from "./native-rows.js";
import { nativeSql, pageText, planPagesFor } from "./plan-pages.js";
import { bare } from "./plan-records-read.js";
import { exactBody, factsRule, planRowsFresh } from "./plan-rows.js";
import { readPlanDocument, type PlanSnapshot } from "./plan-snapshot.js";
import { PlanVersionError } from "./plan-versions.js";
import { renameInGates } from "./review-gate.js";
import type { ArchitectureDocument, PlanItem } from "./schema.js";
import type { CheckpointOptions } from "./store-content.js";
import { documentHash } from "./stored-document.js";
import {
  storeActiveRevisionId,
  storeDocumentHashes,
  type ArchitectureStore,
} from "./store.js";

/** What a write of the plan's records uses from its caller. */
export type RecordWriteInput = CodeLinkOptions & {
  studio?: StudioService;
  source?: string;
};

/** A record an imported plan document defines alone, where it is. */
export interface ImportedRecord {
  item: PlanItem;
  document: string;
  position: number;
}

/** The native plan's pages a change reads (`documents`, its paths): those
 * holding a record `named` (every definition), or one whose text names a
 * record `renamed` away (a link, parent or baseline), from the rows. */
function touchedPages(
  store: ArchitectureStore,
  documents: readonly string[],
  named: readonly string[],
  renamed: readonly string[],
): { pages: Set<string>; named: Set<string> } {
  const native = nativeSql(documents, "document");
  const holding = store.db.prepare(
    `SELECT DISTINCT document FROM plan_records WHERE id = ? AND ${native}`,
  );
  const naming = store.db.prepare(
    `SELECT DISTINCT document FROM plan_records WHERE ${native} AND instr(${exactBody("plan_records")}, ?) > 0`,
  );
  const pages = new Set<string>(),
    held = new Set<string>();
  for (const id of new Set(named.map(bare)))
    for (const r of holding.all(id)) {
      pages.add(String(r.document));
      held.add(id);
    }
  for (const id of new Set(renamed.map(bare)))
    for (const r of naming.all(JSON.stringify("plan:" + id)))
      pages.add(String(r.document));
  return { pages, named: held };
}

/** Whether the rows hold every native page of `revision` as it is: a
 * page's facts (`factsRule`) at its content's hash, which the rows keep for
 * a page they read as a plan. A page they could not read so (a plan
 * spelt otherwise, or not a valid plan) is read with the whole plan. */
function pagesProjected(
  store: ArchitectureStore,
  revision: string,
  documents: readonly string[],
): boolean {
  // A store an earlier version wrote, opened only to read, keeps none.
  if (
    !store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE name = 'plan_documents'")
      .get()
  )
    return false;
  const hashes = storeDocumentHashes(store, revision);
  const facts = new Map(
    store.db
      .prepare(
        `SELECT document, hash FROM plan_documents WHERE rule = ? AND ${nativeSql(documents, "document")}`,
      )
      .all(factsRule)
      .map((r) => [String(r.document), String(r.hash)] as const),
  );
  return documents.every((path) => facts.get(path) === hashes.get(path));
}

/** A plan read in part (`readPlanDocument` with pages), with where its
 * records sit in the whole plan and the parents its records reach outside
 * it, from the rows. */
function partOfPlan(
  store: ArchitectureStore,
  read: PlanSnapshot,
): PlanSnapshot {
  const layout = read.layout ?? [];
  const native = nativeSql(
    layout.map((d) => d.path),
    "document",
  );
  const sizes = new Map(
    store.db
      .prepare(
        `SELECT document, count(*) AS n FROM plan_records WHERE ${native} GROUP BY document`,
      )
      .all()
      .map((r) => [String(r.document), Number(r.n)] as const),
  );
  // Each page read: where its records start in the part and in the whole.
  const spans: { at: number; whole: number; length: number }[] = [];
  const starts = new Map<string, number>();
  let at = 0,
    whole = 0;
  for (const d of layout) {
    const length = d.ids?.length ?? sizes.get(d.path) ?? 0;
    starts.set(d.path, whole);
    if (d.ids) {
      spans.push({ at, whole, length });
      at += length;
    }
    whole += length;
  }
  const positionOf = (index: number) => {
    const span = spans.find((s) => index >= s.at && index < s.at + s.length);
    return span ? span.whole + index - span.at : whole + index - at;
  };
  // Parents outside the part: the last definition with one, as a map of
  // the whole plan's parents keeps it.
  const parentOf = store.db.prepare(
    `SELECT parent, document, position FROM plan_records WHERE id = ? AND ${native} AND parent IS NOT NULL AND parent <> '' ORDER BY document DESC, position DESC LIMIT 1`,
  );
  const held = new Set(read.plan.items.map((i) => "plan:" + i.id));
  const parentsOutside = new Map<
    string,
    { parent: string; position: number }
  >();
  const pending = read.plan.items.flatMap((i) => (i.parent ? [i.parent] : []));
  while (pending.length) {
    const id = pending.pop()!;
    if (held.has(id) || parentsOutside.has(id) || !id.startsWith("plan:"))
      continue;
    const row = parentOf.get(id.slice(5));
    if (typeof row?.parent !== "string") continue;
    parentsOutside.set(id, {
      parent: row.parent,
      position: (starts.get(String(row.document)) ?? 0) + Number(row.position),
    });
    pending.push(row.parent);
  }
  return { ...read, positionOf, parentsOutside };
}

/** The head plan to change, and for the IDs `named` that it does not hold,
 * the imported plan documents that define each (`elsewhere`) and the record
 * where exactly one does (`imported`). */
export async function planToChange(
  input: RecordWriteInput,
  named: readonly string[] = [],
  /** Read only the pages the change touches (`touchedPages`): those
   * holding a record `named`, or one that names a record `renamed` away. */
  part?: { renamed: readonly string[] },
) {
  const root = await projectRoot(input.root);
  const elsewhere = new Map<string, string[]>();
  const imported = new Map<string, ImportedRecord>();
  const snapshot = await withStore(
    root,
    false,
    input.writer,
    (store): PlanSnapshot => {
      // The pages chosen from rows of the revision read, while they are
      // (else the plan is read whole); the records named that the rows hold.
      let held: ReadonlySet<string> = new Set();
      const revision = store && storeActiveRevisionId(store);
      const pages =
        part && store && revision
          ? (documents: readonly string[]) => {
              const chosen = readWhileCurrent(
                store.db,
                () =>
                  planRowsFresh(store.db) &&
                  storeActiveRevisionId(store) === revision,
                () =>
                  pagesProjected(store, revision, documents)
                    ? touchedPages(store, documents, named, part.renamed)
                    : null,
              )?.value;
              if (!chosen) return null;
              held = chosen.named;
              return chosen.pages;
            }
          : undefined;
      let read = readPlanDocument(store, pages);
      // A named record the rows hold that the pages read lack: the plan
      // moved between, so it is read whole.
      if (
        read &&
        [...held].some((id) => !read!.plan.items.some((i) => i.id === id))
      )
        read = readPlanDocument(store);
      const snapshot = (store && read?.layout?.some((d) => !d.ids)
        ? partOfPlan(store, read)
        : read) ?? {
        revision: (store && storeActiveRevisionId(store)) ?? "",
        plan: { schema: "pymtheg.plan/v1", items: [] },
      };
      if (!store || !planRowsFresh(store.db)) return snapshot;
      const native = new Set(snapshot.plan.items.map((i) => i.id));
      const rows = store.db.prepare(
        `SELECT document, position, body FROM plan_records WHERE id = ? AND NOT ${nativeSql(
          (snapshot.layout ?? []).map((d) => d.path),
          "document",
        )} ORDER BY document, position`,
      );
      for (const id of new Set(named.map(bare)))
        if (!native.has(id)) {
          const found = rows.all(id);
          const documents = [...new Set(found.map((r) => String(r.document)))];
          if (documents.length) elsewhere.set(id, documents);
          if (found.length === 1)
            imported.set(id, {
              item: JSON.parse(String(found[0]!.body)) as PlanItem,
              document: String(found[0]!.document),
              position: Number(found[0]!.position),
            });
        }
      return snapshot;
    },
  );
  return { root, snapshot, elsewhere, imported };
}

/** Saves the plan with `items` as one checkpoint, with `inTransaction`
 * written in the same transaction: a refusal there saves neither. */
export async function saveRecords(
  input: RecordWriteInput,
  root: string,
  snapshot: PlanSnapshot,
  items: PlanItem[],
  label: string,
  inTransaction: NonNullable<CheckpointOptions["inTransaction"]>,
  /** Records renamed by this save (`renameFrom`): the review gates that
   * name them follow, in the same checkpoint. */
  renames: readonly { from: string; to: string }[] = [],
): Promise<string> {
  const fields = { ...snapshot.plan } as Record<string, unknown>;
  delete fields.items;
  // A plan past one page, or already kept in pages, is written by page
  // (plan-pages.ts): only the pages whose text changes, in one checkpoint.
  const paged = planPagesFor(
    snapshot.layout ?? [],
    items,
    fields,
    new Map(snapshot.plan.items.map((i) => [i.id, i])),
    new Set(snapshot.taken),
  );
  const held = new Map((snapshot.layout ?? []).map((d) => [d.path, d.hash]));
  const changed = paged?.pages
    .filter((p) => p.changed)
    .map((p) => ({ path: p.path, text: pageText(fields, p.items) }));
  // The edit's own document: a changed page, else one the change removes
  // (saved empty, then removed with the rest), so no unchanged page is
  // written again.
  const removedPage = paged?.remove.find((p) => p !== nativePlanPath);
  const primary = paged
    ? (changed![0] ??
      (removedPage
        ? { path: removedPage, text: pageText(fields, []) }
        : {
            path: paged.pages[0]!.path,
            text: pageText(fields, paged.pages[0]!.items),
          }))
    : undefined;
  const pageEdits = (documents: ArchitectureDocument[]) => {
    if (!paged) return documents;
    const nativeNow = new Set(
      nativePlanDocuments(
        documents.map((d) => d.path),
        () => documents.find((d) => d.path === sourceRegistryPath)?.text,
      ),
    );
    // Written from the plan as read (the edited page is checked by the
    // edit itself, and here already holds its new text): any native plan document changed since
    // is a lost race, made again from a fresh read.
    for (const d of documents)
      if (
        d.path !== primary!.path &&
        (held.has(d.path) || nativeNow.has(d.path)) &&
        held.get(d.path) !== documentHash(undefined, d)
      )
        throw new StaleRevision(
          "The plan changed while these records were prepared.",
        );
    // A page removed since is a lost race too (written again, it would
    // bring back what the other writer removed).
    for (const path of held.keys())
      if (!documents.some((d) => d.path === path))
        throw new StaleRevision(
          "The plan changed while these records were prepared.",
        );
    const replaced = new Map(changed!.map((p) => [p.path, p.text]));
    const gone = new Set(paged.remove);
    const kept = documents
      .filter((d) => !gone.has(d.path))
      .map((d) =>
        replaced.has(d.path)
          ? { path: d.path, text: replaced.get(d.path)! }
          : d,
      );
    const added = changed!
      .filter((p) => !documents.some((d) => d.path === p.path))
      .map(({ path, text }) => ({ path, text }));
    return withNativeDocuments([...kept, ...added], paged.paths);
  };
  const studio = await import("../studio/service.js");
  const service = input.studio ?? studio.createStudioService(root);
  try {
    const saved = await studio.editArchitectureDocument(
      service,
      snapshot.revision,
      primary?.path ?? nativePlanPath,
      primary?.text ?? pageText(snapshot.plan, items),
      label,
      input.signal ?? new AbortController().signal,
      false,
      inTransaction,
      input.source,
      paged || renames.length
        ? (documents) => {
            const next = pageEdits(documents);
            return renames.length ? renameInGates(next, renames) : next;
          }
        : undefined,
    );
    return saved.id;
  } catch (error) {
    const mapped = lockError(error);
    if (mapped !== error) throw mapped;
    if (error instanceof ArchitectureConflict) {
      // The plan text was made from `snapshot`: a plan document changed
      // since is a lost race for it, made again from a fresh read.
      const cause =
        error instanceof DocumentChanged
          ? new StaleRevision(error.message)
          : error;
      throw retryableWhenStale(
        new PlanVersionError(
          "conflict",
          cause instanceof StaleRevision
            ? "The plan changed while these records were prepared; nothing was saved. Read the version again and retry."
            : error.message,
        ),
        cause,
      );
    }
    throw error;
  } finally {
    if (!input.studio) await studio.close(service);
  }
}
