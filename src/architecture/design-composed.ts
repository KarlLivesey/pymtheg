// SPDX-License-Identifier: MIT
/** A design put together from two changes (design-together.ts) goes into the
 * store first, over the folder as it was read: the store then holds a change
 * the folder lacks, as after any save, and the folder is written, or a write
 * that stopped is finished, as after any save (design-save.ts). */
import { isFileError } from "../shared/file-errors.js";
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
  written,
  writtenRevision,
} from "./design-marks.js";
import { storeDesignContent, storeHeadDocuments } from "./design-next.js";
import { writeOwn } from "./design-own.js";
import { designText, parseDesignText, type DesignText } from "./design-text.js";
import { ArchitectureConflict, sourceRegistry } from "./import-merge.js";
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

const label = "Put together with .pymtheg/design",
  longestLabel = 160;
/** The name of the step in the history: also where a record that had to give
 * way to another says which ID it had. As many as there is room for; the
 * answer to the choice names them all. */
function labelOf(moved: readonly { name: string; to: string }[]) {
  if (!moved.length) return label;
  let named = "";
  for (const [i, { name, to }] of moved.entries()) {
    const next = `${named}${i ? ", " : ""}the new ${name} is ${to}`,
      left = moved.length - i - 1;
    const said = `${label}: ${next}${left ? ` and ${left} more` : ""}`;
    if (said.length > longestLabel)
      return i
        ? `${label}: ${named} and ${moved.length - i} more`
        : `${label}: ${moved.length} new with another ID`;
    named = next;
  }
  return `${label}: ${named}`;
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

/** The files in which one text differs from another. */
type Changes = (readonly [path: string, text: string | null])[];
const changesTo = (text: DesignText, from: DesignText): Changes =>
  [...new Set([...text.keys(), ...from.keys()])]
    .filter((path) => text.get(path) !== from.get(path))
    .map((path) => [path, text.get(path) ?? null] as const);
function changed(from: DesignText, changes: Changes): DesignText {
  const text: DesignText = new Map(from);
  for (const [path, now] of changes)
    if (now === null) text.delete(path);
    else text.set(path, now);
  return text;
}
const storeText = (store: ArchitectureStore): DesignText =>
  new Map(designText(storeDesignContent(store)));

/** A choice between its two steps (`composing`): what is still to be saved,
 * and the way back. */
interface Half {
  label: string;
  /** The folder the choice was made over. */
  folder: string;
  /** The one the store held then: with another, an older release, which does
   * not know this mark, has gone on from the first step. */
  held: string | undefined;
  /** From the first step to the end, and to the plan before the choice. */
  rest: Changes;
  back: Changes;
  lost: readonly NotKept[];
  /** The files that stay as they are (`keptAsWritten`). */
  own: [path: string, digest: string][];
}

/** Saves `text`, with `first` as a step in the history before it. Until the
 * end is saved the folder and the store stay marked as apart, so a stop
 * between the two goes on, or back, from there (`finishComposed`). */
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
  const name = labelOf(moved),
    own = keptAsWritten(store, state, text);
  if (!first) return saveEnd(store, manifest, state, text, name, lost, own);
  const half: Half = {
    label: name,
    folder: stateDigest(state),
    held: meta(store, written),
    rest: changesTo(text, first),
    back: changesTo(storeText(store), first),
    lost,
    own: [...own],
  };
  await saveOver(store, label, first, { [composing]: JSON.stringify(half) });
  const refused = await finishComposed(store, manifest, state);
  if (refused)
    throw new ArchitectureConflict(
      `This choice could not be kept: ${refused.message} The plan is as it was before, and waits for a choice as before.`,
      { cause: refused },
    );
}

const isStoreError = (error: unknown) =>
  /^(?:ERR_SQLITE|ABORT_ERR|disk-full)/.test(
    String((error as { code?: unknown }).code),
  );

/** Test seam: called before the second step of a choice is saved. */
export const composedHooks: { beforeEnd?: (() => void) | undefined } = {};

/** Goes on where `saveComposed` stopped between its two steps. Where that is
 * refused, or the folder is another by now, the plan is made again what it was
 * before the choice: the question is then asked again, and nothing is stuck.
 * Returns why it was refused. */
export async function finishComposed(
  store: ArchitectureStore,
  manifest: Manifest,
  state: FolderState,
): Promise<Error | undefined> {
  const held = meta(store, composing);
  if (held === undefined) return undefined;
  const half = JSON.parse(held) as Half,
    { label: name, folder, rest, back, lost } = half;
  if (meta(store, written) !== half.held)
    return void (await setMeta(store, { [composing]: null }));
  const first = storeText(store);
  let refused: Error | undefined;
  if (stateDigest(state) === folder)
    try {
      composedHooks.beforeEnd?.();
      const text = changed(first, rest);
      const own = new Map(half.own);
      await saveEnd(store, manifest, state, text, name, lost, own);
      return undefined;
    } catch (error) {
      // A full disk, or a store in use: the next command goes on.
      if (isFileError(error) || isStoreError(error)) throw error;
      refused = error as Error;
    }
  await saveOver(store, `${label}: taken back`, changed(first, back), {
    [composing]: null,
  });
  return refused;
}

/** The files that stay as they are though the store would write them otherwise,
 * each with the digest of what it would write. */
function keptAsWritten(
  store: ArchitectureStore,
  state: FolderState,
  text: DesignText,
) {
  const own = new Map<string, string>();
  for (const [path, made] of designText(parsed(store, text).shared)) {
    const file = state.get(path)?.text;
    if (file !== undefined && file !== made && file === text.get(path))
      own.set(path, fileDigest(made));
  }
  return own;
}

/** Saves what a choice ends in: the store and the folder were then last the
 * same at the folder as it was read. A mark of a write that stopped part way
 * (`writing`) stays until the save that follows: the folder has some of it. */
async function saveEnd(
  store: ArchitectureStore,
  manifest: Manifest,
  state: FolderState,
  text: DesignText,
  name: string,
  lost: readonly NotKept[],
  own: ReadonlyMap<string, string>,
) {
  const digest = stateDigest(state);
  const marks = {
    [composing]: null,
    [written]: digest,
    [writtenRevision]: null,
    [heldRule]: loadRule,
    [heldRender]: null,
    [loadedFolder]: null,
    [loading]: null,
    ...(lost.length
      ? {
          [leftOut]: JSON.stringify([
            { at: new Date().toISOString(), items: lost },
            ...notKeptSoFar(store),
          ]),
        }
      : {}),
  };
  await saveOver(store, name, text, marks, () => {
    writeManifest(store.db, manifest, manifestOf(state), digest);
    writeOwn(store.db, digest, { all: true, put: own });
  });
}

/** Saves `text` in one transaction with `marks` and `also`, as a change the
 * folder lacks. */
async function saveOver(
  store: ArchitectureStore,
  name: string,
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
      name,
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
