// SPDX-License-Identifier: MIT
/**
 * What the Go resolver decides for one link, shared by its two routes: the
 * source-only resolution (resolve.ts) and the opt-in toolchain route that
 * may replace a decision with go/types' (toolchain-decisions.ts).
 */

/** Above this many possible targets an unknown-receiver call stays unresolved. */
export const CANDIDATE_LIMIT = 20;
/** Interface dispatch lists a proven set (the method and its structural implementers): a higher cap. */
export const DISPATCH_LIMIT = 50;
export interface Decision {
  ids: string[];
  /** Only a definite decision may become a single target. */
  definite: boolean;
  /** Candidate cap for this kind of decision. */
  limit?: number;
  /** Why the set may omit a target (absent: complete); every reason that applies. */
  open?: OpenReason[];
  /** An interface-dispatch set (always open: structural match unverified). */
  dispatch?: true;
  /**
   * Dispatch only: a type declared in a failed or untrusted file could be a
   * member (layer 1), so the set carries `declarations-may-be-unseen`; with no
   * valid member left it is unresolved with that reason, not plain unresolved.
   */
  unseen?: true;
  /** Failed: it needs code in these failed files (`invalid-code`). */
  invalid?: string[];
  /**
   * Decided by the opt-in toolchain route (W3-L): a definite target, a verified
   * implementer set, or (where the source-only route had a definite project
   * target) an external or builtin callee.
   */
  toolchain?: "definite" | "verified" | "external" | "library";
  /** What the source-only route decided, for the report. */
  from?: "definite" | "candidates" | "unresolved" | "invalid";
  /** The source-only route's different definite target (a disagreement). */
  sourceOnly?: string;
}
/** Why a candidate set is open, i.e. may omit the true target. */
export type OpenReason =
  /** Dispatch on an interface that a type outside the project could satisfy. */
  | "external-implementers-possible"
  /** A name-only set: the receiver's type, and so its package, is unknown. */
  | "receiver-type-unknown"
  /** Declarations of a declaration-lossy package (see W2-B.md) may be unseen. */
  | "declarations-may-be-unseen"
  /** Which `replace` destination Go uses is not proven; one is not captured. */
  | "import-destination-uncertain"
  /** Interface dispatch: members match by name and count only, not proven. */
  | "structural-match-unverified";
