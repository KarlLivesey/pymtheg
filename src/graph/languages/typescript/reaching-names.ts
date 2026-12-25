// SPDX-License-Identifier: MIT
// The names by which the assumptions of a file's programs reach the files that
// write one (assumption-reach.ts), as the files' records hold them. Files that
// the same programs load have the same names: a file holds the digest of its
// list, and the first file with that list, by path, holds the list too.
import { contentHash } from "../../identity.js";
import type { GraphFile, Json } from "../../types.js";
import { reachingNames, type ReachingNames } from "./assumption-reach.js";

/** In a file's `ParseResult.data`. */
interface Recorded {
  /** The digest of its list; true for any name; absent: its programs rest on
   * no assumption. */
  reachingNames?: true | string;
  /** The list, by its digest. */
  reachingLists?: Record<string, readonly string[]>;
}

/**
 * What to record for each file, by path, of the programs that load it
 * (`loading`) and the names of each program that has some (`named`).
 */
export function recordedNames(
  loading: ReadonlyMap<string, ReadonlySet<string>>,
  named: ReadonlyMap<string, ReachingNames>,
): (path: string) => { [key: string]: Json } {
  if (!named.size) return () => ({});
  // Many programs have the same list: each is put together with others once.
  const lists = new Map<string, ReachingNames>();
  const listOf = new Map<string, string>();
  for (const [program, names] of named) {
    const text = JSON.stringify(names);
    lists.set(text, names);
    listOf.set(program, text);
  }
  const known = new Map<string, { digest: string | true; names: Json }>();
  const namesOf = (path: string) => {
    const texts = new Set<string>();
    for (const program of loading.get(path) ?? []) {
      const text = listOf.get(program);
      if (text !== undefined) texts.add(text);
    }
    if (!texts.size) return undefined;
    const key = [...texts].sort().join();
    let all = known.get(key);
    if (!all) {
      const names = reachingNames([...texts].map((text) => lists.get(text)))!;
      all = {
        digest:
          names === true ||
          contentHash(Buffer.from(JSON.stringify(names))).slice(0, 16),
        names: names as Json,
      };
      known.set(key, all);
    }
    return all;
  };
  const first = new Map<string | true, string>();
  for (const path of [...loading.keys()].sort()) {
    const digest = namesOf(path)?.digest;
    if (digest !== undefined && !first.has(digest)) first.set(digest, path);
  }
  return (path) => {
    const own = namesOf(path);
    if (!own) return {};
    const { digest, names } = own;
    return {
      reachingNames: digest,
      ...(digest !== true &&
        first.get(digest) === path && { reachingLists: { [digest]: names } }),
    };
  };
}

/** Whether a program that loaded a stored file rested on an assumption. */
export const assumes = ({ result }: GraphFile): boolean =>
  ((result.data ?? {}) as Recorded).reachingNames !== undefined;

/** The names a stored file's record stands for. A list that no file holds, as
 * where the one that did has failed, stands for any name. */
export function namesRecorded(
  file: GraphFile,
  files: readonly GraphFile[],
): ReachingNames | undefined {
  const dataOf = ({ result }: GraphFile) => (result.data ?? {}) as Recorded;
  const { reachingNames: own } = dataOf(file);
  if (own === undefined || own === true) return own;
  for (const other of [file, ...files]) {
    const list = dataOf(other).reachingLists?.[own];
    if (list) return list;
  }
  return true;
}
