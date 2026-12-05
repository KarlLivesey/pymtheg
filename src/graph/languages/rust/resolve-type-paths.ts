// SPDX-License-Identifier: MIT
/** A trait's associated function called through a checkout type path. */
import type { GraphSymbol } from "../../types.js";
import { implies } from "./resolve-attributes.js";
import { data, str, unique, withoutLifetimes } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { itemPresence } from "./resolve-lazy.js";
import { expandType, reachable } from "./resolve-lookup-path.js";
import { unknownMethods } from "./resolve-members.js";
import { relevantFailures } from "./resolve-scope-effects.js";
import type { RustResolver } from "./resolve-state.js";
import type { Place } from "./resolve-types.js";

/**
 * `Type::f(..)` where `Type` has no inherent `f`. rustc then searches the
 * traits in scope that `Type` implements (E0599 when none is in scope), and
 * two applicable ones are an error (E0034), a library blanket impl
 * included. So when one checkout trait in scope supplies `f` to `Type`
 * through its one impl for that type, code that compiles calls that impl's
 * `f` (or the trait's default body). A generic trait (`From<T>`) can have
 * several impls for one type, chosen by inference: those stay withheld.
 */
export function traitPathTarget(
  st: RustResolver,
  typePath: string,
  name: string,
  loc: Place,
  scope: string,
  callerGenerics: string,
): GraphSymbol | undefined {
  if (relevantFailures(st, loc.crate.root).length) return undefined;
  const ex = expandType(
    st,
    typePath,
    loc,
    scope,
    new Set(),
    new Set(callerGenerics.split(",")),
  );
  if (ex.unknown || ex.externalShape || /^&/.test(ex.text)) return undefined;
  const type = find(st, ex.text, ex.loc, ex.scope, "type");
  const t = type.symbols[0];
  if (
    !t ||
    !type.complete ||
    type.failedFiles?.length ||
    type.symbols.length !== 1 ||
    !["struct", "enum", "union"].includes(t.kind)
  )
    return undefined;
  const matches = st.methodIndex.get(`${t.id}|${name}`) ?? [];
  const m = matches[0];
  if (
    !m ||
    matches.length !== 1 ||
    m.inherent ||
    m.uncertain ||
    m.bounded ||
    unknownMethods(st, loc.crate.root, name).length ||
    !reachable(st, loc.crate.root).has(m.ownerRoot) ||
    itemPresence(st, m.symbol).length ||
    m.conditions.some(
      (c) =>
        m.ownerRoot !== loc.crate.root || !implies(st, loc.conditions ?? [], c),
    ) ||
    // The impl covers the written type whatever its arguments.
    !(
      m.universal ||
      (!m.generics.some((g) => !g.startsWith("'")) &&
        !withoutLifetimes(ex.text).includes("<"))
    )
  )
    return undefined;
  const impl = st.byLocalKey.get(m.implKey);
  const written = str(data(impl ?? {}).trait);
  if (!impl || !written || withoutLifetimes(written).includes("<"))
    return undefined;
  if (itemPresence(st, impl).length) return undefined;
  const trait = find(
    st,
    written,
    m.declarationPlace,
    str(data(impl).scope),
    "type",
  );
  const declared = trait.symbols[0];
  if (
    !declared ||
    !trait.complete ||
    unique(trait.symbols).length !== 1 ||
    declared.kind !== "trait" ||
    data(declared).traitGeneric
  )
    return undefined;
  // The trait must be in scope at the call by its own name.
  const here = find(st, declared.name, loc, scope, "type");
  if (
    !here.complete ||
    unique(here.symbols).length !== 1 ||
    here.symbols[0]!.id !== declared.id
  )
    return undefined;
  return m.symbol;
}
