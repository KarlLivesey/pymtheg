// SPDX-License-Identifier: MIT
// A folder of the code as its page shows it: what is in it, each with the
// records of the plan that have code there, with what it is and who uses it.
import type { PlanSlate, SlateCount } from "./plan-list.js";

export type FolderOrder = "size" | "name";

/** Records, each once, by how they stand now. */
export interface FolderRecords {
  total: number;
  counts: SlateCount[];
  /** Each of them, where no entry of the page has too many to be told apart. */
  slates?: PlanSlate[];
}
export interface FolderEntry {
  /** Its name in this folder. */
  id: string;
  /** The folder to open, past those that hold nothing but one other, or the
   * file. */
  path: string;
  type: "dir" | "file";
  files: number;
  symbols: number;
  /** Those with code in it, whichever version they are of. */
  records: FolderRecords;
  /** The first sentence of the comment it opens with. */
  note: string | null;
  /** What is declared in it and used most from outside, tests not counted;
   * where nothing is, the first of a file's own. */
  names: string[];
  /** How many there are of these; not known for a folder. */
  namesTotal: number | null;
  /** The folders, or files beside them, that use it most, without tests. */
  usedBy: { path: string }[];
  usedByTotal: number;
}
export interface FolderPage {
  dir: string;
  /** All below it, and its own folders. */
  files: number;
  folders: number;
  /** Of these `entries` are a page. */
  total: number;
  entries: FolderEntry[];
  records: FolderRecords;
  /** Records of the open version that wait to be built and whose code was not
   * found anywhere; only for the topmost folder, and not while it is `early`. */
  noCode: FolderRecords | null;
  /** Files below it that were read in part or not at all. */
  notRead: number;
  /** Its first reading is not finished: names are known, but not who uses
   * them, nor which records have code. */
  early: boolean;
  /** When what is known of the code was written; null where nothing is. */
  readAt: string | null;
  hasPlan: boolean;
}

/** What the plan says of it, and what the code does. */
export interface PlanOfFolder {
  records: FolderRecords;
  noCode: FolderRecords | null;
  /** By the names of those that have any. */
  entries: [name: string, records: FolderRecords][];
}
export type CodeOfFolder = Omit<
  FolderPage,
  "entries" | "records" | "noCode" | "readAt" | "hasPlan"
> & {
  entries: Omit<FolderEntry, "records">[];
  /** Whether nothing above it has anything to choose from. */
  topmost: boolean;
};
