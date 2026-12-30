// SPDX-License-Identifier: MIT
/** Two versions of the plan beside each other: the documents by their stored
 * hashes, with the text of those alone that differ, and the records where they
 * are asked for, which walks through both versions. */
import type { TakenBack } from "../shared/plan-changes.js";
import type { DocumentChange, PlanCompared } from "../shared/plan-compared.js";
import { object } from "../shared/guards.js";
import { changedText } from "./diff.js";
import { compareArchitecture } from "./model.js";
import { usesOf } from "./planning-integrity.js";
import { restoredDesign, type DocumentsOf } from "./restored-design.js";
import type { ArchitectureDocument } from "./schema.js";
import {
  findStoreDocument,
  readStoreRevisionView,
  storeActiveRevisionId,
  type ArchitectureStore,
} from "./store.js";

/** So many of each are sent: of more it is said how many. */
const most = 200;

export interface PlanComparedAsk {
  current: string;
  /** Else with the plan of today, as it is when this is read. */
  previous?: string | undefined;
  withRecords: boolean;
}
/** None where one of them is no version of the plan. */
export async function planCompared(
  store: ArchitectureStore,
  { current, withRecords, ...ask }: PlanComparedAsk,
): Promise<PlanCompared | undefined> {
  const previous = ask.previous ?? storeActiveRevisionId(store) ?? "";
  const [now, was] = [current, previous].map((id) => hashesOf(store, id)) as [
    Map<string, string>,
    Map<string, string>,
  ];
  if (!now.size || !was.size) return undefined;
  /** Somebody wrote it, in one of the two at least. */
  const isWritten = (path: string) =>
      [current, previous].some((id) => {
        const document = findStoreDocument(store, id, path);
        return !!document && !isOwn(document);
      }),
    different = [...now.keys()].filter(
      (path) => now.get(path) !== was.get(path) && isWritten(path),
    ),
    gone = [...was.keys()].filter((path) => !now.has(path) && isWritten(path));
  const text = (id: string, path: string) =>
    findStoreDocument(store, id, path)?.text ?? "";
  const records = withRecords
    ? await recordsCompared(store, current, previous)
    : undefined;
  return {
    previous,
    ...(records ? { records } : {}),
    documents: {
      count: different.length,
      first: different.slice(0, most).map(
        (path): DocumentChange => ({
          path,
          ...changedText(text(previous, path), text(current, path)),
        }),
      ),
      removed: { count: gone.length, first: gone.slice(0, most) },
    },
  };
}

const hashesOf = ({ db }: ArchitectureStore, id: string) =>
  new Map(
    db
      .prepare(
        "SELECT d.path, d.hash FROM checkpoints AS c JOIN documents AS d ON d.revision = c.snapshot WHERE c.id = ? ORDER BY d.path",
      )
      .all(id)
      .map(({ path, hash }) => [String(path), String(hash)]),
  );

/** What Pymtheg keeps for itself, by what it says that it is: pages of a plan,
 * whose records are told by themselves, and its notes of imports and headings.
 * Those of another plan came with it and lie on other paths. */
const ownSchemas = new Set([
  "pymtheg.plan/v1",
  "pymtheg.sources/v1",
  "pymtheg.import/v1",
  "pymtheg.heading-identities/v1",
]);
function isOwn({ path, text }: ArchitectureDocument) {
  // Mostly this is enough; a text with an escape may spell it otherwise.
  if (!path.endsWith(".json") || !/"pymtheg\.|\\/.test(text)) return false;
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    return object(value) && ownSchemas.has(String(value.schema));
  } catch {
    return false;
  }
}

/** The records that are different between two versions, all of them. */
async function recordsBeside(
  store: ArchitectureStore,
  current: string,
  previous: string,
) {
  const now = await readStoreRevisionView(store, current),
    was = await readStoreRevisionView(store, previous);
  if (!now || !was) return undefined;
  // A heading is a line of its document and is told with it, and an owner is
  // but a name that records have.
  const records = (ids: string[]) =>
    ids.filter((id) => !/^(heading|owner):/.test(id));
  const { added, changed, removed } = compareArchitecture(now, was),
    named = (view: typeof now) => (id: string) => ({
      id,
      title: view.withId(id).at(-1)?.name ?? id,
    }),
    documentIn = (view: typeof now) => (id: string) =>
      view.withId(id).at(-1)?.document ?? "";
  return {
    ...{ added: records(added), changed: records(changed) },
    removed: records(removed),
    ...{ nameNow: named(now), nameBefore: named(was) },
    ...{ documentNow: documentIn(now), documentBefore: documentIn(was) },
  };
}
async function recordsCompared(
  store: ArchitectureStore,
  current: string,
  previous: string,
): Promise<PlanCompared["records"]> {
  const beside = await recordsBeside(store, current, previous);
  if (!beside) return undefined;
  const { added, changed, removed, nameNow, nameBefore } = beside;
  return {
    added: firstOf(added, nameNow),
    changed: firstOf(changed, nameNow),
    removed: firstOf(removed, nameBefore),
  };
}
const firstOf = <T>(ids: string[], named: (id: string) => T) => ({
  count: ids.length,
  first: ids.slice(0, most).map(named),
});

/** What taking the plan to a version of it would do to its records; none where
 * that is none of its versions. */
export async function takenBack(
  store: ArchitectureStore,
  save: string,
): Promise<TakenBack | undefined> {
  // Read first: where another is saved meanwhile, that one is refused.
  const active = storeActiveRevisionId(store) ?? "",
    versionOf = (id: string): DocumentsOf => ({
      ...{ id, paths: [...hashesOf(store, id).keys()] },
    }),
    [head, target] = [versionOf(active), versionOf(save)],
    beside = target.paths.length
      ? await recordsBeside(store, save, active)
      : undefined;
  if (!beside) return undefined;
  // It is not quite that version: some documents stay as they are today.
  const { current, restored } = restoredDesign(store, head, target),
    today = new Map(current.map(({ path, text }) => [path, text])),
    staying = new Set(
      restored
        .filter(({ path, text }) => today.get(path) === text)
        .map(({ path }) => path),
    ),
    then = new Set(restored.map(({ path }) => path));
  const { nameBefore, documentNow, documentBefore } = beside,
    comes = (id: string) => {
      const path = documentNow(id);
      return then.has(path) && !staying.has(path);
    },
    removed = beside.removed.filter((id) => !staying.has(documentBefore(id)));
  return {
    active,
    changed: beside.changed.filter(comes).length,
    back: beside.added.filter(comes).length,
    gone: firstOf(removed, nameBefore),
    inUse: usesOf(store.db, removed).map(({ id }) => ({
      ...nameBefore(id),
      id: id.slice(5),
    })),
  };
}
