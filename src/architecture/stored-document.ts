// SPDX-License-Identifier: MIT
/** A document of a stored revision whose text is read only when it is
 * asked for: its content hash and size are already known (the revision's
 * view lists them). A save over a design whose documents mostly did not
 * change, or an index of one whose plan's records are read from the rows,
 * reads the texts of only the documents it needs. */
import { textHash, type IndexCache } from "./index-cache.js";
import type { ArchitectureDocument } from "./schema.js";

export interface KnownDocument extends ArchitectureDocument {
  /** The text's content hash (`hash`). */
  readonly hash: string;
  /** The text's size in UTF-8 bytes. */
  readonly bytes: number;
}

export function storedDocument(
  path: string,
  hash: string,
  bytes: number,
  read: (path: string) => string,
): KnownDocument {
  return {
    path,
    hash,
    bytes,
    get text() {
      return read(path);
    },
  };
}

/** `d` when its hash and size are known without its text. */
export const knownDocument = (
  d: ArchitectureDocument,
): KnownDocument | undefined =>
  typeof (d as Partial<KnownDocument>).hash === "string" &&
  typeof (d as Partial<KnownDocument>).bytes === "number"
    ? (d as KnownDocument)
    : undefined;

/** `d`'s content hash: known, or its text's hashed once per piece of work
 * (`textHash`). */
export const documentHash = (
  cache: IndexCache | undefined,
  d: ArchitectureDocument,
) => knownDocument(d)?.hash ?? textHash(cache, d.text);

/** `d`'s content hash where a stored text must be known to match it: the
 * known hash while `cache` says the stored texts were checked, else its
 * text's own. */
export const checkedHash = (
  cache: IndexCache | undefined,
  d: ArchitectureDocument,
) =>
  cache?.textsChecked || cache?.headingState
    ? documentHash(cache, d)
    : textHash(cache, d.text);
