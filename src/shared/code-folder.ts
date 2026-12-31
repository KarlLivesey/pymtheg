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
  /** Where they are too many for that, those of them whose code differs, as
   * far as `namedAtMost`. */
  differing?: PlanSlate[];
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
  /** A file that was read in part or not at all. */
  isPartly?: true;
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

/** The files below a folder that could not be read whole, by path. */
export interface NotRead {
  total: number;
  /** The first of them, each with what was said of it. */
  files: { path: string; isFailed: boolean; said: string | null }[];
}

/** The records with code in a folder or a file, by name. */
export interface RecordsAt {
  total: number;
  /** Where the page begins: the last there is, where that asked for is gone. */
  offset: number;
  /** A page of them, each with how what it says begins. */
  items: (PlanSlate & { gist?: string })[];
}
/** How many are named at once. */
export const recordsListed = 20;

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
