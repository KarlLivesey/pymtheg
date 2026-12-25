// SPDX-License-Identifier: MIT
/**
 * Std trait methods on checkout receivers (`foo.clone()`, `foo.into()`,
 * `foo.to_string()`). Rust's probe finds a type's inherent methods first and
 * then the traits in scope, at the receiver's steps and then its deref
 * targets'. With no inherent method of the name on a checkout type without
 * `Deref`, and one std trait in scope as the only source of the name,
 * every candidate is that trait's item: the call links to the type's own
 * written method if that is the only one it can be, else to the trait's.
 */
import { data, str, withoutLifetimes } from "./resolve-common.js";
import { clearReceiverScope } from "./resolve-core-receiver.js";
import { find } from "./resolve-find.js";
import { itemPresence } from "./resolve-lazy.js";
import { expandType } from "./resolve-lookup-path.js";
import type { RustResolver } from "./resolve-state.js";
import { soleWrittenMethod } from "./resolve-std-paths.js";
import {
  type Site,
  soleStdTraitItem,
  type StdSelection,
} from "./resolve-std-probe.js";
import { implementedOutside } from "./resolve-trait-risk.js";
import type { Place, Typed } from "./resolve-types.js";
import { declarationPlace, splitReference } from "./resolve-typing-steps.js";

const derefMethods = ["deref", "deref_mut"];

export function checkoutTraitAt(
  st: RustResolver,
  t: Typed,
  name: string,
  arity: number,
  loc: Place,
  site: Site,
): StdSelection | undefined {
  const ref = splitReference(st, t.text);
  if (
    !ref ||
    (ref.borrow !== "owned" && t.borrow !== "owned") ||
    t.future ||
    t.loc.uncertain ||
    t.loc.directoryUnverified ||
    !clearReceiverScope(st, t.loc, t.scope)
  )
    return;
  const borrow = ref.borrow === "owned" ? t.borrow : ref.borrow;
  const generics = new Set(t.generics.split(",").filter(Boolean));
  const ex = expandType(st, ref.text, t.loc, t.scope, new Set(), generics);
  if (ex.unknown || ex.externalShape || /^&/.test(ex.text)) return;
  const found = find(st, ex.text, ex.loc, ex.scope, "type");
  const type = found.symbols[0];
  if (
    !found.complete ||
    found.failedFiles?.length ||
    found.symbols.length !== 1 ||
    !type ||
    !["struct", "enum", "union"].includes(type.kind) ||
    itemPresence(st, type).length
  )
    return;
  const place = declarationPlace(st, type);
  if (!place || !clearReceiverScope(st, place, str(data(type).scope))) return;
  // An inherent method of the name, an unknown derive or attribute that
  // could write one, or a deref step to another type's methods.
  const own = (n: string) => st.methodIndex.get(`${type.id}|${n}`) ?? [];
  if (own(name).some((m) => m.inherent)) return;
  if (derefMethods.some((n) => own(n).length)) return;
  const outside = implementedOutside(st, type);
  if (outside.unknown || outside.names.has("Deref")) return;
  if (outside.names.has("DerefMut")) return;
  const sole = soleStdTraitItem(st, name, arity, loc, site);
  if (!sole) return;
  const self = withoutLifetimes(ref.text);
  // `self` by value through a reference can be the reference's own.
  const byReference = sole.item.receiver === "owned" && borrow !== "owned";
  return {
    symbol: sole.symbol,
    unit: sole.unit,
    available: sole.available,
    // Associated types come from the checkout's impl, which the table does
    // not hold; a by-value item through a reference may have it as `Self`.
    returns:
      byReference || /<Self as /.test(sole.item.returns)
        ? "?"
        : sole.item.returns,
    params: new Map(),
    self,
    inputs: sole.item.params,
    generics: sole.item.generics,
    // `self: Arc<Self>` is held in a way not known here: the pointer can
    // have a method of the name itself.
    own:
      byReference || borrow === "unknown"
        ? undefined
        : soleWrittenMethod(st, type, sole.symbol, loc),
  };
}
