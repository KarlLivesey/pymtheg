// SPDX-License-Identifier: MIT
/** Plan versions: named sets of planned changes on top of what is built.
 *
 * Versions and their entries are rows in the planning database
 * (`plan-versions-table.ts`); the planning records they name stay in the
 * native plan document. This module holds the shared shapes, the refusal
 * type and the built-ness rule.
 *
 * An entry's stored state is `planned`, `dropped` or `carried`; `built` is
 * stored only in a finished version, as the outcome. While a version is open,
 * built-ness is computed from code links (never claimed): see `entryProgress`. */
import { createHash } from "node:crypto";
import type { CodeLinkState } from "./code-links-types.js";

export const planVersionsSchema = "pymtheg.plan-versions/v1" as const;

export interface PlanVersionEntry {
  /** Planning record ID as stored in the plan (`R1`, not `plan:R1`). */
  item: string;
  /** Free grouping label (a module or area); progress is also given per group. */
  group: string;
  state: "planned" | "dropped" | "carried" | "built";
  /** Why it was dropped or carried. */
  reason?: string;
  /** The item's code links when it entered the version, by link ID, with a
   * hash of their code then. Such a link counts towards built only once its
   * code changes (or a new link is added). */
  baseline?: Record<string, string>;
  /** Finished versions: the code links that made the item built. */
  links?: string[];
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
  | "conflict";
export class PlanVersionError extends Error {
  constructor(
    readonly code: PlanVersionErrorCode,
    message: string,
    readonly items: string[] = [],
  ) {
    super(message);
    this.name = "PlanVersionError";
  }
}

/** Hash of a link's recorded fingerprint, so a later refresh is noticed. */
export function fingerprintHash(fingerprint: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(fingerprint))
    .digest("hex")
    .slice(0, 16);
}

/** One active code link of an item, as the code-link resolver sees it now. */
export interface ItemLink {
  id: string;
  state: CodeLinkState;
  fingerprint: string;
  identity: string;
  path: string;
  /** Current graph symbol for ok/changed/moved links; null otherwise. */
  graphId: string | null;
}

export type EntryProgressState =
  | "planned"
  | "built"
  | "unverified"
  | "dropped"
  | "carried";
/** An open-version entry's state now. Built needs at least one active link
 * whose symbol is present (ok, changed or moved) and that is new or changed
 * since the item entered the version, and no link the graph cannot confirm.
 * A link that is missing, ambiguous or unverifiable makes the item
 * `unverified`, never built. */
export function entryProgress(
  entry: PlanVersionEntry,
  links: readonly ItemLink[],
): EntryProgressState {
  if (entry.state === "dropped" || entry.state === "carried")
    return entry.state;
  if (entry.state === "built") return "built";
  if (!links.length) return "planned";
  if (links.some((l) => !["ok", "changed", "moved"].includes(l.state)))
    return "unverified";
  // Compared with the code as it was when the item entered the version, not
  // with what the link recorded: a link still "changed" from an earlier
  // version is not new work.
  const fresh = links.some(
    (l) => !entry.baseline || entry.baseline[l.id] !== l.fingerprint,
  );
  return fresh ? "built" : "planned";
}
