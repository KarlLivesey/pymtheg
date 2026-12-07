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
/** The names a piece of type text refers to (`typeTextNames`). */
export interface TypeTextNames {
  /** Name paths, each whole: `a::b::C` and `a.b.C` are one name. */
  names: string[];
  /** Names qualified by an expression rather than a name path
   * (`import("x").T`, `f().T`, `<T as U>::A`): never looked up. */
  qualifiedByExpression: string[];
}
const nameStart = /[A-Za-z_]/;
const namePart = /[A-Za-z_0-9]/;
const closerOf: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "<": ">",
};

/**
 * Reads type text into the names it refers to, by generic rules:
 * - a quoted literal (`"…"`, `'…'`) is a value, never a name; a quote
 *   followed by a name and no closing quote is a lifetime (`'a`);
 * - in a template literal (`` `…` ``) only the `${…}` placeholders are type
 *   text, read by these same rules;
 * - `a::b::C` and `a.b.C` are one qualified name;
 * - a name after `.` or `::` that follows a closing bracket is qualified by
 *   an expression, not a name path: it is listed apart, never a name;
 * - directly inside `(…)` or `{…}`, a name followed by `:` or `?:` is a
 *   parameter or property label, not a type; `...` marks a rest part;
 * - in a Go `struct{…}`, the names a field starts with are labels (`A, B T`);
 *   a field of one name path (`io.Reader`, `List[T]`) embeds that type;
 * - brackets (`(`, `[`, `{`, `<`; `=>` and `->` are arrows) must balance.
 * An unbalanced bracket or quote makes the text `unsupported`: it names
 * nothing.
 */
export function typeTextNames(
  text: string,
): TypeTextNames | { unsupported: string } {
  const read = readTypeText(text, 0, false);
  return "unsupported" in read
    ? read
    : { names: read.names, qualifiedByExpression: read.qualifiedByExpression };
}
/** The end of the name path starting at `start` (a name, then `::name` or `.name`). */
function namePathEnd(text: string, start: number): number {
  let end = start;
  for (;;) {
    while (end < text.length && namePart.test(text[end]!)) end++;
    const separator = text.startsWith("::", end)
      ? 2
      : text[end] === "."
        ? 1
        : 0;
    if (!separator || !nameStart.test(text[end + separator] ?? "")) return end;
    end += separator;
  }
}
/** `:` or `?:` (not `::`), after optional spaces. */
const labelColon = /\s*\??\s*:(?!:)/y;
/**
 * Whether the plain name at `start`..`end` labels a parameter or property
 * (`(user: T)`, `{ name?: T }`) rather than naming a type: directly inside
 * `(…)` or `{…}`, followed by `:` or `?:` but not `::`, and not a
 * conditional's branch (`? A : B`). The type after the colon is read as
 * usual.
 */
function isLabel(
  text: string,
  start: number,
  end: number,
  open: readonly string[],
): boolean {
  const inside = open.at(-1);
  if (inside !== ")" && inside !== "}") return false;
  if (/[.:]/.test(text.slice(start, end))) return false;
  labelColon.lastIndex = end;
  if (!labelColon.test(text)) return false;
  let before = start - 1;
  while (before >= 0 && /\s/.test(text[before]!)) before--;
  return text[before] !== "?";
}
/**
 * Whether the name at `start`..`end`, first in a Go struct field, is one of
 * the field's names rather than an embedded type: a plain name with more of
 * the field after it than a type argument list (`List[T]`) and a tag.
 */
function goFieldName(text: string, start: number, end: number): boolean {
  if (/[.:]/.test(text.slice(start, end))) return false;
  let rest = end;
  // `List[T]`: an embedded generic type.
  if (text[rest] === "[") {
    const close = closingBracket(text, rest);
    if (close < 0) return true;
    rest = close + 1;
  }
  const after = /^[ \t]*(?:`[^`]*`|"(?:[^"\\]|\\.)*")?[ \t]*(?:[;\n}]|$)/;
  return !after.test(text.slice(rest));
}
/** Where the `[` at `start` closes, counting nested brackets, or -1. */
function closingBracket(text: string, start: number): number {
  let depth = 0;
  for (let at = start; at < text.length; at++) {
    if (text[at] === "[") depth++;
    else if (text[at] === "]" && --depth === 0) return at;
  }
  return -1;
}
/** Where the `'…'` or `"…"` literal opened at `start` closes, or -1. */
function closingQuote(text: string, start: number): number {
  let end = start + 1;
  while (end < text.length && text[end] !== text[start])
    end += text[end] === "\\" ? 2 : 1;
  return end < text.length ? end : -1;
}
/**
 * Type text from `start` to the end, or (`placeholder`) to the `}` closing a
 * template placeholder, with where it stopped.
 */
function readTypeText(
  text: string,
  start: number,
  placeholder: boolean,
): (TypeTextNames & { end: number }) | { unsupported: string } {
  const names: string[] = [];
  const qualifiedByExpression: string[] = [];
  const open: string[] = [];
  // For each open bracket: whether it is a Go `struct{…}` body, and whether
  // the next token starts one of its fields.
  const structs: boolean[] = [];
  let fieldStart = false;
  let afterClosing = false;
  let i = start;
  while (i < text.length) {
    const c = text[i]!;
    if (placeholder && c === "}" && !open.length)
      return { names, qualifiedByExpression, end: i };
    if (/\s/.test(c)) {
      if (c === "\n" && structs.at(-1)) fieldStart = true;
      i++;
      continue;
    }
    const atField = fieldStart;
    fieldStart = false;
    // `...` marks a rest or variadic part (`...args: T[]`, `...T`), never
    // a qualifier.
    if (text.startsWith("...", i)) {
      i += 3;
      afterClosing = false;
      continue;
    }
    const separator = c === "." ? 1 : c === ":" && text[i + 1] === ":" ? 2 : 0;
    if (nameStart.test(c) || separator) {
      const at = i + separator;
      if (!nameStart.test(text[at] ?? "")) {
        i = separator ? at : i + 1;
        afterClosing = false;
        continue;
      }
      const end = namePathEnd(text, at);
      // A Go struct field's names (`A, B T`) are labels; an embedded
      // field (`io.Reader`) is a type.
      if (atField && !separator && goFieldName(text, at, end)) {
        i = end;
        while (/[ \t]/.test(text[i] ?? "")) i++;
        // `A, B T`: the name after the comma is the field's too.
        if (text[i] === ",") {
          fieldStart = true;
          i++;
        }
        afterClosing = false;
        continue;
      }
      // `import("x").T`: the qualifier is an expression, not a name path.
      if (separator && afterClosing)
        qualifiedByExpression.push(text.slice(at, end));
      else if (separator || !isLabel(text, at, end, open))
        names.push(text.slice(at, end));
      i = end;
      afterClosing = false;
      continue;
    }
    if (c === "'" || c === '"') {
      if (c === "'") {
        const lifetime = /^'[A-Za-z_][A-Za-z_0-9]*/.exec(text.slice(i));
        if (lifetime && text[i + lifetime[0].length] !== "'") {
          i += lifetime[0].length;
          afterClosing = false;
          continue;
        }
      }
      const close = closingQuote(text, i);
      if (close < 0) return { unsupported: "<unterminated quote>" };
      i = close + 1;
      afterClosing = false;
      continue;
    }
    if (c === "`") {
      let j = i + 1;
      for (;;) {
        if (j >= text.length) return { unsupported: "<unterminated quote>" };
        if (text[j] === "\\") j += 2;
        else if (text[j] === "`") break;
        else if (text[j] === "$" && text[j + 1] === "{") {
          const inner = readTypeText(text, j + 2, true);
          if ("unsupported" in inner) return inner;
          names.push(...inner.names);
          qualifiedByExpression.push(...inner.qualifiedByExpression);
          j = inner.end + 1;
        } else j++;
      }
      i = j + 1;
      afterClosing = false;
      continue;
    }
    if ((c === "=" || c === "-") && text[i + 1] === ">") {
      i += 2;
      afterClosing = false;
      continue;
    }
    if (closerOf[c]) {
      open.push(closerOf[c]);
      const body = c === "{" && /(^|[^\w.])struct\s*$/.test(text.slice(0, i));
      structs.push(body);
      fieldStart = body;
      i++;
      afterClosing = false;
      continue;
    }
    if (c === ")" || c === "]" || c === "}" || c === ">") {
      if (open.pop() !== c) return { unsupported: "<unbalanced brackets>" };
      structs.pop();
      i++;
      afterClosing = true;
      continue;
    }
    if (c === ";" && structs.at(-1)) fieldStart = true;
    i++;
    afterClosing = false;
  }
  if (placeholder) return { unsupported: "<unsupported template literal>" };
  if (open.length) return { unsupported: "<unbalanced brackets>" };
  return { names, qualifiedByExpression, end: i };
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
        const read = typeTextNames(written);
        if ("unsupported" in read) {
          unknown.add(read.unsupported);
          return;
        }
        // `import("x").T`: never looked up, by its last segment or whole.
        for (const name of read.qualifiedByExpression)
          unknown.add(`<${name} qualified by an expression>`);
        for (const token of read.names) {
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
