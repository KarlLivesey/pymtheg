// SPDX-License-Identifier: MIT
// A file of the code as its page shows it: its text, and then what the plan
// and the rest of the code have to do with each declaration in it. The two are
// read apart, so that the text waits for nothing; `hash` says that both are of
// the same text.
import type { FolderRecords } from "./code-folder.js";

export interface FileText {
  path: string;
  /** What the index has of it; null where it is not in there. */
  text: string | null;
  hash: string;
  /** It was read in part or not at all: why, and from which line on. */
  fault: { isFailed: boolean; said: string | null; line: number | null } | null;
  /** The file itself by now: another one than was read, or none. */
  now: "same" | "changed" | "gone";
}

/** Where a declaration is used from. */
export interface NameUsers {
  /** The file outside that uses it most, tests aside, of `files`. */
  first: string | null;
  files: number;
  /** Test files. */
  tests: number;
}
export interface NameInFile {
  id: string;
  name: string;
  kind: string;
  line: number;
  endLine: number;
  /** Where in these lines it begins and ends, from 0. */
  column: number;
  endColumn: number;
  /** Where its name stands, where it does. */
  named?: { line: number; column: number };
  /** The innermost declaration around it. */
  holder: string | null;
  /** A parameter or a local value: its line is the line of its holder. */
  isInner?: true;
  users?: NameUsers;
  /** Something else in this file uses it. */
  isUsedHere?: true;
  /** What it was built for. */
  records?: FolderRecords;
}
export interface NamesOfFile {
  path: string;
  hash: string;
  /** The first index has not finished: who uses what is not known yet. */
  early: boolean;
  hasPlan: boolean;
  /** By their place, the outer first. */
  names: NameInFile[];
  /** Files that use it, the most links first, of `usedByTotal`. */
  usedBy: string[];
  usedByTotal: number;
  tests: number;
  records: FolderRecords;
}
export type CodeOfFile = Omit<NamesOfFile, "records" | "hasPlan">;
/** What the plan has in a file, by declaration. */
export interface PlanOfFile {
  records: FolderRecords;
  names: [id: string, records: FolderRecords][];
}
