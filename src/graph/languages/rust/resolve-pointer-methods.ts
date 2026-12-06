// SPDX-License-Identifier: MIT
/**
 * A method of a checkout type called through a standard pointer to it:
 * `ws.find()` with `ws: Arc<Workspace>`, `Rc<T>`, `Box<T>`. rustc's probe
 * tries the pointer at the first step and reaches the pointee through its
 * `Deref` at the next, so the pointee's method is the call's only when no
 * candidate can come at the pointer's step: no inherent method of the
 * pointer's of the name, and no trait in scope, standard blanket or unread
 * code offering it (`laterStepClear`). `Arc` and `Rc` give only shared
 * access to the pointee; `Box` gives the pointee itself.
 */
import { compact, str } from "./resolve-common.js";
import { methods } from "./resolve-methods.js";
import { receiverForm } from "./resolve-bounds.js";
import type { RustResolver } from "./resolve-state.js";
import {
  laterStepClear,
  type ObjectReceiver,
  POINTERS,
  standardPointer,
} from "./resolve-trait-objects.js";
import type { Data, Found } from "./resolve-types.js";
import { splitReference } from "./resolve-typing-steps.js";
import { stdMethods, stdMethodUncertain } from "./std-table.js";

/** Each pointer's std table key. */
const KEYS = new Map([
  ["Box", "alloc::boxed::Box"],
  ["Rc", "alloc::rc::Rc"],
  ["Arc", "alloc::sync::Arc"],
]);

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
    /^((?:::)?(?:[_\p{ID_Start}][_\p{ID_Continue}]*::)*)(Box|Rc|Arc)<([\s\S]+)>$/u.exec(
      text,
    );
  if (!m) return undefined;
  const pointer = m[2]!;
  const inner = m[3]!.trim();
  const name = compact(str(d.method));
  if (
    /^(?:dyn|impl)\b|^&|^\(|^\[|,/.test(inner) ||
    !standardPointer(
      st,
      `${m[1]}${pointer}`,
      POINTERS.get(pointer)!,
      receiver,
    ) ||
    stdMethods(KEYS.get(pointer)!, name).length ||
    stdMethodUncertain(KEYS.get(pointer)!, name) ||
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
    pointer === "Box",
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
    !target ||
    (pointer !== "Box" && receiverForm(target) !== "shared")
  )
    return undefined;
  return found;
}
