// SPDX-License-Identifier: MIT
import { unique } from "./resolver-types.js";

/**
 * What the Go resolver decides for one link, shared by its two routes: the
 * source-only resolution (resolve.ts) and the opt-in toolchain route that
 * may replace a decision with go/types' (toolchain-route.ts).
 */

/** Above this many possible targets an unknown-receiver call stays unresolved. */
export const CANDIDATE_LIMIT = 20;
export interface Decision {
  ids: string[];
  /** Only a definite decision may become a single target. */
  definite: boolean;
  /** Candidate cap for this kind of decision. */
  limit?: number;
  /** Why the set may omit a target (absent: complete, so resolved to every member); every reason that applies. */
  open?: OpenReason[];
  /** An interface-dispatch set (always open: structural match unverified). */
  dispatch?: true;
  /**
   * Every id is a real target (the declarations of one interface method):
   * with several, the link resolves to all of them.
   */
  all?: true;
  /**
   * Dispatch only: a type declared in a failed or untrusted file could be a
   * member (layer 1), so the set carries `declarations-may-be-unseen`; with no
   * valid member left it is unresolved with that reason, not plain unresolved.
   */
  unseen?: true;
  /** Failed: it needs code in these failed files (`invalid-code`). */
  invalid?: string[];
  /**
   * Decided by the opt-in toolchain route (W3-L): a definite target, or
   * (where the source-only route had a definite project target) an
   * external or builtin callee.
   */
  toolchain?: "definite" | "external" | "library";
  /** What the source-only route decided, for the report. */
  from?: "definite" | "candidates" | "unresolved" | "invalid";
  /** The source-only route's different definite target (a disagreement). */
  sourceOnly?: string;
}
/** Why a set of possible targets is open, i.e. may omit the true target (unresolved). */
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
  | "structural-match-unverified"
  /** Several imports may bind the qualifier (package names not proven); only one does. */
  | "qualifier-package-unproven"
  /** As above, and a module whose source states its package name is not downloaded. */
  | "dependency-not-downloaded"
  /** Several targets are possible and only one is right; which is not proven. */
  | "several-possible-targets";
export const UNRESOLVED: Decision = { ids: [], definite: false };
/** An import two modules provide (Go: "ambiguous import"). */
export const AMBIGUOUS_IMPORT: Decision = { ids: [], definite: false };
/**
 * How each property of decisions is combined when their targets together are
 * the answer (a call through several possible function values). Every field of
 * `Decision` must have a rule here (a missing one is a compile error), so no
 * property of a part is dropped: reasons are unioned, openness is the weakest,
 * any part unknown leaves the whole without targets, any failure fails it.
 */
const COMBINE: {
  [K in keyof Required<Decision>]: (
    values: Decision[K][],
  ) => Decision[K] | undefined;
} = {
  ids: (values) =>
    values.some((ids) => !ids.length) ? [] : unique(values.flat()),
  definite: (values) => values.every(Boolean),
  limit: (values) => {
    const limits = values.filter((value) => value !== undefined);
    return limits.length ? Math.min(...limits) : undefined;
  },
  open: (values) => {
    const all = unique(values.flatMap((value) => value ?? []));
    return all.length ? all : undefined;
  },
  dispatch: (values) => (values.some(Boolean) ? true : undefined),
  all: (values) => (values.every(Boolean) ? true : undefined),
  unseen: (values) => (values.some(Boolean) ? true : undefined),
  invalid: (values) => {
    const all = values.flatMap((value) => value ?? []);
    return all.length ? unique(all).sort() : undefined;
  },
  // Toolchain decisions are never combined (they decide one link); the first
  // part's value, if any, is kept.
  toolchain: (values) => values.find((value) => value !== undefined),
  from: (values) => values.find((value) => value !== undefined),
  sourceOnly: (values) => values.find((value) => value !== undefined),
};
export const combine = (parts: Decision[]): Decision => {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(COMBINE) as (keyof Decision)[]) {
    const merge = COMBINE[key] as (values: unknown[]) => unknown;
    const value = merge(parts.map((part) => part[key]));
    if (value !== undefined) out[key] = value;
  }
  const decision = out as unknown as Decision;
  // A failure fails the whole: no targets.
  return decision.invalid ? { ...decision, ids: [] } : decision;
};
/** A failed link: it needs code in these failed files (no target, no candidates). */
export const failed = (files: string[]): Decision => ({
  ids: [],
  definite: false,
  invalid: unique(files).sort(),
});
