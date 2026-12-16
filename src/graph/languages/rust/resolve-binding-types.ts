// SPDX-License-Identifier: MIT
/**
 * C-10: the types of locals bound by patterns, `for` loops and closure
 * parameters. A pattern takes its scrutinee apart with Rust's default
 * binding modes (Reference, "Binding modes"): a non-reference pattern
 * matched against a reference dereferences it and binds by reference from
 * then on. A `for` binding is `IntoIterator::Item` of the iterated value; a
 * closure parameter is the argument of the `Fn` bound the callee places on
 * the closure.
 */
import type { GraphSymbol } from "../../types.js";
import { splitArguments } from "./resolve-arguments.js";
import { compact, data, str } from "./resolve-common.js";
import { coreReceiver } from "./resolve-core-receiver.js";
import { find } from "./resolve-find.js";
import { itemPresence } from "./resolve-lazy.js";
import { expandType } from "./resolve-lookup-path.js";
import type { RustResolver } from "./resolve-state.js";
import { checkoutTraitAt } from "./resolve-std-checkout.js";
import { type Site, stdMethodAt } from "./resolve-std-probe.js";
import {
  finishType,
  instantiate,
  parameterNames,
  resolveProjections,
  stdText,
} from "./resolve-std-types.js";
import type { Data, Place, Typed, Typing } from "./resolve-types.js";
import { declarationPlace, fieldOf, isGap } from "./resolve-typing-steps.js";
import { rustStdTable } from "./std-table.js";

type Mode = "move" | "ref" | "refmut";

/** A pattern binding's type: the scrutinee taken apart step by step. */
export function patternType(
  st: RustResolver,
  t: Typed,
  steps: readonly Data[],
  ref: string,
  mutBinding: boolean,
  loc: Place,
): Typing {
  let mode = "move" as Mode;
  let cur: Typing = t;
  for (const step of steps) {
    if (isGap(st, cur)) return cur;
    if (cur.future) return { gap: "future-receiver" };
    // Default binding modes: a non-reference pattern against a reference.
    if (step.k !== "d" && cur.borrow !== "owned") {
      mode = cur.borrow === "mutable" && mode !== "ref" ? "refmut" : "ref";
      cur = { ...cur, borrow: "owned" };
    }
    switch (str(step.k)) {
      case "d":
        if (cur.borrow === "owned" || mode !== "move")
          return { gap: "pattern-shape" };
        cur = { ...cur, borrow: "owned", mutable: cur.borrow === "mutable" };
        break;
      case "tt":
        cur = tupleElement(st, cur, Number(step.i));
        break;
      case "tv":
        cur = variantField(st, cur, str(step.p), String(Number(step.i)), loc);
        break;
      case "sf":
        cur = variantField(st, cur, str(step.p), str(step.n), loc);
        break;
      default:
        return { gap: "pattern-shape" };
    }
  }
  if (isGap(st, cur)) return cur;
  if (mutBinding && mode !== "move") return { gap: "pattern-shape" };
  const borrow =
    ref || (mode === "ref" ? "shared" : mode === "refmut" ? "mutable" : "");
  if (!borrow) return cur;
  if (cur.borrow !== "owned") return { gap: "reference-to-reference" };
  return { ...cur, borrow, mutable: borrow === "mutable" };
}

function tupleElement(st: RustResolver, t: Typed, i: number): Typing {
  const text = compact(t.text);
  if (!/^\(.*\)$/.test(text)) return { gap: "pattern-shape" };
  const items = splitArguments(st, `<${text.slice(1, -1)}>`);
  const item = items?.[i];
  if (!items || item === undefined) return { gap: "pattern-shape" };
  return finishType(st, item, t, true);
}

/** Index checkout variants only when a pattern needs one. */
function patternVariant(st: RustResolver, file: string, identity: string) {
  if (!st.variantsByFile) {
    st.variantsByFile = new Map();
    for (const s of st.symbols) {
      if (s.kind !== "variant") continue;
      let variants = st.variantsByFile.get(s.file);
      if (!variants) {
        variants = new Map<string, GraphSymbol | null>();
        st.variantsByFile.set(s.file, variants);
      }
      variants.set(s.identity, variants.has(s.identity) ? null : s);
    }
  }
  return st.variantsByFile.get(file)?.get(identity);
}

/**
 * A tuple field (`"0"`, `"1"` …) or named field of the variant or struct a
 * pattern path names. Type checking makes the path a variant or struct of
 * the scrutinee's own type, so its last segment selects it.
 */
function variantField(
  st: RustResolver,
  t: Typed,
  path: string,
  name: string,
  loc: Place,
): Typing {
  const last = path.replace(/<.*$/, "").split("::").at(-1)!;
  const std = coreReceiver(st, t);
  if (std) {
    const variant = rustStdTable().variants.get(`${std.key}|${last}`);
    if (!variant) return { gap: "pattern-shape" };
    const index = variant.tuple
      ? Number(name)
      : variant.fields.findIndex((f) => f.startsWith(`${name}: `));
    const text = variant.fields[index]?.replace(/^\w+: /, "");
    if (!text || text === "?") return { gap: "pattern-shape" };
    const generics = parameterNames(
      rustStdTable().types.get(std.key)?.generics ?? "",
    );
    return finishType(
      st,
      instantiate(
        text,
        new Map(generics.map((g, i) => [g, std.args[i] ?? "_"])),
        std.self,
      ),
      t,
      true,
    );
  }
  const ex = expandType(
    st,
    t.text,
    t.loc,
    t.scope,
    new Set(),
    new Set(t.generics.split(",").filter(Boolean)),
  );
  if (ex.unknown || ex.externalShape) return { gap: "pattern-shape" };
  const found = find(st, ex.text, ex.loc, ex.scope, "type");
  const type = found.symbols[0];
  if (
    !found.complete ||
    found.failedFiles?.length ||
    found.symbols.length !== 1 ||
    !type ||
    itemPresence(st, type).length
  )
    return { gap: "pattern-shape" };
  if (type.kind === "struct") return fieldOf(st, t, name, loc);
  if (type.kind !== "enum") return { gap: "pattern-shape" };
  const variant = patternVariant(st, type.file, `${type.identity}::${last}`);
  if (!variant || itemPresence(st, variant).length)
    return { gap: "pattern-shape" };
  const entry = ((data(variant).fields ?? []) as string[][]).find(
    (f) => f[0] === name,
  );
  const place = declarationPlace(st, type);
  if (!entry || !place) return { gap: "pattern-shape" };
  const generics = ((data(variant).typeGenerics ?? []) as string[]).join(",");
  return finishType(
    st,
    entry[1]!,
    { loc: place, scope: str(data(variant).scope), generics },
    true,
  );
}

/** A `for` binding: `<T as IntoIterator>::Item` of the iterated value. */
export function iterItemType(st: RustResolver, t: Typed): Typing {
  const std = coreReceiver(st, t);
  if (!std || t.future) return { gap: "iterator-item" };
  const ref =
    std.borrow === "shared" ? "&" : std.borrow === "mutable" ? "&mut " : "";
  const self = `${ref}${std.key === "slice" || std.self.startsWith("@") ? std.self : stdText(std.key, std.args)}`;
  if (!std.key.includes("::") && std.key !== "slice")
    return { gap: "iterator-item" };
  const item = resolveProjections(
    st,
    `<${self} as @core::iter::traits::collect::IntoIterator>::Item`,
  );
  if (item.includes(" as ")) return { gap: "iterator-item" };
  return finishType(st, item, t, true);
}

/**
 * A closure parameter: the callee's parameter at the closure's position is
 * a type parameter (or `impl Trait`) bounded by `Fn`, `FnMut` or `FnOnce`;
 * the bound's argument at the parameter's position, in the receiver's
 * terms, is its type.
 */
export function closureParamType(
  st: RustResolver,
  t: Typed,
  name: string,
  count: number,
  minimum: number,
  argument: number,
  parameter: number,
  loc: Place,
  site: Site,
): Typing {
  if (count !== minimum || t.future) return { gap: "closure-parameter" };
  const receiver = coreReceiver(st, t);
  const selected = receiver
    ? stdMethodAt(st, receiver, name, count, loc, site)
    : checkoutTraitAt(st, t, name, count, loc, site);
  if (!selected?.available) return { gap: "closure-parameter" };
  const input = selected.inputs[argument];
  if (!input) return { gap: "closure-parameter" };
  const bound = closureBound(input, selected.generics);
  if (!bound) return { gap: "closure-parameter" };
  const args = splitArguments(st, `<${bound}>`);
  const arg = args?.[parameter];
  if (!args || arg === undefined) return { gap: "closure-parameter" };
  return finishType(
    st,
    instantiate(arg, selected.params, selected.self),
    t,
    true,
  );
}

/** The argument list of a parameter's `Fn`-family bound, if it has one. */
function closureBound(input: string, generics: string): string | undefined {
  const fn = /(?:^|[\s:+])(?:core::ops::function::)?Fn(?:Mut|Once)?\(/;
  const take = (text: string) => {
    const m = fn.exec(text);
    if (!m) return undefined;
    let depth = 0;
    const start = m.index + m[0].length;
    for (let i = start; i < text.length; i++) {
      if ("(<[".includes(text[i]!)) depth++;
      else if (")>]".includes(text[i]!) && text[i - 1] !== "-") {
        if (depth === 0) return text.slice(start, i);
        depth--;
      }
    }
  };
  if (input.startsWith("impl ")) return take(input);
  if (!/^[A-Z]\w*$/.test(input)) return undefined;
  const entries = generics
    .split("; ")
    .map((g) => g.replace(/^where /, ""))
    .filter((g) => g.startsWith(`${input}: `));
  const bounds = entries.map(take).filter((b) => b !== undefined);
  return bounds.length === 1 ? bounds[0] : undefined;
}
