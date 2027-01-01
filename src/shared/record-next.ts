// SPDX-License-Identifier: MIT
/** The one thing to do next with a record: told by the server from the very
 * reads that the rest of its page shows, so that the two never disagree. */
export interface NamedRecord {
  id: string;
  name: string;
}
/** The first link that is so. */
export interface LinkedCode {
  link: string;
  code: string;
  /** How many more are. */
  more: number;
}
export type RecordNext =
  | {
      do: "nothing";
      why: "done" | "superseded" | "dropped" | "carried" | "left-out";
      /** The version that says so, and the reason somebody gave there. */
      version?: string | undefined;
      reason?: string | undefined;
    }
  /** Others come first: `waitsFor`. */
  | { do: "wait" }
  /** Its linked code: never read, not to be checked, gone, not to be told
   * from others of its name, changed; or only the record changed since it was
   * looked at. */
  | ({
      do:
        | "read-code"
        | "check-code"
        | "relink"
        | "tell-apart"
        | "look-at-code"
        | "still-fits";
    } & LinkedCode)
  /** Its text is the same, elsewhere. */
  | ({ do: "moved-code"; to: string } & LinkedCode)
  | { do: "decide"; again: boolean }
  | { do: "settle" | "answer" | "evidence" | "describe" }
  /** Only parts make it, and it has none. */
  | { do: "add-parts" }
  | { do: "build"; owner?: string | undefined }
  /** Its code is as it was when it was planned in the version. */
  | { do: "change-code"; owner?: string | undefined; version: string }
  | { do: "parts"; parts: NamedRecord[]; more: number }
  /** They are not among the version's work. */
  | { do: "plan-parts"; parts: NamedRecord[]; more: number; version: string }
  /** What was to build it was dropped, replaced or left out. */
  | { do: "no-parts-left" }
  /** Code and plan differ, and how. */
  | { do: "differs"; how: string; more: number }
  | {
      do: "look-at-connections";
      first: NamedRecord;
      how: "changed" | "moved" | "renamed";
      more: number;
    }
  | { do: "plan"; version: string }
  | { do: "start-version" };
