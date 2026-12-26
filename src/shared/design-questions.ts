// SPDX-License-Identifier: MIT
/** What a person is asked when a design changed in two places
 * (architecture/design-together.ts), as Studio shows it. */

import type { SavedBy } from "./recent-saves.js";

/** The one Pymtheg saved, or the one in the design files. */
export type DesignSide = "saved" | "files";
/** An answer. "both": the changes of both. "saved-first" and "files-first": the
 * text of that side, with what only the other changed. */
export type DesignAnswer = DesignSide | "both" | `${DesignSide}-first`;

/** `path`: what an answer is given for (`DesignAnswers`). */
export type DesignQuestion = { path: string } & (
  | {
      /** A record or another file with two texts; null where a side has none. */
      of: "text";
      name: string;
      saved: string | null;
      files: string | null;
      /** As both last had it, where it is known. */
      before: string | null;
      /** With the changes of both, where no field was changed twice. */
      both: string | null;
      /** Where one was: each side's text with what only the other changed;
       * null where that adds nothing. */
      first: Readonly<Record<DesignSide, string | null>>;
    }
  | {
      /** A record one side deleted while the other changed or used it. */
      of: "deleted";
      name: string;
      by: DesignSide;
      other: "changed" | "used";
      /** Its text on the side that has it, and as both last had it. */
      text: string;
      before: string | null;
      /** What that side changed to use it: records, versions, code links. */
      users: readonly string[];
    }
  | {
      /** Two new records that got the same ID, one on each side. */
      of: "twins";
      name: string;
      saved: string;
      /** The text of the one in the files, or of the document that brings it. */
      files: string;
      /** The one that gets the new ID `to` when both are kept. */
      moves: DesignSide;
      to: string;
      /** The document that brings the one that keeps its ID: then there is no
       * choice of one alone. */
      document: string | null;
    }
  | {
      /** A record that got another ID on each side: `name` was its own. */
      of: "renamed";
      name: string;
      saved: string;
      files: string;
    }
  | {
      /** A code link both made for one record and symbol, in words. */
      of: "link";
      name: string;
      saved: string;
      files: string;
    }
  | {
      /** Records put under each other: "Mail (M1) under Templates (M2)" of each
       * side. */
      of: "circle";
      saved: readonly string[];
      files: readonly string[];
    }
  | {
      /** Not the same version is open; null where none is. */
      of: "versions";
      saved: string | null;
      files: string | null;
    }
  | {
      /** Both hold alone and not together: the whole of one side goes on,
       * without these records and documents of the other. */
      of: "whole";
      problem: string;
      without: Readonly<Record<DesignSide, readonly string[]>>;
    }
);
export type DesignAnswers = Record<string, DesignAnswer>;

/** What waits for a person (`GET /api/design-waiting`). */
export interface DesignWaiting {
  questions: readonly DesignQuestion[];
  /** Another whenever one of them is: an answer to others changes nothing. */
  seen: string;
  /** Who saved the records last that are asked for, by the question's path. */
  saved: Readonly<Record<string, { by: SavedBy; created: string }>>;
}
