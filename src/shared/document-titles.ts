// SPDX-License-Identifier: MIT
/** What documents are called and how they begin, by their paths. */
export interface DocumentTitles {
  /** The first heading of each that has one. */
  titles: Record<string, string>;
  /** Of each Markdown document so much of its text, as it is written. What it
   * says first is for its reader to find (web/src/markdown-words.ts). */
  beginnings: Record<string, string>;
}
/** One that is as long as this may go on. */
export const beginningLength = 2000;
