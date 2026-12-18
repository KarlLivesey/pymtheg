// SPDX-License-Identifier: MIT
/** Documents between the main thread and the long-lived architecture
 * worker, without copying texts the other side already holds.
 *
 * Both sides keep the documents of the last piece of work the worker
 * answered (its prepared documents, or the documents it indexed): the
 * design as the store now holds it, so the next save's current documents,
 * and most of its next ones, have the same texts. A document whose text is
 * the held one for its path is sent as `{ path, held: true }`. Each piece
 * names the answered piece its references are to; the worker refuses
 * references to any other (it has answered another piece since), and the
 * piece is sent again with every text. A prepared document whose text is
 * the one it was given for its path comes back by reference. */
import type { ArchitectureDocument } from "./schema.js";
import type { ArchitectureWorkerInput, HistoryWork } from "./runner.js";

/** A document as sent: its text, or the text held for its path. */
export type DocumentRef =
  | { path: string; text: string }
  | { path: string; held: true };

/** Work as posted: documents by reference where possible. */
export type PostedInput =
  | DocumentRef[]
  | {
      kind: "prepare";
      current: DocumentRef[];
      next: DocumentRef[];
      save?: true;
      measureCapacity?: boolean;
      linked?: string[];
    }
  | HistoryWork;

/** The documents one side holds: those of the answered piece `piece`. */
export interface HeldDocuments {
  piece: number | null;
  texts: Map<string, string>;
}

export const noHeldDocuments = (): HeldDocuments => ({
  piece: null,
  texts: new Map(),
});

/** The worker answered another piece since the one the references name. */
export const staleReferences = "architecture worker holds other documents";

const refer = (
  documents: readonly ArchitectureDocument[],
  held: HeldDocuments,
): DocumentRef[] =>
  documents.map((d) =>
    held.piece !== null && held.texts.get(d.path) === d.text
      ? { path: d.path, held: true }
      : d,
  );

/** Main thread: the work to post against what the worker holds. */
export function postInput(
  data: ArchitectureWorkerInput,
  held: HeldDocuments,
): PostedInput {
  return Array.isArray(data)
    ? refer(data, held)
    : "kind" in data
      ? {
          ...data,
          current: refer(data.current, held),
          next: refer(data.next, held),
        }
      : data;
}

/** Worker: the work with every text. Throws `staleReferences` when the
 * references name a piece other than the one it holds. */
export function receiveInput(
  posted: PostedInput,
  piece: number | null,
  held: HeldDocuments,
): ArchitectureWorkerInput {
  const resolve = (documents: DocumentRef[]) =>
    documents.map((d): ArchitectureDocument => {
      if ("text" in d) return d;
      const text = piece === held.piece ? held.texts.get(d.path) : undefined;
      if (piece === null || text === undefined) throw Error(staleReferences);
      return { path: d.path, text };
    });
  return Array.isArray(posted)
    ? resolve(posted)
    : "kind" in posted
      ? {
          ...posted,
          current: resolve(posted.current),
          next: resolve(posted.next),
        }
      : posted;
}

/** The documents a piece of work leaves held: its prepared documents, or
 * the documents it indexed; none for other work. */
export function heldAfter(
  data: ArchitectureWorkerInput,
  value: unknown,
): ArchitectureDocument[] {
  if (Array.isArray(data)) return data;
  const prepared = value as { documents?: ArchitectureDocument[] };
  return "kind" in data && prepared?.documents ? prepared.documents : [];
}

/** Worker: the answer, with a prepared document whose text is the one it
 * was given for its path sent back by reference. */
export function postOutput(
  data: ArchitectureWorkerInput,
  value: unknown,
): unknown {
  if (Array.isArray(data) || !("kind" in data)) return value;
  const given = new Map(data.next.map((d) => [d.path, d.text]));
  const prepared = value as { documents: ArchitectureDocument[] };
  return {
    ...prepared,
    documents: prepared.documents.map(
      (d): DocumentRef =>
        given.get(d.path) === d.text ? { path: d.path, held: true } : d,
    ),
  };
}

/** Main thread: the worker's answer with every prepared document's text. */
export function receiveOutput(
  data: ArchitectureWorkerInput,
  value: unknown,
): unknown {
  if (Array.isArray(data) || !("kind" in data)) return value;
  const given = new Map(data.next.map((d) => [d.path, d.text]));
  const prepared = value as { documents: DocumentRef[] };
  return {
    ...prepared,
    documents: prepared.documents.map((d): ArchitectureDocument => {
      if ("text" in d) return d;
      const text = given.get(d.path);
      if (text === undefined)
        throw Error("Architecture worker named a document it was not given");
      return { path: d.path, text };
    }),
  };
}

/** The held documents after a piece is answered. */
export function holdDocuments(
  piece: number,
  documents: readonly ArchitectureDocument[],
): HeldDocuments {
  return { piece, texts: new Map(documents.map((d) => [d.path, d.text])) };
}
