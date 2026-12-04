// SPDX-License-Identifier: MIT
import type { GraphLink, GraphSymbol } from "../../types.js";
import { TYPE_KINDS, type Desc, type TypeRef, type TypeTerm } from "./model.js";
import { MAX_DEPTH, type Entity, type TypeValue } from "./resolver-types.js";

/**
 * What the failed-file backstop follows of a value's type: nothing but the
 * lookups (`none`), its member set (`embedded`: beyond depth 0; `n`: the member
 * sought), a container's element or key (`comp`), or a function's result.
 */
type Use =
  | { k: "none" }
  | { k: "members"; embedded: boolean; n?: string }
  | { k: "comp"; key: boolean; then: Use }
  | { k: "result"; i: number; then: Use };
/** The resolver lookups the failed-file backstop asks (see `GoResolver`). */
export interface CauseLookups {
  typeFromRef(ref: TypeRef, from: string, depth: number): TypeValue;
  declaredTypes(ref: TypeRef, from: string): GraphSymbol[];
  lookupName(name: string, from: string): Entity;
  denote(desc: Desc, from: string, depth: number): Entity;
  select(
    desc: Extract<Desc, { k: "sel" }>,
    from: string,
    depth: number,
    fields?: boolean,
  ): Entity;
  embedsBySource: ReadonlyMap<
    string,
    Pick<GraphLink, "file" | "range" | "data">[]
  >;
}

/**
 * The failed files a link certainly depends on, from what its source shows:
 * the lookups that name it, and, along its receiver chain, only the part of
 * each written type the next step uses (a member set beyond depth 0 only when
 * the member was not found there; a container's element or key; one result
 * of a call). A wrong cause is worse than a missing one: anything not
 * certain is left out, and the link stays plainly unresolved. Type
 * arguments are never followed (instantiation is not modelled).
 */
export function involvedCause(
  lookups: CauseLookups,
  link: GraphLink,
): string[] {
  const causes = new Set<string>();
  const seen = new Set<string>();
  const add = (cause: string[] | undefined) =>
    cause?.forEach((file) => causes.add(file));
  const members = (embedded: boolean, n?: string): Use =>
    n === undefined
      ? { k: "members", embedded }
      : { k: "members", embedded, n };
  // A written type: its own lookup always; what it contains only as `use`
  // needs. Type arguments are never followed (no instantiation modelling).
  const ref = (
    r: TypeRef | undefined,
    file: string,
    depth: number,
    use: Use,
  ): void => {
    if (!r || r.q === "" || r.l !== undefined || depth > MAX_DEPTH) return;
    const key = `ref\u0000${JSON.stringify(use)}\u0000${file}\u0000${r.q ?? ""}\u0000${r.n}`;
    if (seen.has(key)) return;
    seen.add(key);
    const type = lookups.typeFromRef(r, file, 1);
    if (type.kind === "failed") return add(type.cause);
    if (use.k === "none") return;
    for (const symbol of lookups.declaredTypes(r, file))
      typeSym(symbol, depth + 1, use);
    if (type.kind === "project")
      for (const symbol of type.syms) typeSym(symbol, depth + 1, use);
  };
  const term = (
    t: TypeTerm | undefined,
    file: string,
    depth: number,
    use: Use,
  ): void => {
    if (!t || depth > MAX_DEPTH || use.k === "none") return;
    switch (t.k) {
      case "n":
        if (!t.p)
          ref(
            t.q === undefined ? { n: t.n } : { q: t.q, n: t.n },
            file,
            depth,
            use,
          );
        return;
      case "ptr":
        return term(t.e, file, depth + 1, use);
      case "sl":
      case "ar":
        if (use.k === "comp" && !use.key) term(t.e, file, depth + 1, use.then);
        return;
      case "ch":
        if (use.k === "comp") term(t.e, file, depth + 1, use.then);
        return;
      case "map":
        if (use.k === "comp")
          term(use.key ? t.key : t.e, file, depth + 1, use.then);
        return;
      case "fn":
        if (use.k === "result") term(t.r[use.i], file, depth + 1, use.then);
        return;
      case "st":
        // A struct's own named field is found at depth 0: nothing it embeds
        // matters (the same guard as for an anonymous struct value).
        if (
          use.k === "members" &&
          use.n !== undefined &&
          t.f.some((field) => !field.x && field.n === use.n)
        )
          return;
        if (use.k === "members" && use.embedded)
          for (const field of t.f)
            if (field.x) term(field.t, file, depth + 1, use);
        return;
      case "if":
        if (
          use.k === "members" &&
          use.n !== undefined &&
          t.m.some((method) => method.n === use.n)
        )
          return;
        if (use.k === "members" && use.embedded)
          for (const item of t.e) term(item, file, depth + 1, use);
        return;
      default:
        return;
    }
  };
  const typeSym = (symbol: GraphSymbol, depth: number, use: Use): void => {
    const key = `type\u0000${JSON.stringify(use)}\u0000${symbol.id}`;
    if (seen.has(key) || depth > MAX_DEPTH || use.k === "none") return;
    seen.add(key);
    const data = (symbol.data ?? {}) as {
      underlying?: TypeRef;
      target?: TypeTerm;
      fn?: Desc[];
      v?: Desc;
    };
    // A member found on the type itself: nothing it contains matters.
    if (use.k === "members" && !use.embedded) return;
    ref(data.underlying, symbol.file, depth, use);
    term(data.target, symbol.file, depth, use);
    if (use.k === "result" && data.fn)
      desc(data.fn[use.i], symbol.file, depth + 1, use.then);
    // A defined type over a container literal (`type NS []struct{…}`) has
    // no target term: its element comes from the literal's description.
    if (use.k === "comp" && data.v) desc(data.v, symbol.file, depth + 1, use);
    if (use.k === "members")
      for (const embed of lookups.embedsBySource.get(symbol.id) ?? [])
        ref(
          (embed.data as { t?: TypeRef } | undefined)?.t,
          embed.file,
          depth,
          use,
        );
  };
  // A declaration used as a value: its declared type, as `use` needs.
  const symbolUse = (symbol: GraphSymbol, depth: number, use: Use): void => {
    if (use.k === "none") return;
    if (TYPE_KINDS.has(symbol.kind)) return typeSym(symbol, depth, use);
    const key = `sym\u0000${JSON.stringify(use)}\u0000${symbol.id}`;
    if (seen.has(key) || depth > MAX_DEPTH) return;
    seen.add(key);
    const data = (symbol.data ?? {}) as {
      d?: Desc;
      t?: TypeRef;
      v?: Desc;
      results?: Desc[];
    };
    if (symbol.kind === "function" || symbol.kind === "method") {
      if (use.k === "result" && data.results)
        desc(data.results[use.i], symbol.file, depth + 1, use.then);
      return;
    }
    if (data.d) desc(data.d, symbol.file, depth + 1, use);
    else if (data.v) desc(data.v, symbol.file, depth + 1, use);
    else ref(data.t, symbol.file, depth + 1, use);
  };
  const entity = (found: Entity, depth: number, use: Use): void => {
    if (found.e === "unknown") add(found.cause);
    if (found.e === "value" && found.type.kind === "failed")
      add(found.type.cause);
    if (found.e === "syms")
      for (const symbol of found.syms) symbolUse(symbol, depth + 1, use);
  };
  /**
   * The failed-file causes `d` certainly depends on when `use` is made of its
   * value: `none`, only the lookups that name it; `members`, its type's
   * method and field set (`embedded`: still open beyond depth 0); `comp`, a
   * container's element or key; `result`, a function's result.
   */
  const desc = (
    d: Desc | undefined,
    file: string,
    depth: number,
    use: Use,
  ): void => {
    if (!d || depth > MAX_DEPTH) return;
    switch (d.k) {
      case "val":
        return ref(d.t, file, depth, use);
      case "name":
        return entity(lookups.lookupName(d.n, file), depth, use);
      case "sel": {
        // A named field or method of an anonymous struct or interface: only
        // its own type matters.
        const base = anonymous(d.x, file, depth);
        const field = base?.d.f?.find((item) => item.n === d.n);
        if (field) return desc(field.d, base!.file, depth + 1, use);
        // A member found on the operand's type: the types embedded in that
        // type cannot change the answer.
        const found = lookups.select(d, file, 0, true);
        desc(
          d.x,
          file,
          depth + 1,
          members(!(found.e === "syms" || found.e === "value"), d.n),
        );
        return entity(found, depth, use);
      }
      case "call": {
        const callee = lookups.denote(d.f, file, 0);
        if (callee.e === "unknown") return add(callee.cause);
        if (callee.e === "none" && d.b) return desc(d.b, file, depth + 1, use);
        if (
          callee.e === "syms" &&
          callee.syms.every(
            (symbol) =>
              ((symbol.kind === "function" || symbol.kind === "method") &&
                (symbol.data as { results?: Desc[] } | undefined)?.results) ||
              TYPE_KINDS.has(symbol.kind),
          )
        ) {
          // Result i of a function; a conversion's value is of that type.
          for (const symbol of callee.syms)
            symbolUse(
              symbol,
              depth + 1,
              TYPE_KINDS.has(symbol.kind)
                ? use
                : { k: "result", i: d.i, then: use },
            );
          return;
        }
        // A func value: result i of its type.
        return desc(d.f, file, depth + 1, { k: "result", i: d.i, then: use });
      }
      case "inst":
        return desc(d.x, file, depth + 1, use);
      case "elem":
        return desc(d.x, file, depth + 1, {
          k: "comp",
          key: false,
          then: use,
        });
      case "key":
        return desc(d.x, file, depth + 1, {
          k: "comp",
          key: true,
          then: use,
        });
      case "cont":
        // A slice's key is an int; a channel's single range value is its
        // element. Called, a container was indexed (`h[0]()`).
        if (use.k === "comp") {
          const item = use.key && !d.ch ? d.key : d.e;
          if (item) desc(item, file, depth + 1, use.then);
        } else if (use.k === "result") desc(d.e, file, depth + 1, use);
        return;
      case "func":
        if (use.k === "result") desc(d.r[use.i], file, depth + 1, use.then);
        return;
      case "local":
        // An anonymous struct or interface: one of its own named fields or
        // methods is found at depth 0, whatever route reached it, so nothing
        // it embeds matters. Any other member is looked up in what it embeds.
        if (
          use.k === "members" &&
          use.n !== undefined &&
          d.f?.some((item) => item.n === use.n)
        )
          return;
        if (use.k === "members" && use.embedded)
          for (const item of d.m ?? []) {
            const found =
              use.n === undefined
                ? undefined
                : lookups.select(
                    { k: "sel", x: item, n: use.n },
                    file,
                    0,
                    true,
                  );
            desc(
              item,
              file,
              depth + 1,
              members(
                !(found && (found.e === "syms" || found.e === "value")),
                use.n,
              ),
            );
          }
        return;
      case "unknown":
        // `(*p.T)(x)`, `f()()`: the value of calling what is written.
        if (use.k !== "none")
          for (const item of d.m ?? [])
            desc({ k: "call", f: item, i: 0 }, file, depth + 1, use);
        return;
      case "tval":
        if (use.k === "members") ref(d.c, file, depth, use);
        return;
      case "var":
        return desc(d.d, file, depth + 1, use);
      default:
        return;
    }
  };
  /**
   * The written static type of a value, as a description and the file it is
   * written in, through every route a value is reached: variables, names
   * (package variables, parameters), selected fields, call results, func
   * values, container elements. Undefined when it is not one written type.
   */
  const written = (
    d: Desc,
    file: string,
    depth: number,
  ): { d: Desc; file: string } | undefined => {
    if (depth > MAX_DEPTH) return undefined;
    const one = (symbols: GraphSymbol[]) =>
      symbols.length === 1 ? symbols[0] : undefined;
    switch (d.k) {
      case "local":
      case "cont":
      case "func":
        return { d, file };
      case "val": {
        // A named type written as a literal (`type SA = []struct{…}`,
        // `type FT func() …`): the literal, from its declaration.
        const types = lookups.declaredTypes(d.t, file);
        const type = types.length === 1 ? types[0]! : undefined;
        const v = (type?.data as { v?: Desc } | undefined)?.v;
        return v && type ? written(v, type.file, depth + 1) : { d, file };
      }
      case "var":
        return written(d.d, file, depth + 1);
      case "name": {
        const found = lookups.lookupName(d.n, file);
        const symbol = found.e === "syms" ? one(found.syms) : undefined;
        return symbol ? declared(symbol, depth) : undefined;
      }
      case "sel": {
        const base = anonymous(d.x, file, depth + 1);
        const field = base?.d.f?.find((item) => item.n === d.n);
        if (field) return written(field.d, base!.file, depth + 1);
        const found = lookups.select(d, file, 0, true);
        const symbol = found.e === "syms" ? one(found.syms) : undefined;
        return symbol ? declared(symbol, depth) : undefined;
      }
      case "call": {
        const callee = lookups.denote(d.f, file, 0);
        // The builtin itself (`new`, `make`, `append`), as `desc` reads it.
        if (callee.e === "none" && d.b) return written(d.b, file, depth + 1);
        const symbol = callee.e === "syms" ? one(callee.syms) : undefined;
        // A declared function or method (also as a method value or method
        // expression): its written result.
        if (
          symbol &&
          (symbol.kind === "function" || symbol.kind === "method")
        ) {
          const results = (symbol.data as { results?: Desc[] } | undefined)
            ?.results;
          const result = results?.[d.i];
          return result ? written(result, symbol.file, depth + 1) : undefined;
        }
        // A conversion: not followed (undefined is the conservative answer).
        if (symbol && TYPE_KINDS.has(symbol.kind)) return undefined;
        // A function-typed variable, parameter or field, or any other func
        // value (a literal called in place, an element of a container of
        // functions, a result): the result of its written function type.
        const fn = symbol
          ? declared(symbol, depth)
          : written(d.f, file, depth + 1);
        return fn ? callResult(fn, d.i, depth + 1) : undefined;
      }
      case "elem":
      case "key": {
        const x = written(d.x, file, depth + 1);
        if (x?.d.k !== "cont") return undefined;
        const item = d.k === "key" && !x.d.ch ? x.d.key : x.d.e;
        return item ? written(item, x.file, depth + 1) : undefined;
      }
      case "unknown":
        // A call whose callee is not described (`(<-fc)()`, `(*p.T)(x)`):
        // the value of calling what is written, as `desc` reads it.
        return d.m?.length === 1
          ? written({ k: "call", f: d.m[0]!, i: 0 }, file, depth + 1)
          : undefined;
      default:
        return undefined;
    }
  };
  /**
   * Result i of calling a value of this written type: a func type; an indexed
   * container of functions (`fns[0]()` is described with the container as
   * the callee); a named or aliased function type (`type F func() …`,
   * `type F = func() …`), through its declaration.
   */
  const callResult = (
    fn: { d: Desc; file: string },
    i: number,
    depth: number,
  ): { d: Desc; file: string } | undefined => {
    if (depth > MAX_DEPTH) return undefined;
    if (fn.d.k === "func") {
      const result = fn.d.r[i];
      return result ? written(result, fn.file, depth + 1) : undefined;
    }
    if (fn.d.k === "cont") {
      const item = written(fn.d.e, fn.file, depth + 1);
      return item ? callResult(item, i, depth + 1) : undefined;
    }
    if (fn.d.k === "val") {
      const types = lookups.declaredTypes(fn.d.t, fn.file);
      const type = types.length === 1 ? types[0]! : undefined;
      const data = (type?.data ?? {}) as {
        fn?: Desc[];
        underlying?: TypeRef;
      };
      if (type && data.fn) {
        const result = data.fn[i];
        return result ? written(result, type.file, depth + 1) : undefined;
      }
      if (type && data.underlying)
        return callResult(
          { d: { k: "val", t: data.underlying }, file: type.file },
          i,
          depth + 1,
        );
    }
    return undefined;
  };
  /** A variable's, parameter's or field's declared type. */
  const declared = (symbol: GraphSymbol, depth: number) => {
    if (TYPE_KINDS.has(symbol.kind)) return undefined;
    if (symbol.kind === "function" || symbol.kind === "method")
      return undefined;
    const data = (symbol.data ?? {}) as { d?: Desc; v?: Desc };
    const d = data.d ?? data.v;
    return d ? written(d, symbol.file, depth + 1) : undefined;
  };
  /** The anonymous struct or interface a value has, wherever it was written. */
  const anonymous = (d: Desc, file: string, depth: number) => {
    const found = written(d, file, depth);
    return found?.d.k === "local"
      ? { d: found.d as Extract<Desc, { k: "local" }>, file: found.file }
      : undefined;
  };
  const data = (link.data ?? {}) as { expr?: Desc; t?: TypeRef };
  ref(data.t, link.file, 0, { k: "none" });
  desc(data.expr, link.file, 0, { k: "none" });
  return [...causes].sort();
}
