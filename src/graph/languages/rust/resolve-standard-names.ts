// SPDX-License-Identifier: MIT
// The standard macros the resolver may assume cannot bind a name where they
// are invoked: those the installed toolchain shows neutral (std-macro-facts.ts)
// that a stable standard crate root exports. Without the toolchain's facts
// there are none, and every such invocation is withheld as opaque.
import { standardMacroUnits } from "./library-std.js";
import type { RustResolver } from "./resolve-state.js";
import { ownedCache } from "./owned-caches.js";

const neutral = ownedCache<RustResolver, ReadonlySet<string>>();

export function neutralStandardMacros(st: RustResolver): ReadonlySet<string> {
  let names = neutral.get(st);
  if (!names) {
    names = new Set(
      (st.ctx.dependencyReader?.sources.standardMacros ?? []).filter(
        (name) => standardMacroUnits(name).size > 0,
      ),
    );
    neutral.set(st, names);
  }
  return names;
}

/** The neutral standard macro a written path names, if it names one. */
export function standardMacroName(
  st: RustResolver,
  path: string,
): string | null {
  const match = /^(?:(?:::)?(?:std|core|alloc)::)?([a-z_]+)$/.exec(path);
  return match && neutralStandardMacros(st).has(match[1]!) ? match[1]! : null;
}
