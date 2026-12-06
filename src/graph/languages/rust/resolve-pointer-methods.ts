// SPDX-License-Identifier: MIT
/**
 * A method of a checkout type called through a standard pointer to it:
 * `ws.find()` with `ws: Arc<Workspace>`, `Rc<T>`, `Box<T>`, or any std type
 * the std table shows dereferencing to its parameter (`stdPointers`). rustc's
 * probe tries the pointer at the first step and reaches the pointee through
 * its `Deref` at the next, so the pointee's method is the call's only when no
 * candidate can come at the pointer's step: no inherent method of the
 * pointer's of the name, and no trait in scope, standard blanket or unread
 * code offering it (`laterStepClear`). A pointer without `DerefMut` gives only
 * shared access to the pointee; only the owned box can be moved out of
 * (Reference, "Box" and "Method call expressions").
 */
import { compact, str } from "./resolve-common.js";
import { methods } from "./resolve-methods.js";
import { receiverForm } from "./resolve-bounds.js";
import type { RustResolver } from "./resolve-state.js";
import {
  laterStepClear,
  type ObjectReceiver,
  standardPointerNamed,
} from "./resolve-trait-objects.js";
import type { Data, Found } from "./resolve-types.js";
import { splitReference } from "./resolve-typing-steps.js";
import { stdMethods, stdMethodUncertain } from "./std-table.js";

/** The language's owned box, the one pointer a value can be moved out of. */
const OWNED_BOX = "alloc::boxed::Box";

export function pointerMethod(
  st: RustResolver,
  receiver: ObjectReceiver,
  d: Data,
  site: { file: string; scope: string },
): Found | undefined {
  const ref = splitReference(st, receiver.text);
  if (!ref) return undefined;
  const text = compact(ref.text);
  const m =
    /^((?:::)?(?:[_\p{ID_Start}][_\p{ID_Continue}]*::)*[_\p{ID_Start}][_\p{ID_Continue}]*)<([\s\S]+)>$/u.exec(
      text,
    );
  if (!m) return undefined;
  const inner = m[2]!.trim();
  const name = compact(str(d.method));
  if (/^(?:dyn|impl)\b|^&|^\(|^\[|,/.test(inner)) return undefined;
  const pointer = standardPointerNamed(st, m[1]!, receiver);
  if (
    !pointer ||
    stdMethods(pointer.key, name).length ||
    stdMethodUncertain(pointer.key, name) ||
    !laterStepClear(st, name, new Set(), receiver.loc, site)
  )
    return undefined;
  const found = methods(
    st,
    inner,
    name,
    receiver.loc,
    receiver.scope,
    true,
    "owned",
    pointer.mutable,
    Number(d.argumentCount),
    "",
    Number(d.argumentMinimum ?? d.argumentCount),
    str(d.genericBindings),
    "",
    receiver.loc,
    site,
  );
  const [target] = found.symbols;
  if (
    !found.complete ||
    found.symbols.length !== 1 ||
    found.failedFiles?.length ||
    !target
  )
    return undefined;
  const form = receiverForm(target);
  if (
    form === "shared" ||
    (form === "mutable" && pointer.mutable) ||
    (form === "owned" && pointer.key === OWNED_BOX)
  )
    return found;
  return undefined;
}
