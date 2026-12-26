// SPDX-License-Identifier: MIT
/** The one thing to do next with a record: told by the server from the very
 * reads that the rest of its page shows, so that the two never disagree. */
export interface NamedRecord {
  id: string;
  name: string;
}
export type RecordNext =
  | {
      do: "nothing";
      why: "done" | "superseded" | "dropped" | "carried" | "left-out";
      /** The version that says so. */
      version?: string | undefined;
    }
  /** Others come first: `waitsFor`. */
  | { do: "wait" }
  /** Its linked code: never read, not to be checked, gone or there twice,
   * changed or moved; or only the record changed since it was looked at. */
  | {
      do:
        | "read-code"
        | "check-code"
        | "relink"
        | "tell-apart"
        | "look-at-code"
        | "still-fits";
      code: string;
      /** How many more links are so. */
      more: number;
    }
  | { do: "decide"; again: boolean }
  | { do: "settle" | "answer" | "evidence" | "describe" }
  | { do: "build"; owner?: string | undefined }
  /** Its code is as it was when the version began. */
  | { do: "change-code"; owner?: string | undefined; version: string }
  | { do: "parts"; parts: NamedRecord[]; more: number }
  /** What was to build it was dropped. */
  | { do: "no-parts-left" }
  /** Code and plan differ, and how. */
  | { do: "differs"; how: string; more: number }
  | { do: "look-at-connections"; count: number }
  | { do: "plan"; version: string }
  | { do: "start-version" };
