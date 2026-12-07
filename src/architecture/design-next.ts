// SPDX-License-Identifier: MIT
/** The design text a store's head and design data give, as each file's
 * digest with its text made on demand: in full, or from what changed since
 * the folder was last held, reading only documents whose file differs. */
import { designFolderFiles } from "../storage/layout.js";
import { fileDigest, type FolderState } from "./design-folder.js";
import {
  designDataText,
  designText,
  documentText,
  type DesignContent,
  type DesignText,
} from "./design-text.js";
import { nativePlanPath } from "./import-merge.js";
import { exportDesignData } from "./store-design.js";
import {
  readStoreDocument,
  storeActiveRevisionId,
  storeDocumentHashes,
  storeDocumentPaths,
  type ArchitectureStore,
} from "./store.js";

/** The store's head documents and design data. */
export function storeDesignContent(store: ArchitectureStore): DesignContent {
  const head = storeActiveRevisionId(store);
  return {
    documents: head
      ? storeDocumentPaths(store, head).map((path) =>
          readStoreDocument(store, head, path),
        )
      : [],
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
  return {
    digests: digestsOf(files),
    textOf: (path) => files.get(path)!,
    empty: empty(content),
    plan:
      (head && storeDocumentHashes(store, head).get(nativePlanPath)) ?? null,
  };
}

/** From what changed since the folder (path → digest) was last held: a
 * document whose stored hash is its file's digest is not read, and the
 * native plan is split into its files again only when its hash differs
 * from `heldPlan`, the one the folder was last held with. Design data is
 * made whole. */
export function changedNext(
  store: ArchitectureStore,
  folder: ReadonlyMap<string, string>,
  heldPlan: string | undefined,
): NextText {
  const head = storeActiveRevisionId(store);
  const hashes = head
    ? storeDocumentHashes(store, head)
    : new Map<string, string>();
  const read = (path: string) => readStoreDocument(store, head!, path);
  const made: DesignText = new Map(Object.entries(designFolderFiles));
  const digests = new Map<string, string>();
  // Files left as the folder holds them: their text is made only if asked.
  const kept = new Map<string, () => string>();
  let planFiles: DesignText | undefined;
  const plan = () => (planFiles ??= documentText(read(nativePlanPath)));
  for (const [path, hash] of hashes) {
    const file = "documents/" + path;
    if (path === nativePlanPath && hash === heldPlan)
      for (const [held, digest] of folder) {
        if (held.startsWith("plan/") || held === file) {
          digests.set(held, digest);
          kept.set(held, () => plan().get(held)!);
        }
      }
    else if (path !== nativePlanPath && folder.get(file) === hash) {
      digests.set(file, hash);
      kept.set(file, () => read(path).text);
    } else
      for (const [name, text] of documentText(read(path))) made.set(name, text);
  }
  const design = exportDesignData(store.db);
  for (const [name, text] of designDataText(design)) made.set(name, text);
  for (const [name, digest] of digestsOf(made)) digests.set(name, digest);
  return {
    digests,
    textOf: (path) => made.get(path) ?? kept.get(path)!(),
    empty: !hashes.size && Object.values(design).every((rows) => !rows.length),
    plan: hashes.get(nativePlanPath) ?? null,
  };
}
