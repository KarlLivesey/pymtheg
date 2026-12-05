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
import {
  payload,
  shapeGap,
  shapeTyping,
  splitReference,
} from "./resolve-typing-steps.js";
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
            (path, offset: number, whole: string) => {
              // A segment after `::` (`<X as Trait>::Item`) is a path's.
              if (whole.slice(Math.max(0, offset - 2), offset) === "::")
                return path;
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
  tuple = false,
): Typing {
  if (!returns || returns === "()") return { gap: "unit-return" };
  return finishType(st, instantiate(returns, params, self), t, tuple);
}

/**
 * An instantiated type as a typing: projections resolved, one reference
 * split off, and shapes that name no type withheld. A tuple is kept only
 * where a pattern takes it apart.
 */
export function finishType(
  st: RustResolver,
  text: string,
  t: Pick<Typed, "loc" | "scope" | "generics">,
  tuple = false,
): Typing {
  const ref = splitReference(st, resolveProjections(st, text));
  if (!ref) return { gap: "reference-to-reference" };
  if (/^[<_?]|\bas\b|\?/.test(ref.text)) return { gap: "generic-return" };
  const typed: Typed = {
    text: ref.text,
    loc: t.loc,
    scope: t.scope,
    generics: t.generics,
    borrow: ref.borrow,
    mutable: true,
    syntax: "",
  };
  // Where a pattern, loop or closure binds it, a tuple is kept to be taken
  // apart and a slice (`&[T]`) is a receiver like any other.
  if (!(tuple && /^\(.*\)$|^\[[^;]*\]$/.test(ref.text))) {
    const gap = shapeGap(st, ref.text, t.generics);
    if (gap)
      return shapeTyping(gap === "generic" ? "generic-return" : gap, typed);
  }
  return typed;
}

/**
 * `<X as Trait>::Name` where `X` is a std type (or a reference to one):
 * the binding of `Name` in X's one impl of the trait covering every
 * instance, else in the trait's one blanket impl (`impl<I: Iterator>
 * IntoIterator for I`). Left as it is when neither exists.
 */
export function resolveProjections(st: RustResolver, text: string): string {
  return projected(st, text).replace(/[\uE000\uE001]/g, "");
}

function projected(st: RustResolver, text: string): string {
  for (let round = 0; round < 8; round++) {
    const at = text.search(/<(?:&(?:mut )?)?@/);
    if (at < 0) return text;
    const parsed = projectionAt(text, at);
    if (!parsed) return text;
    const value = projection(st, parsed.self, parsed.trait, parsed.name);
    if (value === undefined) return text;
    text = text.slice(0, at) + value + text.slice(parsed.end);
  }
  return text;
}

function projectionAt(
  text: string,
  at: number,
): { self: string; trait: string; name: string; end: number } | undefined {
  let depth = 0,
    as = -1;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === "<") depth++;
    else if (c === ">" && text[i - 1] !== "-") {
      depth--;
      if (depth === 0) {
        const name = /^::(\w+)/.exec(text.slice(i + 1));
        if (as < 0 || !name) return;
        return {
          self: text.slice(at + 1, as).trim(),
          trait: text.slice(as + 4, i).trim(),
          name: name[1]!,
          end: i + 1 + name[0].length,
        };
      }
    } else if (depth === 1 && text.startsWith(" as ", i)) as = i;
  }
}

function projection(
  st: RustResolver,
  self: string,
  trait: string,
  name: string,
): string | undefined {
  const ref = /^&(mut )?/.exec(self)?.[0] ?? "";
  const bare = self.slice(ref.length);
  const std = /^\[[^;]*\]$/.test(bare)
    ? { key: "slice", args: [bare.slice(1, -1)] }
    : parseStdText(st, bare);
  const key = /^@([\w:]+)/.exec(trait)?.[1];
  if (!std || !key) return;
  const table = rustStdTable();
  const owner = `${ref ? (ref.includes("mut") ? "&mut " : "&") : ""}${std.key}`;
  const direct = (table.impls.get(owner) ?? []).filter(
    (i) => i.trait.replace(/<.*$/, "") === key,
  );
  if (table.uncertain.has(`I|${owner}|${key}`)) return;
  const bindingOf = (bindings: string) =>
    bindings
      .split("; ")
      .find((b) => b.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  if (direct.length) {
    const impl = direct[0]!;
    const binding = bindingOf(impl.bindings);
    // Bounds an impl adds must hold wherever the projection is well formed.
    const params = impl.universal ?? impl.bounded;
    if (direct.length !== 1 || !params || !binding) return;
    return protect(
      instantiate(
        binding,
        new Map(params.map((p, i) => [p, std.args[i] ?? "_"])),
        self,
      ),
    );
  }
  const blanket = (table.impls.get("*") ?? []).filter(
    (i) => i.trait.replace(/<.*$/, "") === key,
  );
  const binding = blanket.length === 1 && bindingOf(blanket[0]!.bindings);
  const param = blanket[0]?.implType.split(" ")[0];
  if (!binding || !param) return;
  return protect(instantiate(binding, new Map([[param, self]]), self));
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
