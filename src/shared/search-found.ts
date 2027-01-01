// SPDX-License-Identifier: MIT
// What the search over everything answers with, one kind at a time.
import type { SlateKind } from "./plan-list.js";

/** The kinds the server searches; the page knows its own commands. */
export const searchedKinds = [
  "records",
  "documents",
  "designs",
  "code",
] as const;
export type SearchedKind = (typeof searchedKinds)[number];

export interface FoundRecord
  extends Pick<SlateKind, "drift" | "waitsForAnswers"> {
  id: string;
  name: string;
  kind: string;
  status: string;
  text: string;
  /** The ticket it was found by. */
  ticket?: string;
  /** What was typed is the whole of that. */
  exact?: true;
}
/** A document, or a section of one (`fragment`, as the reader names it). */
export interface FoundDocument {
  path: string;
  name: string;
  fragment?: string;
  text: string;
}
/** A declaration of a design file. */
export interface FoundDeclaration {
  name: string;
  kind: string;
  file: string;
  signature: string;
  start: number;
}
/** A file, or a declaration in one (`id`). */
export interface FoundCode {
  id?: string;
  name: string;
  kind: string;
  file: string;
  /** What was typed is its name with the path to it, its place or its ID. */
  exact?: true;
  /** Nothing is called what was typed: this is called nearly so. */
  similar?: true;
  /** A file that could not be read whole. */
  notRead?: true;
  /** Found at the place that was typed: these come in the order they have. */
  byPlace?: true;
  /** Its place, `path:line`, where a place or an ID was typed. */
  at?: string;
  /** What its note says, when only that matched. */
  text?: string;
}
export interface Found<Item> {
  items: Item[];
  /** More match than are given. */
  more: boolean;
}
export interface FoundInCode extends Found<FoundCode> {
  /** Not indexed at all, being brought up to date, or current. */
  index: "none" | "updating" | "current";
}
/** What a version of the plan does not have: the first that are still to do. */
export interface FoundOutside extends Found<FoundRecord> {
  /** All of those. */
  total: number;
  /** Beside them the ones that are done, or were dropped. */
  settled: number;
}
export interface FoundOf {
  /** With `isStateToCome` how they stand is not known yet: who asks for them
   * by name is told, once it is. */
  records: Found<FoundRecord> & { isStateToCome?: true };
  documents: Found<FoundDocument>;
  designs: Found<FoundDeclaration>;
  code: FoundInCode;
}
