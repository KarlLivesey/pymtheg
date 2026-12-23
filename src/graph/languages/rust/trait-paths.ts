// SPDX-License-Identifier: MIT
// Whether two library paths name one trait. A trait has the path it is
// declared at and those it is exported at (`iter::Iterator`).
import type { LibraryTarget } from "../../types.js";
import { stdPathItems, stdTraitItems } from "./std-table.js";

/** Where a standard trait is declared, as the standard table writes it. */
function standardKey({ unit, symbol, evidence }: LibraryTarget) {
  const written = `${unit}::${symbol}`;
  if (evidence === "toolchain-declaring-path") return written;
  const traits = stdPathItems(unit, symbol!).filter(
    (item) => item.kind === "r",
  );
  return traits.length === 1 ? traits[0]!.key : undefined;
}

/**
 * Whether the trait an impl names is the one declared at `declared`.
 * Undefined where nothing proves either: the impl's path may be a re-export.
 */
export function isDeclaredTrait(
  named: LibraryTarget,
  declared: LibraryTarget,
  /** A method of the trait `named` means. */
  method: string,
): boolean | undefined {
  const standard = (one: LibraryTarget) => one.ecosystem === "rust-std";
  if (
    named.symbol === declared.symbol &&
    (named.unit === declared.unit || (standard(named) && standard(declared)))
  )
    return named.ecosystem === declared.ecosystem;
  if (!standard(named))
    return named.evidence === "toolchain-declaring-path" ? false : undefined;
  const key = standardKey(named);
  if (!key) return undefined;
  if (!standard(declared)) return false;
  const other = standardKey(declared)!;
  if (key === other) return true;
  // The table is one version's: a path it does not have may be one that moved.
  const known = (trait: string) => stdTraitItems(trait, method).length > 0;
  return known(key) && known(other) ? false : undefined;
}
