// SPDX-License-Identifier: MIT
/** Plan versions: named sets of planned changes on top of what is built.
 *
 * Versions and their entries are rows in the planning database
 * (`plan-versions-table.ts`); the planning records they name stay in the
 * native plan document. This module holds the shared shapes, the refusal
 * type and the built-ness rule.
 *
 * An entry's stored state is `planned`, `dropped` or `carried`; `built` and
 * `accepted` are stored only in a finished version, as the outcome. While a
 * version is open, progress is computed (never claimed): see
 * `plan-progress.ts`. `built` needs code; a record settled by the design
 * alone (an accepted decision, say) is `accepted`. */
import { createHash } from "node:crypto";
import type { CodeLinkState } from "./code-links-types.js";

export const planVersionsSchema = "pymtheg.plan-versions/v1" as const;

export interface PlanVersionEntry {
  /** Planning record ID as stored in the plan (`R1`, not `plan:R1`). */
  item: string;
  /** Free grouping label (a module or area); progress is also given per group. */
  group: string;
  /** `disabled`: an optional entry switched off for this version: shown,
   * never counted towards progress or blocking a finish (`select` plans it
   * again). */
  state: "planned" | "dropped" | "carried" | "built" | "accepted" | "disabled";
  /** Why it was dropped or carried. */
  reason?: string;
  /** The item's code links when it entered the version, by link ID, with a
   * hash of their code then. Such a link counts towards built only once its
   * code changes (or a new link is added). */
  baseline?: Record<string, string>;
  /** Finished versions: the code links that made the item built. */
  links?: string[];
  /** Finished versions: the record's own status as the version finished
   * (`endingKind`): another one is set since. */
  endedAs?: string;
}
export interface PlanVersion {
  id: string;
  title: string;
  note: string;
  status: "open" | "finished";
  /** Plan revision the version started from ("" when none). */
  startedFrom: string;
}

export type PlanVersionErrorCode =
  | "invalid-input"
  | "no-plan"
  | "no-open-version"
  | "version-open"
  | "version-exists"
  | "item-not-found"
  | "not-in-version"
  | "unfinished-items"
  | "record-in-use"
  | "record-conflict"
  | "graph-not-current"
  | "conflict"
  /** The open version is not the one the caller showed. */
  | "version-changed"
  /** An entry (or, for a finish, any entry) changed since it was shown. */
  | "entry-changed"
  /** A planned item's `code` could not be linked; nothing was saved. */
  | "code-refused"
  /** What rests on a question's answer is built: changing it is new work. */
  | "answer-is-built";
export class PlanVersionError extends Error {
  constructor(
    readonly code: PlanVersionErrorCode,
    message: string,
    readonly items: string[] = [],
    readonly conflict?: {
      item: string;
      currentHash: string | null;
      attemptedFields: string[];
    },
  ) {
    super(message);
    this.name = "PlanVersionError";
  }
}

/** Finishing needs the code as it is now, and these files changed since it was
 * read. */
export class CodeBehind extends PlanVersionError {
  constructor(files: string[]) {
    super(
      "graph-not-current",
      "Files changed since the code was last indexed, so finish cannot tell what is built; nothing was changed. Index the code, then finish again.",
      files,
    );
  }
}

/** A page from another list can silently skip work, even with the same
 * revision and total. Never append it to the pages already read. */
export function checkPlanPage(
  offset: number,
  expected: string | undefined,
  actual: string | undefined,
) {
  if (offset && !expected)
    throw new PlanVersionError(
      "invalid-input",
      "A later work page needs the snapshot from the first page. Restart at offset 0.",
    );
  if (expected !== undefined && expected !== actual)
    throw Object.assign(
      new PlanVersionError(
        "version-changed",
        "The work list changed. Discard earlier pages and restart at offset 0.",
      ),
      {
        action:
          "Repeat the original request without offset or snapshot, then use each returned nextPage.",
      },
    );
}

/** A plan save refused only because another writer saved first (marked
 * retryable by `retryableWhenStale`): it may be prepared again. */
export const staleConflict = (error: unknown) =>
  error instanceof PlanVersionError &&
  error.code === "conflict" &&
  (error as { retryable?: boolean }).retryable === true;

/** An entry as a page shows it (state, reason and group): a change made
 * from that page sends it back and is refused when the entry changed since. */
export function entryDigest(
  entry: Pick<PlanVersionEntry, "state" | "group" | "reason">,
) {
  return createHash("sha256")
    .update(JSON.stringify([entry.state, entry.reason ?? "", entry.group]))
    .digest("hex")
    .slice(0, 16);
}

/** Every entry of a version as shown, in order: a finish made from that page
 * sends it back and is refused when any entry changed since. */
export function entriesDigest(entries: Iterable<PlanVersionEntry>) {
  const digest = entriesDigester();
  for (const entry of entries) digest.add(entry);
  return digest.value();
}
/** `entriesDigest` made an entry at a time, beside another pass over them. */
export function entriesDigester() {
  const digest = createHash("sha256");
  return {
    add: (entry: PlanVersionEntry) =>
      digest.update(JSON.stringify([entry.item, entryDigest(entry)]) + "\n"),
    value: () => digest.digest("hex").slice(0, 16),
  };
}

/** Hash of a link's recorded fingerprint, so a later refresh is noticed. */
export function fingerprintHash(fingerprint: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(fingerprint))
    .digest("hex")
    .slice(0, 16);
}

/** One active code link of an item, as the code-link resolver sees it now. */
export interface LinkPlace {
  id: string;
  state: CodeLinkState;
  identity: string;
  path: string;
  /** Current graph symbol for ok/changed/moved links; null otherwise. */
  graphId: string | null;
}
export interface ItemLink extends LinkPlace {
  fingerprint: string;
}

export type EntryProgressState =
  | "planned"
  | "built"
  /** Settled by the design alone: no code builds it (plan-progress.ts). */
  | "accepted"
  | "unverified"
  | "dropped"
  | "carried"
  | "disabled";
