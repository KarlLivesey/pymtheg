// SPDX-License-Identifier: MIT
/** Two versions of the plan beside each other: the documents by their stored
 * hashes, with the text of those alone that differ, and the records where they
 * are asked for, which walks through both versions. */
import type { DocumentChange, PlanCompared } from "../shared/plan-compared.js";
import { object } from "../shared/guards.js";
import { changedText } from "./diff.js";
import { compareArchitecture } from "./model.js";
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

async function recordsCompared(
  store: ArchitectureStore,
  current: string,
  previous: string,
): Promise<PlanCompared["records"]> {
  const now = await readStoreRevisionView(store, current),
    was = await readStoreRevisionView(store, previous);
  if (!now || !was) return undefined;
  const { added, changed, removed } = compareArchitecture(now, was);
  const firstOf = (ids: string[], view: typeof now) => {
    // A heading is a line of its document and is told with it, and an owner is
    // but a name that records have.
    const records = ids.filter((id) => !/^(heading|owner):/.test(id));
    return {
      count: records.length,
      first: records.slice(0, most).map((id) => ({
        id,
        title: view.withId(id).at(-1)?.name ?? id,
      })),
    };
  };
  return {
    added: firstOf(added, now),
    changed: firstOf(changed, now),
    removed: firstOf(removed, was),
  };
}
