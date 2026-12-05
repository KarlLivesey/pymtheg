// SPDX-License-Identifier: MIT
/**
 * Standard library types in receiver typing. A std type travels as
 * `@<declaring key><arguments>`: the key names the generated table's type,
 * and each argument is written text read at the receiver's own scope.
 * A table signature becomes such a type by substituting the receiver's
 * arguments for the impl's parameters; anything the receiver does not fix
 * (a method's own parameters, an omitted default) becomes `_`, unknown.
 */
import { splitArguments } from "./resolve-arguments.js";
import { withoutLifetimes } from "./resolve-common.js";
import type { RustResolver } from "./resolve-state.js";
import type { Typed, Typing } from "./resolve-types.js";
import { payload, shapeGap, splitReference } from "./resolve-typing-steps.js";
import { rustStdTable } from "./std-table.js";

export type StdTyped = { key: string; args: string[] };

export function stdText(key: string, args: readonly string[]): string {
  return `@${key}${args.length ? `<${args.join(", ")}>` : ""}`;
}

/** Whether a receiver type (after one reference) is a std type. */
export const isStdText = (text: string) =>
  /^@/.test(text.trim().replace(/^&\s*(?:mut\b\s*)?/, ""));

/** The key and arguments of a `@key<args>` text, aliases expanded. */
export function parseStdText(
  st: RustResolver,
  text: string,
  depth = 0,
): StdTyped | undefined {
  const m =
    /^@((?:core|alloc|std)(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)+)/u.exec(
      text.trim(),
    );
  if (!m) return;
  const rest = withoutLifetimes(text.trim().slice(m[0].length));
  const args = rest ? splitArguments(st, rest) : [];
  if (!args || (rest && !rest.endsWith(">"))) return;
  const alias = rustStdTable().types.get(m[1]!);
  if (alias?.kind !== "a") return { key: m[1]!, args };
  if (depth > 4) return;
  const target = instantiate(
    alias.flags.replace(/^=\s*/, ""),
    new Map(parameterNames(alias.generics).map((p, i) => [p, args[i] ?? "_"])),
    "_",
  );
  return parseStdText(st, target, depth + 1);
}

/** The names of a table generics text (`T; A: core::alloc::Allocator`). */
export function parameterNames(generics: string): string[] {
  return generics
    .split("; ")
    .filter((g) => g && !g.startsWith("where "))
    .map((g) =>
      g
        .split(":")[0]!
        .replace(/^const\s+/, "")
        .trim(),
    );
}

/**
 * A table type with parameters replaced, `Self` replaced, declaring paths
 * marked as std types, and any other parameter-like name made unknown.
 */
export function instantiate(
  text: string,
  params: ReadonlyMap<string, string>,
  self: string,
): string {
  // Protected parts are already instantiated.
  return text
    .split(/(\uE000[^\uE000\uE001]*\uE001)/)
    .map((part, i) =>
      i % 2
        ? part.slice(1, -1)
        : part.replace(
            /@?[_\p{ID_Start}][_\p{ID_Continue}]*(?:::[_\p{ID_Start}][_\p{ID_Continue}]*)*/gu,
            (path) => {
              if (path.startsWith("@")) return path;
              if (/^(?:core|alloc|std)::/.test(path)) return `@${path}`;
              if (path === "Self") return self;
              const value = params.get(path);
              if (value !== undefined) return value;
              // Table parameters are single capitalized names; primitives
              // and keywords are lower case.
              return /^[A-Z]/.test(path) && !path.includes("::") ? "_" : path;
            },
          ),
    )
    .join("");
}

/** Marks instantiated text so a later `instantiate` keeps it as it is. */
export const protect = (text: string) => `\uE000${text}\uE001`;

/** The type a table signature's result has at a receiver. */
export function stdResult(
  st: RustResolver,
  returns: string,
  params: ReadonlyMap<string, string>,
  self: string,
  t: Pick<Typed, "loc" | "scope" | "generics">,
): Typing {
  if (!returns || returns === "()") return { gap: "unit-return" };
  const text = instantiate(returns, params, self);
  const ref = splitReference(st, text);
  if (!ref) return { gap: "reference-to-reference" };
  if (/^[<_?]|\bas\b|\?/.test(ref.text)) return { gap: "generic-return" };
  const gap = shapeGap(st, ref.text, "");
  if (gap) return { gap: gap === "generic" ? "generic-return" : gap };
  return {
    text: ref.text,
    loc: t.loc,
    scope: t.scope,
    generics: t.generics,
    borrow: ref.borrow,
    mutable: true,
    syntax: "",
  };
}

/**
 * `?` on a std `Result<T, E>` or `Option<T>` typed from a signature: `T`.
 * Undefined for a receiver that is not a std type.
 */
export function stdTry(st: RustResolver, t: Typed): Typing | undefined {
  if (!isStdText(t.text)) return undefined;
  const parsed = t.borrow === "owned" ? parseStdText(st, t.text) : undefined;
  if (
    t.future ||
    !parsed?.args[0] ||
    !["core::result::Result", "core::option::Option"].includes(parsed.key)
  )
    return { gap: "try-wrapper" };
  return payload(st, parsed.args[0], t.loc, t.scope, t.generics);
}
