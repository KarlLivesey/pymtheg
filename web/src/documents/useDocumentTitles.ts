// SPDX-License-Identifier: MIT
import type { DocumentTitles } from "../../../src/shared/document-titles";
import { useRead } from "../home/useRead";

/** The first heading of each document that has one, by its path. */
export type Titles = Readonly<Record<string, string>>;
export const noTitles: Titles = {};
const none: DocumentTitles = { titles: {}, beginnings: {} };

/** The titles as they are kept: the one rule for what a document is called;
 * and how each begins. None while they are first read. */
export function useDocumentTitles(
  /** Undefined where nobody asks for them. */
  revision: string | undefined,
  /** What it is a revision of. */
  of: string,
): DocumentTitles | null {
  const read = useRead<DocumentTitles>(
    revision === undefined
      ? null
      : `architecture/document-titles?revision=${encodeURIComponent(revision)}`,
    revision ?? "",
    of,
  );
  // Without them the file names stand for them, but not at first: they would
  // change under the reader's eyes.
  return read.value ?? (read.error ? none : null);
}
