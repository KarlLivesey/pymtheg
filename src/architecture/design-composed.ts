// SPDX-License-Identifier: MIT
/** A design put together from two changes (design-together.ts) goes into the
 * store first, over the folder as it was read: the store then holds a change
 * the folder lacks, as after any save, and the folder is written, or a write
 * that stopped is finished, as after any save (design-sync.ts). */
import { loadSource } from "./design-contained-edit.js";
import { localPaths, withLocalDesign } from "./design-local.js";
import {
  fileDigest,
  manifestOf,
  stateDigest,
  writeManifest,
  type FolderState,
  type Manifest,
} from "./design-folder.js";
import {
  composing,
  dirty,
  heldPlan,
  heldRender,
  heldRule,
  leftOut,
  loadedFolder,
  loading,
  loadRule,
  meta,
  setMeta,
  tracked,
  writeMetaValues,
  writing,
  written,
  writtenRevision,
} from "./design-marks.js";
import { storeDesignContent, storeHeadDocuments } from "./design-next.js";
import { writeOwn } from "./design-own.js";
import { designText, parseDesignText, type DesignText } from "./design-text.js";
import { sourceRegistry } from "./import-merge.js";
import type { ArchitectureDocument } from "./schema.js";
import { replaceDesignData } from "./store-design.js";
import {
  keepStoreCheckpoint,
  storeActiveRevisionId,
  type ArchitectureStore,
} from "./store.js";

/** An entry of a version or a code link that was not kept: the history has the
 * texts of records and documents only, so it is kept beside the choice. */
export interface NotKept {
  side: "saved" | "files";
  path: string;
  /** What it says, in words. */
  said: string;
  text: string;
}
/** One choice and what was not kept by it. */
export interface NotKeptOnce {
  at: string;
  items: NotKept[];
}
/** All that was not kept so far, the last choice first. */
export const notKeptSoFar = (store: ArchitectureStore) =>
  JSON.parse(meta(store, leftOut) ?? "[]") as NotKeptOnce[];

/** The name of the step in the history: also where a record that had to give
 * way to another says which ID it had. */
function labelOf(moved: readonly { name: string; to: string }[]) {
  const label = "Put together with .pymtheg/design";
  if (!moved.length) return label;
  const more = moved.length > 3 ? ` and ${moved.length - 3} more` : "";
  return `${label}: ${moved
    .slice(0, 3)
    .map(({ name, to }) => `the new ${name} is ${to}`)
    .join(", ")}${more}`;
}

function parsed(store: ArchitectureStore, text: DesignText) {
  // Private sources' documents are this store's own and stay.
  const local = storeHeadDocuments(store);
  const shared = parseDesignText(
    text,
    localPaths(
      sourceRegistry(local),
      local.map(({ path }) => path),
    ),
  );
  return {
    documents: withLocalDesign(shared.documents, local),
    design: shared.design,
    shared,
  };
}
/** The documents a save of `text` would hold. */
export const composedDocuments = (
  store: ArchitectureStore,
  text: DesignText,
): ArchitectureDocument[] => parsed(store, text).documents;

/** Saves `text`, with `first` as a step in the history before it. The choice
 * is kept with that step: one that stops between the two goes on to `text`. */
export async function saveComposed(
  store: ArchitectureStore,
  manifest: Manifest,
  state: FolderState,
  text: DesignText,
  first: DesignText | null,
  lost: readonly NotKept[],
  /** The records that got another ID. */
  moved: readonly { name: string; to: string }[],
) {
  const digest = stateDigest(state),
    label = labelOf(moved);
  // The files that stay as they are though the store would write them otherwise.
  const own = new Map<string, string>();
  for (const [path, made] of designText(parsed(store, text).shared)) {
    const file = state.get(path)?.text;
    if (file !== undefined && file !== made && file === text.get(path))
      own.set(path, fileDigest(made));
  }
  const hold = () => {
    writeManifest(store.db, manifest, manifestOf(state), digest);
    writeOwn(store.db, digest, { all: true, put: own });
  };
  const held = {
    [written]: digest,
    [writtenRevision]: null,
    [heldRule]: loadRule,
    [heldRender]: null,
    [loadedFolder]: null,
    [loading]: null,
    [writing]: null,
    ...(lost.length
      ? {
          [leftOut]: JSON.stringify([
            { at: new Date().toISOString(), items: lost },
            ...notKeptSoFar(store),
          ]),
        }
      : {}),
  };
  if (!first) return saveOver(store, label, text, held, hold);
  const rest = [...new Set([...text.keys(), ...first.keys()])]
    .filter((path) => text.get(path) !== first.get(path))
    .map((path) => [path, text.get(path) ?? null] as const);
  await saveOver(
    store,
    labelOf([]),
    first,
    { ...held, [composing]: JSON.stringify({ label, rest } satisfies Rest) },
    hold,
  );
  await finishComposed(store);
}

/** The second of its steps: the files in which it differs from the first. */
interface Rest {
  label: string;
  rest: (readonly [path: string, text: string | null])[];
}

/** Goes on where `saveComposed` stopped between its two steps. Returns whether
 * it had. */
export async function finishComposed(store: ArchitectureStore) {
  const held = meta(store, composing);
  if (held === undefined) return false;
  const { label, rest } = JSON.parse(held) as Rest;
  const text: DesignText = new Map(designText(storeDesignContent(store)));
  for (const [path, now] of rest)
    if (now === null) text.delete(path);
    else text.set(path, now);
  await saveOver(store, label, text, { [composing]: null });
  return true;
}

/** Saves `text` in one transaction with `marks` and `also`, as a change the
 * folder lacks. */
async function saveOver(
  store: ArchitectureStore,
  label: string,
  text: DesignText,
  marks: Record<string, string | null>,
  also?: () => void,
) {
  const { documents, design } = parsed(store, text);
  const finish = () => {
    replaceDesignData(store.db, design);
    also?.();
  };
  const all = { ...marks, [dirty]: "1", [tracked]: null, [heldPlan]: null };
  let ended = false;
  if (documents.length)
    await keepStoreCheckpoint(
      store,
      label,
      loadSource,
      documents,
      undefined,
      storeActiveRevisionId(store) ?? null,
      {
        skipUnchanged: true,
        atCommit: () => {
          finish();
          writeMetaValues(store, all);
          ended = true;
        },
      },
    );
  // The documents are as they were: the rest is saved on its own.
  if (!ended) await setMeta(store, all, finish);
}
