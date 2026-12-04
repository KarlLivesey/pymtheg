// SPDX-License-Identifier: MIT
// Go type declarations as symbols: named and local types, struct fields,
// interface elements, and anonymous structs with their file-unique identities.
import { basename } from "node:path";
import type { Node } from "web-tree-sitter";
import type { Json } from "../../types.js";
import { UNKNOWN_TERM } from "./model.js";
import { GoExtractorBase } from "./extract-base.js";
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

export abstract class GoTypeDeclarations extends GoExtractorBase {
  private localIdentities = new Set<string>();
  /** A file-unique identity that already carries the file name. */
  private uniqueIdentity(scoped: string): string {
    let identity = scoped;
    for (let index = 2; this.localIdentities.has(identity); index++)
      identity = `${scoped}#${index}`;
    this.localIdentities.add(identity);
    return identity;
  }
  /** A file-unique identity for a function-local or anonymous type. */
  protected localIdentity(base: string): string {
    // Unique per package: the file name, then the enclosing declaration, the local
    // name (or struct#n), and #2, #3, … for a repeated name in the same file.
    const scoped = `${basename(this.path)}:${base}`;
    let identity = scoped;
    for (let index = 2; this.localIdentities.has(identity); index++)
      identity = `${scoped}#${index}`;
    this.localIdentities.add(identity);
    return identity;
  }

  /**
   * A type declaration. `local` is the identity of a function-local type (its
   * symbol's name and identity, `data.local`); package-level types use their name.
   * An alias of a struct or interface literal records the literal's fields or
   * elements on the alias itself (`data.shape`), so its structure is known.
   */
  protected typeSpec(spec: Node, local?: string): void {
    const name = fieldOf(spec, "name");
    const type = fieldOf(spec, "type");
    if (!name || !type) return this.within("file", () => this.walk(spec));
    const symbolName = local ?? name.text;
    const typeParameters = fieldOf(spec, "type_parameters");
    const scope = this.typeParams(typeParameters);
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
    const key = this.symbol(kind, symbolName, symbolName, range(spec), data);
    this.contains(local !== undefined ? this.owner : "file", key, range(spec));
    this.within(key, () =>
      this.scoped(() => {
        this.walkTypeParams(typeParameters);
        const literal = unparen(type);
        // An alias is its target: kept as the full type term that identity
        // compares (never a reduced base name). A generic alias is unknown.
        if (kind === "alias")
          data.target = (typeParameters
            ? UNKNOWN_TERM
            : typeTerm(this.local, type)) as unknown as Json;
        if (kind === "alias" || kind === "type") {
          const underlying = typeRef(this.local, type);
          if (underlying) data.underlying = { ...underlying };
          // A type literal (container, func, struct, interface): a value of
          // this type, described as the literal's values are (the failed-file
          // backstop follows it to a selected field's own type).
          else if (!typeParameters)
            data.v = typedValue(this.local, type) as unknown as Json;
          // `type P *T`: a defined pointer type has no methods of its own.
          if (underlying && literal.type === "pointer_type")
            data.underlyingPointer = true;
          // A named func type: its result types are written in its declaration.
          if (literal.type === "function_type")
            data.fn = resultDescs(
              this.local,
              fieldOf(literal, "result"),
            ) as unknown as Json[];
        }
        if (kind === "struct") this.structFields(symbolName, key, type);
        else if (kind === "interface")
          this.interfaceElements(symbolName, key, type, data);
        else if (kind === "alias" && literal.type === "struct_type") {
          data.shape = "struct";
          this.structFields(symbolName, key, literal);
        } else if (kind === "alias" && literal.type === "interface_type") {
          data.shape = "interface";
          this.interfaceElements(symbolName, key, literal, data);
        } else this.walk(type);
      }, scope),
    );
  }

  private structFields(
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
        const ref = typeRef(this.local, type);
        if (names.length) {
          let first: string | undefined;
          for (const name of names) {
            const key = this.symbol(
              "field",
              name.text,
              `${owner}.${name.text}`,
              { start: name.startIndex, end: field.endIndex },
              {
                owner,
                ...(ref ? { t: { ...ref } } : {}),
                v: typedValue(this.local, type) as unknown as Json,
                ...(anonymous ? { anonymous: true } : {}),
              },
            );
            this.contains(ownerKey, key, {
              start: name.startIndex,
              end: field.endIndex,
            });
            first ??= key;
          }
          this.within(first!, () => this.walk(type));
        } else {
          // Embedded field: its name is the type's name; an `embeds` link replaces the type reference.
          let inner = unparen(type);
          if (inner.type === "pointer_type") inner = named(inner)[0] ?? inner;
          const base =
            inner.type === "generic_type"
              ? (fieldOf(inner, "type") ?? inner)
              : inner;
          if (!ref) {
            this.within(ownerKey, () => this.walk(type));
            continue;
          }
          // The grammar puts the `*` of an embedded `*T` beside the type, not in a pointer_type.
          const embeddedPointer =
            unparen(type).type === "pointer_type" ||
            field.children.some(
              (child) => !!child && !child.isNamed && child.type === "*",
            );
          const key = this.symbol(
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
          this.contains(ownerKey, key, range(field));
          this.link(
            "embeds",
            compact(base),
            range(base),
            { t: { ...ref }, pointer: embeddedPointer },
            ownerKey,
          );
          if (inner.type === "generic_type") {
            const args = fieldOf(inner, "type_arguments");
            if (args) this.within(key, () => this.walk(args));
          }
        }
      }
  }

  private interfaceElements(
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
        const key = this.symbol(
          "method",
          name.text,
          `${owner}.${name.text}`,
          range(element),
          {
            owner,
            interface: true,
            ...this.signatureData(parameters, result, new Map()),
          },
        );
        this.contains(ownerKey, key, range(element));
        this.within(key, () => {
          this.parameters(parameters, false);
          this.parameters(result, false);
        });
      } else if (
        element.type === "type_elem" &&
        named(element).length === 1 &&
        unparen(named(element)[0]!).type === "interface_type"
      ) {
        // An embedded interface literal contributes its elements directly.
        this.interfaceElements(
          owner,
          ownerKey,
          unparen(named(element)[0]!),
          data,
        );
      } else if (element.type === "type_elem") {
        const parts = named(element);
        const only = parts.length === 1 ? parts[0]! : undefined;
        const ref = only ? typeRef(this.local, only) : null;
        if (only && ref && ref.q !== "" && only.type !== "pointer_type") {
          const base =
            only.type === "generic_type"
              ? (fieldOf(only, "type") ?? only)
              : only;
          this.link("embeds", compact(base), range(base), { t: { ...ref } });
          if (only.type === "generic_type") {
            const args = fieldOf(only, "type_arguments");
            if (args) this.walk(args);
          }
        } else {
          // Union or approximation element: a type-set constraint, not a method set.
          data.constraint = true;
          this.walk(element);
        }
      } else this.walk(element);
    }
  }

  private localStructs = new Map<string, number>();
  private fieldStructs = new Map<string, number>();
  /** Identity of each anonymous struct symbol, by the start offset of its type. */
  private anonymousStructs = new Map<number, string>();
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
  protected localStruct(node: Node): void {
    const fields = named(named(node)[0]).filter(
      (field) => field.type === "field_declaration",
    );
    if (!fields.length) return this.walkChildren(node);
    const embeds = fields.some((field) => !fieldsOf(field, "name").length);
    const enclosing = this.byKey.get(this.owner)?.identity ?? "file";
    let name: string;
    const outer = this.legacyOwner;
    if (embeds) {
      // The 0.1.0 identity: owned by the nearest declaration that is not
      // inside a field-only anonymous struct (those were not symbols then).
      const owner = outer ?? enclosing;
      const count = (this.localStructs.get(owner) ?? 0) + 1;
      this.localStructs.set(owner, count);
      name = this.localIdentity(`${owner}.struct#${count}`);
      // Its own fields own what is inside it, as in 0.1.0.
      this.legacyOwner = undefined;
    } else {
      const count = (this.fieldStructs.get(enclosing) ?? 0) + 1;
      this.fieldStructs.set(enclosing, count);
      // An owner inside this file already carries the file name.
      const prefix = `${basename(this.path)}:`;
      name = enclosing.startsWith(prefix)
        ? this.uniqueIdentity(`${enclosing}.anon#${count}`)
        : this.localIdentity(`${enclosing}.anon#${count}`);
      this.legacyOwner = outer ?? enclosing;
    }
    this.anonymousStructs.set(node.startIndex, name);
    // `anonymous`: generated, not a name in the source; listed after named
    // declarations by search and file listings.
    const key = this.symbol("struct", name, name, range(node), {
      local: true,
      anonymous: true,
    });
    this.contains(this.owner, key, range(node));
    try {
      this.within(key, () => this.structFields(name, key, node, true));
    } finally {
      this.legacyOwner = outer;
    }
  }
  /**
   * While inside a field-only anonymous struct: the owner an embedding
   * anonymous struct had in 0.1.0, when such structs were not symbols.
   */
  private legacyOwner: string | undefined;
  /**
   * Replaces each anonymous struct's pending reference (`local.sym`) in the
   * file's facts by its identity; one the walk never reached loses it.
   */
  protected anonymous(value: Json): Json {
    if (Array.isArray(value)) return value.map((item) => this.anonymous(item));
    if (!value || typeof value !== "object") return value;
    const out: { [key: string]: Json } = {};
    for (const [key, item] of Object.entries(value)) {
      if (
        key === "sym" &&
        typeof item === "string" &&
        item.startsWith(PENDING)
      ) {
        const identity = this.anonymousStructs.get(
          Number(item.slice(PENDING.length)),
        );
        if (identity !== undefined) out[key] = identity;
      } else out[key] = this.anonymous(item);
    }
    return out;
  }
}
