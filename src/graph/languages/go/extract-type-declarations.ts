// SPDX-License-Identifier: MIT
// Go type declarations as symbols: named and local types, struct fields,
// interface elements, and anonymous structs with their file-unique identities.
import { basename } from "node:path";
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import type { Json } from "../../types.js";
import { UNKNOWN_TERM } from "./model.js";
import {
  addLink,
  addSymbol,
  contains,
  declareParameters,
  type GoExtractor,
  signatureData,
  scoped,
  typeParams,
  walkChildren,
  walkTypeParams,
  within,
} from "./extract-base.js";
import { walk } from "./extract.js";
import {
  compact,
  fieldOf,
  fieldsOf,
  named,
  PENDING,
  range,
  unparen,
} from "./extract-syntax.js";
import { resultDescs, typedValue, typeRef, typeTerm } from "./extract-types.js";

/** A file-unique identity that already carries the file name. */
function uniqueIdentity(ex: GoExtractor, scoped: string): string {
  let identity = scoped;
  for (let index = 2; ex.localIdentities.has(identity); index++)
    identity = `${scoped}#${index}`;
  ex.localIdentities.add(identity);
  return identity;
}

/** A file-unique identity for a function-local or anonymous type. */
export function localIdentity(ex: GoExtractor, base: string): string {
  // Unique per package: the file name, then the enclosing declaration, the local
  // name (or struct#n), and #2, #3, … for a repeated name in the same file.
  const scoped = `${basename(ex.path)}:${base}`;
  let identity = scoped;
  for (let index = 2; ex.localIdentities.has(identity); index++)
    identity = `${scoped}#${index}`;
  ex.localIdentities.add(identity);
  return identity;
}

/**
 * A type declaration. `local` is the identity of a function-local type (its
 * symbol's name and identity, `data.local`); package-level types use their name.
 * An alias of a struct or interface literal records the literal's fields or
 * elements on the alias itself (`data.shape`), so its structure is known.
 */
export function typeSpec(ex: GoExtractor, spec: Node, local?: string): void {
  const name = fieldOf(spec, "name");
  const type = fieldOf(spec, "type");
  if (!name || !type) return within(ex, "file", () => walk(ex, spec));
  const symbolName = local ?? name.text;
  const typeParameters = fieldOf(spec, "type_parameters");
  const scope = typeParams(ex, typeParameters);
  const kind =
    spec.type === "type_alias"
      ? "alias"
      : type.type === "struct_type"
        ? "struct"
        : type.type === "interface_type"
          ? "interface"
          : "type";
  const data: { [key: string]: Json } = {};
  if (scope.size) data.generic = true;
  if (local !== undefined) data.local = true;
  const key = addSymbol(ex, kind, symbolName, symbolName, range(spec), data);
  contains(ex, local !== undefined ? ex.owner : "file", key, range(spec));
  within(ex, key, () =>
    scoped(
      ex,
      () => {
        walkTypeParams(ex, typeParameters);
        const literal = unparen(type);
        // An alias is its target: kept as the full type term that identity
        // compares (never a reduced base name). A generic alias is unknown.
        if (kind === "alias")
          data.target = (typeParameters
            ? UNKNOWN_TERM
            : typeTerm(ex.scopes, type)) as unknown as Json;
        if (kind === "alias" || kind === "type") {
          const underlying = typeRef(ex.scopes, type);
          if (underlying) data.underlying = { ...underlying };
          // A type literal (container, func, struct, interface): a value of
          // this type, described as the literal's values are (the failed-file
          // backstop follows it to a selected field's own type).
          else if (!typeParameters)
            data.v = typedValue(ex.scopes, type) as unknown as Json;
          // `type P *T`: a defined pointer type has no methods of its own.
          if (underlying && literal.type === "pointer_type")
            data.underlyingPointer = true;
          // A named func type: its result types are written in its declaration.
          if (literal.type === "function_type")
            data.fn = resultDescs(
              ex.scopes,
              fieldOf(literal, "result"),
            ) as unknown as Json[];
        }
        if (kind === "struct") structFields(ex, symbolName, key, type);
        else if (kind === "interface")
          interfaceElements(ex, symbolName, key, type, data);
        else if (kind === "alias" && literal.type === "struct_type") {
          data.shape = "struct";
          structFields(ex, symbolName, key, literal);
        } else if (kind === "alias" && literal.type === "interface_type") {
          data.shape = "interface";
          interfaceElements(ex, symbolName, key, literal, data);
        } else walk(ex, type);
      },
      scope,
    ),
  );
}

function structFields(
  ex: GoExtractor,
  owner: string,
  ownerKey: string,
  struct: Node,
  anonymous = false,
): void {
  for (const list of named(struct))
    for (const field of named(list)) {
      if (field.type !== "field_declaration") continue;
      const type = fieldOf(field, "type");
      if (!type) continue;
      const names = fieldsOf(field, "name").filter(
        (item): item is Node => !!item,
      );
      const ref = typeRef(ex.scopes, type);
      if (names.length) {
        let first: string | undefined;
        for (const name of names) {
          const key = addSymbol(
            ex,
            "field",
            name.text,
            `${owner}.${name.text}`,
            { start: name.startIndex, end: field.endIndex },
            {
              owner,
              ...(ref ? { t: { ...ref } } : {}),
              v: typedValue(ex.scopes, type) as unknown as Json,
              ...(anonymous ? { anonymous: true } : {}),
            },
          );
          contains(ex, ownerKey, key, {
            start: name.startIndex,
            end: field.endIndex,
          });
          first ??= key;
        }
        within(ex, first!, () => walk(ex, type));
      } else {
        // Embedded field: its name is the type's name; an `embeds` link replaces the type reference.
        let inner = unparen(type);
        if (inner.type === "pointer_type") inner = named(inner)[0] ?? inner;
        const base =
          inner.type === "generic_type"
            ? (fieldOf(inner, "type") ?? inner)
            : inner;
        if (!ref) {
          within(ex, ownerKey, () => walk(ex, type));
          continue;
        }
        // The grammar puts the `*` of an embedded `*T` beside the type, not in a pointer_type.
        const embeddedPointer =
          unparen(type).type === "pointer_type" ||
          field.children.some(
            (child) => !!child && !child.isNamed && child.type === "*",
          );
        const key = addSymbol(
          ex,
          "field",
          ref.n,
          `${owner}.${ref.n}`,
          range(field),
          {
            owner,
            t: { ...ref },
            embedded: true,
            pointer: embeddedPointer,
            ...(anonymous ? { anonymous: true } : {}),
          },
        );
        contains(ex, ownerKey, key, range(field));
        addLink(
          ex,
          "embeds",
          compact(base),
          range(base),
          { t: { ...ref }, pointer: embeddedPointer },
          ownerKey,
        );
        if (inner.type === "generic_type") {
          const args = fieldOf(inner, "type_arguments");
          if (args) within(ex, key, () => walk(ex, args));
        }
      }
    }
}

function interfaceElements(
  ex: GoExtractor,
  owner: string,
  ownerKey: string,
  iface: Node,
  data: { [key: string]: Json },
): void {
  for (const element of named(iface)) {
    if (element.type === "method_elem") {
      const name = fieldOf(element, "name");
      if (!name) continue;
      const parameters = fieldOf(element, "parameters");
      const result = fieldOf(element, "result");
      const key = addSymbol(
        ex,
        "method",
        name.text,
        `${owner}.${name.text}`,
        range(element),
        {
          owner,
          interface: true,
          ...signatureData(ex, parameters, result, new Map()),
        },
      );
      contains(ex, ownerKey, key, range(element));
      within(ex, key, () => {
        declareParameters(ex, parameters, false);
        declareParameters(ex, result, false);
      });
    } else if (
      element.type === "type_elem" &&
      named(element).length === 1 &&
      unparen(named(element)[0]!).type === "interface_type"
    ) {
      // An embedded interface literal contributes its elements directly.
      interfaceElements(ex, owner, ownerKey, unparen(named(element)[0]!), data);
    } else if (element.type === "type_elem") {
      const parts = named(element);
      const only = parts.length === 1 ? parts[0]! : undefined;
      const ref = only ? typeRef(ex.scopes, only) : null;
      if (only && ref && ref.q !== "" && only.type !== "pointer_type") {
        const base =
          only.type === "generic_type" ? (fieldOf(only, "type") ?? only) : only;
        addLink(ex, "embeds", compact(base), range(base), { t: { ...ref } });
        if (only.type === "generic_type") {
          const args = fieldOf(only, "type_arguments");
          if (args) walk(ex, args);
        }
      } else {
        // Union or approximation element: a type-set constraint, not a method set.
        data.constraint = true;
        walk(ex, element);
      }
    } else walk(ex, element);
  }
}

/**
 * A function-local or anonymous struct type with at least one field. It
 * becomes a struct symbol (`data.local`) with its fields and `embeds` links,
 * like a package-level struct, so selectors on its values resolve to its
 * fields and promoted members. Its identity is anchored to the declaration
 * that owns it when the walk reaches it (a variable, a field, a type, or the
 * enclosing function): `<owner>.struct#<n>` for one that embeds something
 * (the 0.1.0 identity, numbered among those), `<owner>.anon#<n>` for one with
 * named fields only (numbered among those). `struct{}` is not a symbol.
 */
export function localStruct(ex: GoExtractor, node: Node): void {
  const fields = named(named(node)[0]).filter(
    (field) => field.type === "field_declaration",
  );
  if (!fields.length) return walkChildren(ex, node);
  const embeds = fields.some((field) => !fieldsOf(field, "name").length);
  const enclosing = ex.byKey.get(ex.owner)?.identity ?? "file";
  let name: string;
  const outer = ex.legacyOwner;
  if (embeds) {
    // The 0.1.0 identity: owned by the nearest declaration that is not
    // inside a field-only anonymous struct (those were not symbols then).
    const owner = outer ?? enclosing;
    const count = (ex.localStructs.get(owner) ?? 0) + 1;
    ex.localStructs.set(owner, count);
    name = localIdentity(ex, `${owner}.struct#${count}`);
    // Its own fields own what is inside it, as in 0.1.0.
    ex.legacyOwner = undefined;
  } else {
    const count = (ex.fieldStructs.get(enclosing) ?? 0) + 1;
    ex.fieldStructs.set(enclosing, count);
    // An owner inside this file already carries the file name.
    const prefix = `${basename(ex.path)}:`;
    name = enclosing.startsWith(prefix)
      ? uniqueIdentity(ex, `${enclosing}.anon#${count}`)
      : localIdentity(ex, `${enclosing}.anon#${count}`);
    ex.legacyOwner = outer ?? enclosing;
  }
  ex.anonymousStructs.set(node.startIndex, name);
  // `anonymous`: generated, not a name in the source; listed after named
  // declarations by search and file listings.
  const key = addSymbol(ex, "struct", name, name, range(node), {
    local: true,
    anonymous: true,
  });
  contains(ex, ex.owner, key, range(node));
  try {
    within(ex, key, () => structFields(ex, name, key, node, true));
  } finally {
    ex.legacyOwner = outer;
  }
}

/**
 * Replaces each anonymous struct's pending reference (`local.sym`) in the
 * file's facts by its identity; one the walk never reached loses it.
 * Facts can share descriptions. Copy only the path to a changed reference.
 */
export function settleAnonymous(ex: GoExtractor, value: Json): Json {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    let out: Json[] | undefined;
    for (let i = 0; i < value.length; i++) {
      const next = settleAnonymous(ex, value[i]!);
      if (next !== value[i]) (out ??= value.slice())[i] = next;
    }
    return out ?? value;
  }
  let out: { [key: string]: Json } | undefined;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const item = value[key]!;
    const next =
      key === "sym" && typeof item === "string" && item.startsWith(PENDING)
        ? ex.anonymousStructs.get(Number(item.slice(PENDING.length)))
        : settleAnonymous(ex, item);
    if (next === item) continue;
    out ??= { ...value };
    if (next === undefined) delete out[key];
    else out[key] = next;
  }
  return out ?? value;
}
