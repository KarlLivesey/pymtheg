// SPDX-License-Identifier: MIT
import type { ArchitectureEntity } from "./schema.js";
import { builtinTypeNames } from "../semantic/core.js";
import {
  chooseDefinition,
  record,
  type ArchitectureBuild,
} from "./model-build.js";

// Foreign type syntax is indexed conservatively, not interpreted as Pymtheg types.
const primitiveNames = new Set([
  "Bool",
  "Int",
  "Nat",
  "Unit",
  "bool",
  "boolean",
  "string",
  "str",
  "String",
  "number",
  "int",
  "void",
  "unit",
  "usize",
  "isize",
  "u8",
  "u16",
  "u32",
  "u64",
  "u128",
  "i8",
  "i16",
  "i32",
  "i64",
  "i128",
  "f32",
  "f64",
  "Option",
  "Result",
  "Vec",
  "List",
  "Map",
  "Set",
  "HashMap",
  "BTreeMap",
  "HashSet",
  "Box",
  "Arc",
  "Rc",
  "Self",
  "None",
  "Some",
  "Ok",
  "Err",
]);

/** The fields of a type descriptor that hold types; any other field
 * (`description`, `example`, `default`, …) is prose or data, never read. */
const typeFields = [
  "fields",
  "variants",
  "type",
  "items",
  "element",
  "key",
  "value",
  "target",
] as const;
/** Of those, the ones that name their members: the names are not types. */
const memberFields = new Set<string>(["fields", "variants"]);

/** How a type-bearing field of `holder` is read: an enum's cases (any
 * `variants`, and an enum's `fields`), named members, or a descriptor. */
const fieldMode = (
  holder: Record<string, unknown>,
  field: string,
): "cases" | "members" | "descriptor" =>
  field === "variants" || (field === "fields" && holder.kind === "enum")
    ? "cases"
    : memberFields.has(field)
      ? "members"
      : "descriptor";

/**
 * The payload types of enum cases written `A | B(Payload) | C`: the case
 * names are not types, only a parenthesised payload is. `unsupported` when a
 * case or a payload is in a syntax this does not read.
 */
export function enumPayloads(text: string): {
  payloads: string[];
  unsupported: boolean;
} {
  const payloads: string[] = [];
  let unsupported = false;
  if (!text.trim()) return { payloads, unsupported };
  for (const alternative of text.split("|")) {
    const variant = /^\s*[A-Za-z_][A-Za-z_0-9]*(?:\(([^()]*)\))?\s*$/.exec(
      alternative,
    );
    if (!variant) unsupported = true;
    else if (variant[1]?.trim()) {
      if (/^[A-Za-z_0-9\s:.<>,[\]&?*]+$/.test(variant[1]))
        payloads.push(variant[1]);
      else unsupported = true;
    }
  }
  return { payloads, unsupported };
}
/**
 * Type text with the contents of its quoted literals removed: `"…"`, `` `…` ``
 * and `'…'`, escapes included, so a string-literal type (`"Ready" | "Failed"`)
 * names no type. A quote followed by a name and no closing quote is a
 * lifetime (`'a`, `'static`), also no type. Undefined when another quote is
 * not closed: syntax this does not read.
 */
export function withoutLiterals(text: string): string | undefined {
  let out = "";
  for (let i = 0; i < text.length; ) {
    const quote = text[i]!;
    if (quote !== '"' && quote !== "'" && quote !== "`") {
      out += quote;
      i++;
      continue;
    }
    if (quote === "'") {
      const lifetime = /^'[A-Za-z_][A-Za-z_0-9]*/.exec(text.slice(i));
      if (lifetime && text[i + lifetime[0].length] !== "'") {
        out += " ";
        i += lifetime[0].length;
        continue;
      }
    }
    let end = i + 1;
    while (end < text.length && text[end] !== quote)
      end += text[end] === "\\" ? 2 : 1;
    if (end >= text.length) return undefined;
    out += " ";
    i = end + 1;
  }
  return out;
}
/** Design built-in type names (`Nat`, `Duration`, …): a catalogue type of
 * one of these names is that catalogue's own; elsewhere the name stays the
 * built-in, never another catalogue's type. */
const designBuiltins = new Set(builtinTypeNames);

/** `uses-type` edges from catalogue function signatures and type shapes. */
export function indexTypeReferences(build: ArchitectureBuild): void {
  const { edges, typeNames, visit } = build;
  for (const catalogue of build.catalogues) {
    const unknown = new Set<string>();
    const references = (
      owner: ArchitectureEntity,
      value: unknown,
      pointer: (string | number)[],
      mode: "cases" | "members" | "descriptor" = "descriptor",
    ) => {
      const targets = new Map<
        string,
        { entity: ArchitectureEntity | undefined; name: string }
      >();
      const scan = (written: string) => {
        visit();
        const text = withoutLiterals(written);
        if (text === undefined) {
          unknown.add("<unterminated quote>");
          return;
        }
        // A qualified name (`a::b::C` or `a.b.C`) is one name, looked up
        // whole: never by its last segment.
        for (const token of text.match(
          /[A-Za-z_][A-Za-z_0-9]*(?:(?:::|\.)[A-Za-z_][A-Za-z_0-9]*)*/g,
        ) ?? []) {
          const named = typeNames.get(token),
            names = designBuiltins.has(token)
              ? named?.filter((d) => d.document === catalogue.path)
              : named;
          // A built-in's name its own document does not define is the
          // built-in: no reference.
          if (designBuiltins.has(token) && !names?.length) continue;
          const target = chooseDefinition(build, names, catalogue.path, token);
          if (target) targets.set(target.id, { entity: target, name: token });
          else if (
            names ||
            (!primitiveNames.has(token) &&
              /^[A-Z]/.test(token.split(/::|\./).at(-1)!))
          ) {
            unknown.add(token);
            targets.set("unresolved:type:" + token, {
              entity: undefined,
              name: token,
            });
          }
        }
      };
      // A type descriptor: a type expression, a list of them, or an object
      // read only through its type-bearing fields. Every other field
      // (a description, an example, a default) is never read as a type.
      const descriptor = (v: unknown): void => {
        visit();
        if (typeof v === "string") scan(v);
        else if (Array.isArray(v)) v.forEach(descriptor);
        else if (record(v)) {
          const found = typeFields.filter((field) => v[field] !== undefined);
          if (!found.length) unknown.add("<descriptor without a type field>");
          for (const field of found) {
            const read = fieldMode(v, field);
            if (read === "cases") cases(v[field]);
            else if (read === "members") members(v[field]);
            else descriptor(v[field]);
          }
        } else if (v !== undefined && v !== null)
          unknown.add("<non-text type shape>");
      };
      // Named members (fields, variants, arguments): each value a descriptor;
      // the names themselves are not types.
      const members = (v: unknown): void => {
        visit();
        if (record(v)) Object.values(v).forEach(descriptor);
        else descriptor(v);
      };
      // Enum cases: `A | B(Payload)` text (or a list of it), or an object of
      // case names to payloads. Only the payloads are read as types.
      const cases = (v: unknown): void => {
        visit();
        if (typeof v === "string") {
          const { payloads, unsupported } = enumPayloads(v);
          if (unsupported) unknown.add("<unsupported enum payload syntax>");
          payloads.forEach(scan);
        } else if (Array.isArray(v)) v.forEach(cases);
        else if (record(v)) members(v);
        else if (v !== undefined && v !== null)
          unknown.add("<unsupported enum shape>");
      };
      if (mode === "cases") cases(value);
      else if (mode === "members") members(value);
      else descriptor(value);
      for (const [id, target] of targets)
        edges.push({
          from: owner.id,
          to: id,
          targetName: target.name,
          kind: "uses-type",
          order: 0,
          document: catalogue.path,
          pointer,
          binding: "not-applicable",
          unresolved: !target.entity,
        });
    };
    catalogue.value.functions.forEach((f, i) => {
      const owner = build.functionSources.get(
        JSON.stringify([catalogue.path, i]),
      )!;
      if (f.args !== undefined)
        references(owner, f.args, ["functions", i, "args"], "members");
      if (f.returns !== undefined)
        references(owner, f.returns, ["functions", i, "returns"]);
    });
    for (const [name, t] of Object.entries(catalogue.value.types)) {
      const owner = build.typeSources.get(
        JSON.stringify([catalogue.path, name]),
      )!;
      if (typeof t === "string") references(owner, t, ["types", name]);
      else if (record(t))
        for (const field of typeFields)
          if (t[field] !== undefined)
            references(
              owner,
              t[field],
              ["types", name, field],
              fieldMode(t, field),
            );
    }
    if (unknown.size)
      build.warnings.push(
        `${catalogue.path}: type-reference coverage is incomplete: ${unknown.size} unresolved names or unsupported shapes (examples: ${[...unknown].slice(0, 10).join(", ")}). Impact is a conservative navigation aid, not complete type analysis.`,
      );
  }
}
