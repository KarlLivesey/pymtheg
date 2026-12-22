// SPDX-License-Identifier: MIT
// Written types read as type terms (for identity at resolution) and as value
// descriptions, by the scope lookup of the extractor's current position.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import {
  type Desc,
  type InterfaceMethodTerm,
  PREDECLARED_TYPES,
  type StructFieldTerm,
  type TypeRef,
  type TypeTerm,
  UNKNOWN_TERM,
} from "./model.js";
import {
  arrayLength,
  channelTerm,
  fieldOf,
  fieldsOf,
  MAX_TERM_DEPTH,
  named,
  PENDING,
  tagValue,
  unparen,
} from "./extract-syntax.js";

/** The local scopes in force, innermost last. */
export type LocalScopes = readonly ReadonlyMap<string, Desc>[];

/** The description a name has in the enclosing scopes, if it is local. */
export function lookupLocal(
  scopes: LocalScopes,
  name: string,
): Desc | undefined {
  for (let index = scopes.length - 1; index >= 0; index--) {
    const found = scopes[index]!.get(name);
    if (found) return found;
  }
  return undefined;
}

/**
 * A function signature as a type term (see `TypeTerm`): parameter and result
 * types expanded to their arity (grouped names count one each), names
 * dropped, the final `...T` parameter marked variadic.
 */
export function functionTerm(
  local: LocalScopes,
  parameters: Node | null,
  result: Node | null,
  depth = 0,
): TypeTerm {
  const list = (node: Node | null): TypeTerm[] =>
    named(node).flatMap((parameter) => {
      const type = fieldOf(parameter, "type");
      const item = type ? typeTerm(local, type, depth + 1) : UNKNOWN_TERM;
      const term: TypeTerm =
        parameter.type === "variadic_parameter_declaration"
          ? { k: "sl", e: item }
          : item;
      return Array<TypeTerm>(
        Math.max(1, fieldsOf(parameter, "name").length),
      ).fill(term);
    });
  const variadic = named(parameters).some(
    (parameter) => parameter.type === "variadic_parameter_declaration",
  );
  return {
    k: "fn",
    p: list(parameters),
    r:
      result?.type === "parameter_list"
        ? list(result)
        : result
          ? [typeTerm(local, result, depth + 1)]
          : [],
    ...(variadic ? { v: true } : {}),
  };
}

/**
 * The written type as a structural term, for type identity at resolution
 * (`identical` in resolve.ts). Names are kept as written, with their
 * qualifier; the resolver binds them to declarations. Anything this cannot
 * represent exactly is `UNKNOWN_TERM`, never a guess.
 */
export function typeTerm(local: LocalScopes, node: Node, depth = 0): TypeTerm {
  // Very deep (finite) nesting: unknown rather than unbounded recursion.
  if (depth > MAX_TERM_DEPTH) return UNKNOWN_TERM;
  const current = unparen(node);
  const field = (name: string) => fieldOf(current, name);
  const of = (child: Node | null): TypeTerm =>
    child ? typeTerm(local, child, depth + 1) : UNKNOWN_TERM;
  switch (current.type) {
    case "type_identifier": {
      const bound = lookupLocal(local, current.text);
      // A function-local type: its package-unique identity.
      if (bound?.k === "localtype" && bound.sym && !bound.tp)
        return { k: "l", s: bound.sym };
      // A type parameter (or any other local binding): not compared.
      if (bound) return UNKNOWN_TERM;
      return PREDECLARED_TYPES.has(current.text)
        ? { k: "n", n: current.text, p: true }
        : { k: "n", n: current.text };
    }
    case "qualified_type":
      return {
        k: "n",
        q: field("package")?.text ?? "",
        n: field("name")?.text ?? "",
      };
    case "generic_type": {
      const base = of(field("type"));
      const args = named(field("type_arguments")).map((item) =>
        typeTerm(
          local,
          item.type === "type_elem" ? (named(item)[0] ?? item) : item,
          depth + 1,
        ),
      );
      return base.k === "n" ? { ...base, a: args } : UNKNOWN_TERM;
    }
    case "pointer_type":
      return { k: "ptr", e: of(named(current)[0] ?? null) };
    case "slice_type":
      return { k: "sl", e: of(field("element")) };
    case "array_type":
      return {
        k: "ar",
        len: arrayLength(field("length")),
        e: of(field("element")),
      };
    case "map_type":
      return { k: "map", key: of(field("key")), e: of(field("value")) };
    case "channel_type":
      return channelTerm(current, (element) =>
        typeTerm(local, element, depth + 1),
      );
    case "function_type":
      return functionTerm(
        local,
        field("parameters"),
        field("result"),
        depth + 1,
      );
    case "struct_type": {
      const fields: StructFieldTerm[] = [];
      const list = named(current).find(
        (child) => child.type === "field_declaration_list",
      );
      for (const declaration of named(list ?? null)) {
        if (declaration.type !== "field_declaration") return UNKNOWN_TERM;
        const type = fieldOf(declaration, "type");
        const tag = tagValue(fieldOf(declaration, "tag"));
        const names = fieldsOf(declaration, "name");
        const term = of(type);
        if (names.length)
          for (const name of names)
            fields.push({ n: name.text, t: term, g: tag });
        else {
          // Embedded: the field name is the type name (without qualifier).
          const pointer = declaration.children.some(
            (child) => child?.type === "*",
          );
          const base = type ? unparen(type) : null;
          const name =
            base?.type === "qualified_type"
              ? (fieldOf(base, "name")?.text ?? "")
              : base?.type === "generic_type"
                ? (fieldOf(base, "type")?.text ?? "")
                : (base?.text ?? "");
          fields.push({
            n: name.replace(/^.*\./, ""),
            x: true,
            t: pointer ? { k: "ptr", e: term } : term,
            g: tag,
          });
        }
      }
      return { k: "st", f: fields };
    }
    case "interface_type": {
      const methods: InterfaceMethodTerm[] = [];
      const embeds: TypeTerm[] = [];
      for (const element of named(current)) {
        if (element.type === "method_elem") {
          const name = fieldOf(element, "name");
          if (!name) return UNKNOWN_TERM;
          methods.push({
            n: name.text,
            s: functionTerm(
              local,
              fieldOf(element, "parameters"),
              fieldOf(element, "result"),
              depth + 1,
            ),
          });
        } else if (element.type === "type_elem") {
          const parts = named(element);
          // A union or `~T` makes a type set: not compared.
          if (parts.length !== 1 || parts[0]!.type === "negated_type")
            return UNKNOWN_TERM;
          embeds.push(typeTerm(local, parts[0]!, depth + 1));
        } else if (element.type !== "comment") return UNKNOWN_TERM;
      }
      return { k: "if", m: methods, e: embeds };
    }
    default:
      return UNKNOWN_TERM;
  }
}

/** One value description per declared result. */
export function resultDescs(
  local: LocalScopes,
  result: Node | null,
  depth = 0,
): Desc[] {
  if (!result) return [];
  if (result.type !== "parameter_list")
    return [typedValue(local, result, depth)];
  return named(result).flatMap((parameter) => {
    const type = fieldOf(parameter, "type");
    const value: Desc = type ? typedValue(local, type, depth) : { k: "local" };
    return Array<Desc>(Math.max(1, fieldsOf(parameter, "name").length)).fill(
      value,
    );
  });
}

/**
 * What is known about a value of the written type (depth-bounded: `depth`
 * counts the enclosing `typedValue` calls; deeper is `local`).
 */
export function typedValue(local: LocalScopes, node: Node, depth = 0): Desc {
  if (depth >= MAX_TERM_DEPTH) return { k: "local" };
  return typedValueOf(local, node, depth + 1);
}

function typedValueOf(local: LocalScopes, node: Node, depth: number): Desc {
  const current = unparen(node);
  const field = (name: string) => fieldOf(current, name);
  const of = (child: Node | null): Desc =>
    child ? typedValue(local, child, depth) : { k: "local" };
  switch (current.type) {
    case "pointer_type":
      return of(named(current)[0] ?? null);
    case "generic_type":
      // The base type; instantiation is not modelled.
      return of(field("type"));
    case "type_identifier": {
      const bound = lookupLocal(local, current.text);
      if (bound?.k === "localtype")
        return bound.tp
          ? bound.c
            ? { k: "tval", c: { ...bound.c } }
            : { k: "tval" }
          : bound.sym !== undefined
            ? // A function-local type: its symbol (members resolve on it).
              { k: "val", t: { n: current.text, l: bound.sym } }
            : { k: "opaque" };
      if (bound) return { k: "local" };
      return PREDECLARED_TYPES.has(current.text)
        ? { k: "val", t: { q: "", n: current.text } }
        : { k: "val", t: { n: current.text } };
    }
    case "qualified_type": {
      const ref = typeRef(local, current);
      return ref ? { k: "val", t: ref } : { k: "local" };
    }
    case "slice_type":
    case "array_type":
    case "implicit_length_array_type":
      return { k: "cont", e: of(field("element")) };
    case "map_type":
      return { k: "cont", e: of(field("value")), key: of(field("key")) };
    case "channel_type":
      return { k: "cont", e: of(field("value")), ch: true };
    case "function_type":
      return { k: "func", r: resultDescs(local, field("result"), depth) };
    case "struct_type": {
      // An anonymous struct: its named fields, and the types it embeds.
      const f: { n: string; d: Desc }[] = [];
      const m: Desc[] = [];
      const list = named(current).find(
        (child) => child.type === "field_declaration_list",
      );
      for (const declaration of named(list ?? null)) {
        if (declaration.type !== "field_declaration") continue;
        const type = fieldOf(declaration, "type");
        if (!type) continue;
        const names = fieldsOf(declaration, "name");
        if (names.length) {
          const d = typedValue(local, type, depth);
          for (const name of names) if (name) f.push({ n: name.text, d });
        } else m.push(...mentioned(local, type));
      }
      return {
        k: "local",
        ...(m.length ? { m } : {}),
        ...(f.length ? { f } : {}),
        // Its symbol, named when the walk reaches it (see `anonymous`).
        ...(f.length || m.length
          ? { sym: `${PENDING}${current.startIndex}` }
          : {}),
      };
    }
    case "interface_type": {
      // An anonymous interface: its methods (as func values), and the types
      // it embeds.
      const f: { n: string; d: Desc }[] = [];
      const m: Desc[] = [];
      for (const item of named(current)) {
        if (item.type === "method_elem") {
          const name = fieldOf(item, "name");
          if (name)
            f.push({
              n: name.text,
              d: {
                k: "func",
                r: resultDescs(local, fieldOf(item, "result"), depth),
              },
            });
        } else if (item.type !== "comment") m.push(...mentioned(local, item));
      }
      return {
        k: "local",
        ...(m.length ? { m } : {}),
        ...(f.length ? { f } : {}),
      };
    }
    default:
      return { k: "local" };
  }
}

/** Every named type written inside a type expression, as values of it. */
function mentioned(local: LocalScopes, node: Node): Desc[] {
  const found: Desc[] = [];
  const stack: Node[] = [node];
  while (stack.length && found.length < 64) {
    const current = stack.pop()!;
    if (
      current.type === "qualified_type" ||
      current.type === "type_identifier"
    ) {
      const ref = typeRef(local, current);
      if (ref && ref.q !== "") found.push({ k: "val", t: ref });
      continue;
    }
    for (const child of current.namedChildren) if (child) stack.push(child);
  }
  return found;
}

/** The named type of a type expression, or null for composite/unnamed types. Universe types use q "". */
export function typeRef(local: LocalScopes, node: Node): TypeRef | null {
  let current = unparen(node);
  if (current.type === "pointer_type")
    current = unparen(named(current)[0] ?? current);
  if (current.type === "generic_type")
    current = fieldOf(current, "type") ?? current;
  if (current.type === "type_identifier") {
    const bound = lookupLocal(local, current.text);
    // A function-local type: refer to its symbol (scope-aware).
    if (bound?.k === "localtype" && bound.sym)
      return { n: current.text, l: bound.sym };
    if (bound) return null;
    return PREDECLARED_TYPES.has(current.text)
      ? { q: "", n: current.text }
      : { n: current.text };
  }
  if (current.type === "qualified_type") {
    const pkg = fieldOf(current, "package");
    const name = fieldOf(current, "name");
    return pkg && name ? { q: pkg.text, n: name.text } : null;
  }
  return null;
}
