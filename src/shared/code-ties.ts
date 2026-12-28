// SPDX-License-Identifier: MIT
// What a file or a folder of the code is used by and uses, as Studio reads it:
// the two columns beside what is in it.

/** Stands for a file itself among its declarations: its imports and the code
 * outside of any. */
export const FILE_ITSELF = "@file";

/** One declaration of another file. */
export interface TiedName {
  /** Null for that file's own code outside any declaration. */
  id: string | null;
  name: string;
  kind: string;
  links: number;
  /** What joins the two, the most links first, of `withTotal`: declarations
   * of this file as its page lists them (`@file`, without a name, for the file
   * itself). */
  with: { id: string; name: string; kind: string; links: number }[];
  withTotal: number;
  /** Each of its links has several targets, of which it is one. */
  several?: true;
}
export interface TiedFile {
  path: string;
  links: number;
  /** The most linked first, of `total`. */
  names: TiedName[];
  total: number;
}
export interface Column {
  /** The most linked first, of `total`. */
  files: TiedFile[];
  total: number;
}
/** Links of which it is not known where they lead. */
export interface NotKnown {
  /** All of them, and how many of these are calls. */
  links: number;
  calls: number;
  /** Calls first, then by their place. */
  first: {
    /** The declaration it is written in, as the page lists them, and its name:
     * none for the file itself. */
    id: string;
    within: string;
    name: string;
    kind: string;
    line: number;
    /** Why, in the analysis's own terms; none where it recorded none. */
    reasons: string[];
  }[];
}
/** One link that somebody can do something about, where there is one. */
interface ShownExample {
  name: string;
  line: number;
  /** Only a file selection can jump to the declaration containing this use. */
  sourceId?: string;
}
export interface LinkHints {
  /** First unresolved use with the missing-global-types reason in this selection. */
  missingGlobalTypes?: ShownExample;
  tsImport?: ShownExample & {
    reason: "missing-module" | "unresolved-alias";
  };
  goImport?: ShownExample & {
    reason: "qualifier-package-unproven" | "dependency-not-downloaded";
  };
  /** Cargo identified the crate, but its source was missing for this item. */
  rustDependency?: ShownExample & { crate: string };
}

export interface FileTies {
  path: string;
  exists: boolean;
  /** The first index has not finished: no link was followed yet. */
  early: boolean;
  usedBy: Column;
  /** Test files that use it, apart from the others, with the most linked. */
  tests: { total: number; links: number; files: string[] };
  uses: Column;
  notKnown: NotKnown;
  /** Links into libraries, and how many of them are calls; of the names, as
   * they are written, the most used calls first. */
  libraries: { links: number; calls: number; names: string[] };
  hints: LinkHints;
}

/** A folder, or a file that lies beside one of the folders above. */
export interface TiedPlace {
  path: string;
  links: number;
  /** The most linked first, of `total`. */
  files: string[];
  total: number;
  /** What in this folder the links join, by first path segment; the same. */
  with: string[];
  withTotal: number;
}
export interface FolderTies {
  dir: string;
  early: boolean;
  usedBy: { places: TiedPlace[]; total: number };
  tests: { total: number; links: number; files: string[] };
  uses: { places: TiedPlace[]; total: number };
  notKnown: { links: number; calls: number; with: string[] };
  libraries: { links: number; calls: number };
}
