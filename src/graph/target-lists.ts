// SPDX-License-Identifier: MIT
/**
 * What the `targets` in an open link's data say of the items they leave out.
 * They are what is known of the link: other items may be its target too,
 * unless every declaration of the name was found.
 */

/** Every declaration of the name is known, and a build may have none. */
export const MAY_BE_ABSENT = "conditional-name-may-be-absent";
/** What one build gives was added; another gives something else. */
export const DIFFERS_BY_BUILD = "differs-by-build";

/** Why a call is open although the compiler names what it calls: more than
 * its answer may be there. Such a link lists what the compiler names. */
export const NAMED_BY_COMPILER: ReadonlySet<unknown> = new Set([
  "receiver-unverified",
  "object-producer-unverified",
  "multiple-object-producers",
  "missing-global-types",
]);

interface OpenData {
  targets?: unknown;
  targetCount?: unknown;
  uncertainty?: unknown;
}

/**
 * An open link's reasons, one by one: they are stored joined with "; "
 * (`uncertainty`). Every reason test reads this list, never the joined string.
 */
export const uncertaintyReasons = (value: unknown): string[] =>
  typeof value === "string" && value
    ? value
        .split(";")
        .map((reason) => reason.trim())
        .filter(Boolean)
    : [];

/**
 * `all`: nothing else can be the target. `some`: others are known to be left
 * out. Undefined: the link does not say, or lists none. Go resolves a set it
 * knows to be whole, and TypeScript never says that an open one is.
 */
export function targetsListed({
  targets,
  targetCount,
  uncertainty,
}: OpenData): "all" | "some" | undefined {
  if (!Array.isArray(targets) || !targets.length) return undefined;
  const reasons = uncertaintyReasons(uncertainty);
  const others = reasons.filter((reason) => reason !== DIFFERS_BY_BUILD);
  // Any other reason beside it may bring one more: a macro, a receiver.
  if (others.length && others.every((reason) => reason === MAY_BE_ABSENT))
    return "all";
  return targetCount !== undefined || others.length < reasons.length
    ? "some"
    : undefined;
}
