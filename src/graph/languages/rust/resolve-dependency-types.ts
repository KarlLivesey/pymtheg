// SPDX-License-Identifier: MIT
/**
 * The type of a call to a dependency type's associated function named by
 * path (`itoa::Buffer::new()`), from the function's signature in the crate's
 * own source. The written return type is read in the crate's terms: `Self`
 * and the type's own name are the type the path names, primitives stay, and
 * standard prelude types (`Option`, `Result`, `Vec` …) are the std types
 * the crate's edition brings. Any other name inside a std type's arguments
 * is unknown (`_`); anywhere else the result is withheld.
 */
import { crateSource } from "./dependency-source.js";
import { dependencyInherentMethod } from "./resolve-dependency-methods.js";
import { sourceAssociatedFunction } from "./library-registry.js";
import { preludePath } from "./library-std.js";
import { compact, withoutLifetimes } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { withoutTurbofish } from "./resolve-library.js";
import type { RustResolver } from "./resolve-state.js";
import { finishType, stdText } from "./resolve-std-types.js";
import type { Place, Typed, Typing } from "./resolve-types.js";
import { stdPathItems } from "./std-table.js";

const PRIMITIVE =
  /^(?:bool|char|str|u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize|f32|f64)$/;

export function dependencyPathType(
  st: RustResolver,
  path: string,
  arity: number,
  loc: Place,
  scope: string,
): Typing | undefined {
  const written = withoutTurbofish(compact(path));
  const at = written.lastIndexOf("::");
  if (at <= 0 || /[<(]/.test(written)) return undefined;
  const owner = written.slice(0, at);
  const name = written.slice(at + 2);
  let found;
  st.libraryLookup = true;
  try {
    found = find(st, owner, loc, scope, "type");
  } finally {
    st.libraryLookup = false;
  }
  const lib = found.library;
  if (
    !found.complete ||
    found.failedFiles?.length ||
    found.symbols.length ||
    lib?.unit.ecosystem !== "cargo" ||
    !lib.source
  )
    return undefined;
  const fn = sourceAssociatedFunction(lib.source, lib.parts, name);
  if (!fn) return undefined;
  if (fn.arity + (fn.form === "none" ? 0 : 1) !== arity)
    return { gap: "callee-unresolved" };
  const edition = crateSource(lib.source.reader, lib.source.key)?.edition;
  const text = edition && callerType(fn.returns, fn.owner, owner, edition);
  if (!text) return { gap: "generic-return" };
  return finishType(st, text, { loc, scope, generics: "" });
}

/**
 * The type of a method call on a dependency type's value (`buf.format(..)`):
 * the inherent method the call reaches, read as for a path call, with
 * `Self` the receiver's own written type.
 */
export function dependencyMethodType(
  st: RustResolver,
  t: Typed,
  name: string,
  arity: number,
  loc: Place,
  site: { file: string; scope: string },
): Typing | undefined {
  const selected = dependencyInherentMethod(st, t, name, loc, site, undefined);
  if (!selected) return undefined;
  const { lib, method, self } = selected;
  if (method.arity !== arity) return { gap: "receiver-method-unresolved" };
  const edition = crateSource(lib.source.reader, lib.source.key)?.edition;
  const text =
    edition && callerType(method.returns, method.owner, self, edition);
  if (!text) return { gap: "generic-return" };
  return finishType(st, text, {
    loc: t.loc,
    scope: t.scope,
    generics: t.generics,
  });
}

/**
 * A dependency's written type in the caller's terms (see the file comment),
 * or undefined. `nested` marks a std type's argument, where an unknown name
 * is `_`.
 */
export function callerType(
  written: string,
  own: string,
  self: string,
  edition: string,
  nested = false,
): string | undefined {
  const unknown = nested ? "_" : undefined;
  const text = withoutLifetimes(written).trim();
  if (!text) return unknown;
  const reference = /^&\s*(mut\s+)?/.exec(text);
  if (reference) {
    const inner = callerType(
      text.slice(reference[0].length),
      own,
      self,
      edition,
      nested,
    );
    return inner && `&${reference[1] ? "mut " : ""}${inner}`;
  }
  const m = /^([_\p{ID_Start}][_\p{ID_Continue}]*)(<.*>)?$/u.exec(text);
  if (!m) return unknown;
  const [, head, args] = m;
  if ((head === "Self" || head === own) && !args) return self;
  if (PRIMITIVE.test(head!) && !args) return head;
  const home = preludePath(
    head!,
    edition as Parameters<typeof preludePath>[1],
    "type",
  );
  const items = home ? stdPathItems("std", home.join("::")) : [];
  const key = items.length === 1 ? items[0]!.key : undefined;
  if (!key) return unknown;
  const parts = args ? splitArgumentsText(args) : [];
  if (!parts) return unknown;
  return stdText(
    key,
    parts.map((a) => callerType(a, own, self, edition, true) ?? "_"),
  );
}

/** `<A, B<C>>` split at its top-level commas. */
function splitArgumentsText(args: string): string[] | undefined {
  const inner = args.slice(1, -1);
  const out: string[] = [];
  let depth = 0,
    start = 0;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if ("<([".includes(c)) depth++;
    else if (">)]".includes(c) && inner[i - 1] !== "-") depth--;
    else if (c === "," && depth === 0) {
      out.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) return undefined;
  const last = inner.slice(start).trim();
  if (last) out.push(last);
  return out;
}
