// SPDX-License-Identifier: MIT
/** Results of architecture indexing that depend on one document's text
 * alone, kept by that text, so indexing a design whose documents mostly did
 * not change works again only on the changed ones. Each thread keeps one
 * cache. An entry the latest piece of work did not use is dropped when that
 * work ends, so the cache holds at most one design's entries. */
import { hash } from "../shared/identity.js";

export interface IndexCache {
  /** Database state for reusing headings from verified stored texts.
   * Absent for edits, transactions and indexing ordinary input. */
  headingState?: string | undefined;
  /** The stored documents of this piece of work were read and hashed in full
   * just before it (`checkStoredDocuments`): their known hashes stand for
   * their texts, which are read only when a result has to be made. */
  textsChecked?: boolean;
  /** Entries the previous piece of work used. */
  previous: Map<string, unknown>;
  /** Entries this piece of work has used so far. */
  used: Map<string, unknown>;
  /** SHA-256 of texts this piece of work hashed, by text. */
  hashes: Map<string, string>;
}

export const newIndexCache = (): IndexCache => ({
  previous: new Map(),
  used: new Map(),
  hashes: new Map(),
});

/** This thread's cache. */
export const threadIndexCache = newIndexCache();

/** The value kept under `key`, made by `make` when there is none. */
export function remember<T>(
  cache: IndexCache | undefined,
  key: string,
  make: () => T,
): T {
  if (!cache) return make();
  if (cache.used.has(key)) return cache.used.get(key) as T;
  const value = cache.previous.has(key)
    ? (cache.previous.get(key) as T)
    : make();
  cache.used.set(key, value);
  return value;
}

/** SHA-256 of `text`, hashed once per piece of work. */
export function textHash(cache: IndexCache | undefined, text: string) {
  if (!cache) return hash(text);
  let digest = cache.hashes.get(text);
  if (digest === undefined) cache.hashes.set(text, (digest = hash(text)));
  return digest;
}

/** Drops what a piece of work that stopped before its end used, keeping what
 * the one before it kept. Nothing after `settleIndexCache`. */
export function dropUnsettled(cache: IndexCache) {
  cache.used = new Map();
  cache.hashes = new Map();
}

/** Ends a piece of work: what it did not use is dropped. */
export function settleIndexCache(cache: IndexCache) {
  cache.previous = cache.used;
  cache.used = new Map();
  cache.hashes = new Map();
}
