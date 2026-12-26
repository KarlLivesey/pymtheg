// SPDX-License-Identifier: MIT
/** A record with the changes of both, for a person who wants to keep both
 * (design-together.ts). It needs the text both last had. */
import type { DesignSide } from "../shared/design-questions.js";
import { fileDigest } from "./design-folder.js";
import { meta, writtenRevision } from "./design-marks.js";
import {
  fileName,
  recordText,
  splitPlan,
  type DesignText,
} from "./design-text.js";
import { sourceRegistryPath } from "./import-merge.js";
import { nativePlanDocuments } from "./plan-pages.js";
import {
  readStoreDocument,
  storeDocumentHashes,
  type ArchitectureStore,
} from "./store.js";

const recordFolder = "plan/records/";

/** A record as both changed it. A field that both changed to something different
 * is the one of `first`; without that there is no such record: null, as for
 * what is no record. */
export function withBoth(
  before: string | undefined,
  saved: string | null,
  files: string | undefined,
  first?: DesignSide,
): string | null {
  if (before === undefined || saved === null || files === undefined)
    return null;
  try {
    const [was, ours, theirs] = [before, saved, files].map(
      (text) => JSON.parse(text) as Record<string, unknown>,
    ) as [Fields, Fields, Fields];
    const both: Fields = {};
    for (const field of new Set([
      ...Object.keys(ours),
      ...Object.keys(theirs),
    ])) {
      const [a, b, c] = [was, ours, theirs].map((of) =>
        JSON.stringify(of[field]),
      );
      const isTwice = b !== a && c !== a && b !== c;
      if (isTwice && !first) return null;
      const isTheirs = isTwice ? first === "files" : b === a;
      const value = isTheirs ? theirs[field] : ours[field];
      if (value !== undefined) both[field] = value;
    }
    return typeof both.id === "string"
      ? recordText(both as { id: string })
      : null;
  } catch {
    return null;
  }
}
type Fields = Record<string, unknown>;

/** The text of a record's file when store and folder were last the same, from
 * the revision that was written then. The plan is read once, when first asked. */
export function textsHeld(
  store: ArchitectureStore,
  base: ReadonlyMap<string, string>,
): (path: string) => string | undefined {
  let records: DesignText | undefined;
  return (path) => {
    if (!path.startsWith(recordFolder)) return undefined;
    const text = (records ??= recordsWritten(store)).get(path);
    return text !== undefined && fileDigest(text) === base.get(path)
      ? text
      : undefined;
  };
}
function recordsWritten(store: ArchitectureStore): DesignText {
  const records: DesignText = new Map(),
    revision = meta(store, writtenRevision);
  if (revision === undefined) return records;
  const paths = [...storeDocumentHashes(store, revision).keys()];
  for (const document of nativePlanDocuments(paths, () =>
    paths.includes(sourceRegistryPath)
      ? readStoreDocument(store, revision, sourceRegistryPath).text
      : undefined,
  ))
    for (const item of splitPlan(
      readStoreDocument(store, revision, document).text,
    )?.items ?? [])
      records.set(`${recordFolder}${fileName(item.id)}.json`, recordText(item));
  return records;
}
