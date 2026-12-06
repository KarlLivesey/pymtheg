// SPDX-License-Identifier: MIT
// The type of a standard macro's expression (`vec![..]`, `format!(..)`): the
// result head rustc gives it whatever its input (std-macro-results.ts), with
// its type's own arguments unknown, as for a std path call. Only where the
// name is proved the standard macro at its site; a workspace or imported
// macro of the same name leaves the gap.
import { compact, str } from "./resolve-common.js";
import { siteLoc, standardSafe } from "./resolve-macro-safety.js";
import type { RustResolver } from "./resolve-state.js";
import {
  finishType,
  parameterNames,
  stdText,
} from "./resolve-std-types.js";
import type { Data, Place, Typing } from "./resolve-types.js";
import { standardMacroResult } from "./std-macro-table.js";
import { rustStdTable } from "./std-table.js";

export function standardMacroType(
  st: RustResolver,
  r: Data,
  loc: Place,
  file: string,
): Typing {
  const name = compact(str(r.n));
  const result = standardMacroResult(name.split("::").at(-1)!);
  const site = st.macroSites.get(`${file}|${Number(r.o)}`);
  const scope = str(r.s);
  if (
    !result ||
    !site ||
    !standardSafe(st, name, site, siteLoc(st, site, loc), scope)
  )
    return { gap: "macro" };
  const ref = /^&(?:mut )?/.exec(result)?.[0] ?? "";
  const key = result.slice(ref.length);
  const generics = key.includes("::")
    ? rustStdTable().types.get(key)?.generics
    : "";
  if (generics === undefined) return { gap: "macro" };
  const own = parameterNames(generics).map(() => "_");
  return finishType(
    st,
    ref + (key.includes("::") ? stdText(key, own) : key),
    { loc, scope, generics: "" },
  );
}
