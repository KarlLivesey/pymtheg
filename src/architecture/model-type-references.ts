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
      asMembers = false,
    ) => {
      const targets = new Map<
        string,
        { entity: ArchitectureEntity | undefined; name: string }
      >();
      const scan = (text: string) => {
        visit();
        for (const token of text.match(
          /[A-Za-z_][A-Za-z_0-9]*(?:::[A-Za-z_][A-Za-z_0-9]*)*/g,
        ) ?? []) {
          const named = typeNames.get(token),
            names = designBuiltins.has(token)
              ? named?.filter((d) => d.document === catalogue.path)
              : named;
          // A built-in's name its own document does not define is the
          // built-in: no reference.
          if (designBuiltins.has(token) && !names?.length) continue;
          const target = chooseDefinition(
            build,
            names,
            catalogue.path,
            token,
          );
          if (target) targets.set(target.id, { entity: target, name: token });
          else if (
            names ||
            (!primitiveNames.has(token) && /^[A-Z]/.test(token))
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
          for (const field of found)
            if (memberFields.has(field)) members(v[field]);
            else descriptor(v[field]);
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
      if (asMembers) members(value);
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
        references(owner, f.args, ["functions", i, "args"], true);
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
          if (t[field] !== undefined) {
            if (
              t.kind === "enum" &&
              (field === "fields" || field === "variants")
            ) {
              // In declared enum syntax the outer names are cases, not types.
              // Retain only explicitly parenthesized payload references.
              const values = Array.isArray(t[field]) ? t[field] : [t[field]];
              for (const value of values) {
                if (typeof value !== "string") {
                  unknown.add("<unsupported enum shape>");
                  continue;
                }
                if (!value.trim()) continue;
                for (const alternative of value.split("|")) {
                  const variant =
                    /^\s*[A-Za-z_][A-Za-z_0-9]*(?:\(([^()]*)\))?\s*$/.exec(
                      alternative,
                    );
                  if (!variant)
                    unknown.add("<unsupported enum payload syntax>");
                  else if (variant[1]?.trim()) {
                    if (/^[A-Za-z_0-9\s:<>,[\]&?*]+$/.test(variant[1]))
                      references(owner, variant[1], ["types", name, field]);
                    else unknown.add("<unsupported enum payload syntax>");
                  }
                }
              }
            } else
              references(
                owner,
                t[field],
                ["types", name, field],
                memberFields.has(field),
              );
          }
    }
    if (unknown.size)
      build.warnings.push(
        `${catalogue.path}: type-reference coverage is incomplete: ${unknown.size} unresolved names or unsupported shapes (examples: ${[...unknown].slice(0, 10).join(", ")}). Impact is a conservative navigation aid, not complete type analysis.`,
      );
  }
}
