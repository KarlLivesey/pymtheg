// SPDX-License-Identifier: MIT
// What an analysis read of other files, so that an edit there is known to
// matter to it or not.
import type ts from "typescript";
import { placeOf, searchedFor, type ReadPlace } from "./function-bodies.js";

/**
 * The places whose syntax receiver walks read (C-41; scoped.ts receiver walk
 * input). A walk reaches another file's nodes only by asking the checker for
 * a symbol's declarations or a signature's declaration, by scanning a file
 * for a name (identifier-index.ts), or by taking entries from a program-wide
 * scan (member writes); from such a node it moves only within its file.
 * Every such node is recorded where it is obtained, and every step records
 * the nodes it is given and returns. The program-wide import index
 * (references moduleImports) reads only what the syntactic surface holds
 * (scoped-readers.ts) and is not recorded.
 *
 * An answer that is kept for the next who asks is kept by `keptAnswers` alone,
 * with what its computation read: whoever is given it has read the same, so a
 * file's reads are the same whichever file computed an answer first (a scoped
 * re-index stores what a cold index stores).
 */
const readStack: Set<ReadPlace>[] = [];

/** Whether anything collects what is read. */
export const collecting = () => readStack.length > 0;

/** Records where `node` stands as read by the walks being collected: its
 * outermost function's body, or what is outside all of them. */
export function noteRead(node: ts.Node | undefined): void {
  const top = readStack.at(-1);
  if (top && node) top.add(placeOf(node));
}

/** Records that a file was searched for all uses of these names (`this` is one
 * too). What was found is not enough: a use added anywhere changes the answer,
 * and stands in a body that nothing was read in before. */
export function noteSearch(file: ts.SourceFile, names: Iterable<string>): void {
  const top = readStack.at(-1);
  if (top) for (const name of names) top.add(searchedFor(file, name));
}

/** Adds a kept answer's reads to the walks being collected. */
function addReads(reads: ReadonlySet<ReadPlace> | undefined): void {
  const top = readStack.at(-1);
  if (top && reads) for (const place of reads) top.add(place);
}

/**
 * Runs `run`, collecting the files it reads into a new set, which is also
 * added to the enclosing collection: one extracted file's reads, or one
 * computation's, for its cache entry.
 */
export function collectReads<T>(run: () => T): {
  value: T;
  reads: Set<ReadPlace>;
} {
  const reads = new Set<ReadPlace>();
  readStack.push(reads);
  try {
    return { value: run(), reads };
  } finally {
    readStack.pop();
    addReads(reads);
  }
}

/** Answers kept for the next who asks, each with what it rests on. */
export interface KeptAnswers<K extends object, V> {
  /** The answer for `key`, if there is one: its reads are the asker's too,
   * also where it then makes nothing of it. */
  readonly get: (key: K) => { readonly value: V } | undefined;
  /** Computes the answer for `key` and keeps it, unless `keeps` says no. */
  readonly compute: (
    key: K,
    compute: () => V,
    keeps?: (value: V) => boolean,
  ) => V;
  /** The answer for whoever asks while `key` is still being computed. */
  readonly meanwhile: (key: K, value: V) => void;
}
export function keptAnswers<K extends object, V>(): KeptAnswers<K, V> {
  const kept = new WeakMap<
    K,
    { value: V; reads: ReadonlySet<ReadPlace> | undefined }
  >();
  return {
    get(key) {
      const known = kept.get(key);
      addReads(known?.reads);
      return known;
    },
    compute(key, compute, keeps = () => true) {
      const { value, reads } = collectReads(compute);
      if (keeps(value)) kept.set(key, { value, reads });
      return value;
    },
    meanwhile: (key, value) => void kept.set(key, { value, reads: undefined }),
  };
}
