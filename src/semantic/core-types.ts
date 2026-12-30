// SPDX-License-Identifier: MIT
// The typed project IR shared by every analysis: types, edges and the
// type-level helpers that read a typechecked project.
import type {
  Expr,
  Decl,
  Callable,
  Resource,
  Stmt,
  TypeRef,
} from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { Snapshot } from "../language/project.js";
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
export type Type =
  | {
      kind: "primitive";
      name: "Int" | "Nat" | "Bool" | "String" | "Unit" | "Duration";
      /** A ranged Int or Nat alias (`type U32 = Nat in 0..4294967295;`):
       * its values, and its name for messages. */
      range?: { min: bigint; max: bigint; name: string };
    }
  | { kind: "nominal"; id: string; args?: Type[] }
  // A type parameter of a generic declaration, seen inside that declaration.
  | { kind: "param"; name: string; owner: string }
  | { kind: "list"; element: Type }
  /** Built-in `Map<K, V>`: a finite key/value map with scalar keys. */
  | { kind: "map"; key: Type; value: Type }
  /** Built-in `Set<T>`: a finite set of scalar elements. */
  | { kind: "set"; element: Type }
  /** Built-in `Channel<T>`: a bounded queue shared by parallel branches. */
  | { kind: "channel"; element: Type }
  | { kind: "result"; ok: Type; error: Type }
  | { kind: "error" };
export const errorType: Type = { kind: "error" };
export function inIntegerRange(
  value: bigint,
  range: { min: bigint; max: bigint } | undefined,
): boolean {
  return !range || (value >= range.min && value <= range.max);
}
export const primitive = (
  name: Extract<Type, { kind: "primitive" }>["name"],
): Type => ({ kind: "primitive", name });
function typeText(t: Type, called: (id: string) => string): string {
  const text = (one: Type) => typeText(one, called);
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "nominal":
      return t.args?.length
        ? `${called(t.id)}<${t.args.map(text).join(",")}>`
        : called(t.id);
    case "param":
      return called(`${t.owner}::${t.name}`);
    case "list":
      return `List<${text(t.element)}>`;
    case "map":
      return `Map<${text(t.key)},${text(t.value)}>`;
    case "set":
      return `Set<${text(t.element)}>`;
    case "channel":
      return `Channel<${text(t.element)}>`;
    case "result":
      return `Result<${text(t.ok)},${text(t.error)}>`;
    case "error":
      return "?";
  }
}
export const typeKey = (t: Type): string => typeText(t, (id) => id);
/** As its text calls it: without the file it is declared in. */
export const typeName = (t: Type): string =>
  typeText(t, (id) => id.slice(id.search(/[^#:]*$/)));
export const compatible = (actual: Type, expected: Type): boolean =>
  actual.kind === "error" ||
  expected.kind === "error" ||
  typeKey(actual) === typeKey(expected) ||
  (actual.kind === "primitive" &&
    actual.name === "Nat" &&
    expected.kind === "primitive" &&
    expected.name === "Int");
/** Where a value got its name: an input, a local, what comes back of a call. */
export interface Place {
  name: string;
  span: Span;
}
export const samePlace = (a: Place, b: Place) =>
  a.name === b.name &&
  a.span.file === b.span.file &&
  a.span.start === b.span.start &&
  a.span.end === b.span.end;
/** A word that stands for a local, in its declaration or where it is used. */
export interface LocalWord {
  word: Span;
  of: Place;
  /** The word of the declaration itself. */
  own?: true;
}
export interface ExprInfo {
  type: Type;
  target: string | null;
  /** The local it is, or is called on: its name and where it was declared. */
  local: Place | null;
  suggestions?: string[];
  suggestionsComplete?: boolean;
}
export interface Edge {
  from: string;
  to: string;
  kind: "call" | "type" | "rule" | "import" | "assumption";
}
/** A resource that a block has at its end, and where it was declared. */
export interface ResourceInScope {
  name: string;
  resourceId: string;
  span: Span;
}
export interface ProjectIR {
  schemaVersion: "1";
  snapshot: Snapshot;
  declarations: Decl[];
  /** The machine with an explicit verification rule supplied by this run. */
  machineCheckEntry?: string;
  symbols: Map<string, Decl>;
  visibleSymbols: Map<string, Map<string, string[]>>;
  info: Map<string, ExprInfo>;
  /** By the place of the word, for one may be read twice. */
  localWords: Map<string, LocalWord>;
  blockResources: Map<string, { bindings: ResourceInScope[]; total: number }>;
  types: Map<string, Type>;
  edges: Edge[];
  diagnostics: Finding[];
  holes: Set<string>;
  effects: Map<string, Set<string>>;
  measurements: Record<string, number>;
  /** Interface id -> implementing type id -> impl id. */
  implementations?: Map<string, Map<string, string>>;
}
export const callable = (d: Decl): d is Callable =>
  ["rule", "op", "flow"].includes(d.kind);
/** The resource of an `own`, as the check of types has found it. Another file
 * may have one of the same name. */
export function ownedResource(
  ir: ProjectIR,
  own: Extract<Stmt, { kind: "own" }>,
): Resource | undefined {
  const target = ir.info.get(nodeKey(own.span))?.target,
    d = target ? ir.symbols.get(target) : undefined;
  return d?.kind === "resource" ? d : undefined;
}
export function resourceResult(
  ir: ProjectIR,
  t: Type | undefined,
): {
  resource: Resource;
  wrapped: boolean;
  /** An owned `List<R>`: each element is an R to settle. */
  collection: boolean;
  /** The owned value's type: R, or `List<R>`. */
  value: Type;
} | null {
  if (!t) return null;
  const wrapped = t.kind === "result",
    inner = wrapped ? t.ok : t;
  const element = resourceCollection(ir, inner);
  if (element)
    return { resource: element, wrapped, collection: true, value: inner };
  if (inner.kind !== "nominal") return null;
  const d = ir.symbols.get(inner.id);
  return d?.kind === "resource"
    ? { resource: d, wrapped, collection: false, value: inner }
    : null;
}
/** True when `actual` is a type with an `impl` of the interface `expected`. */
export function implementsInterface(
  ir: ProjectIR,
  actual: Type,
  expected: Type,
): boolean {
  return (
    actual.kind === "nominal" &&
    expected.kind === "nominal" &&
    ir.implementations?.get(expected.id)?.has(actual.id) === true
  );
}

/** Replaces the type parameters of `owner` by `args` (missing ones stay). */
export function substitute(
  t: Type,
  owner: string,
  params: readonly string[],
  args: readonly Type[],
): Type {
  switch (t.kind) {
    case "param": {
      const i = t.owner === owner ? params.indexOf(t.name) : -1;
      return i >= 0 && args[i] ? args[i] : t;
    }
    case "nominal":
      return t.args?.length
        ? {
            ...t,
            args: t.args.map((a) => substitute(a, owner, params, args)),
          }
        : t;
    case "list":
      return {
        kind: "list",
        element: substitute(t.element, owner, params, args),
      };
    case "map":
      return {
        kind: "map",
        key: substitute(t.key, owner, params, args),
        value: substitute(t.value, owner, params, args),
      };
    case "set":
      return {
        kind: "set",
        element: substitute(t.element, owner, params, args),
      };
    case "result":
      return {
        kind: "result",
        ok: substitute(t.ok, owner, params, args),
        error: substitute(t.error, owner, params, args),
      };
    default:
      return t;
  }
}
/** Records in `out` what `actual` says about the parameters of `owner`
 * that occur in `declared`; the first binding of a parameter wins. */
export function bindParams(
  declared: Type,
  actual: Type,
  owner: string,
  out: Map<string, Type>,
): void {
  if (declared.kind === "param" && declared.owner === owner) {
    if (!out.has(declared.name) && actual.kind !== "error")
      out.set(declared.name, actual);
  } else if (declared.kind === "list" && actual.kind === "list")
    bindParams(declared.element, actual.element, owner, out);
  else if (declared.kind === "map" && actual.kind === "map") {
    bindParams(declared.key, actual.key, owner, out);
    bindParams(declared.value, actual.value, owner, out);
  } else if (declared.kind === "set" && actual.kind === "set")
    bindParams(declared.element, actual.element, owner, out);
  else if (declared.kind === "result" && actual.kind === "result") {
    bindParams(declared.ok, actual.ok, owner, out);
    bindParams(declared.error, actual.error, owner, out);
  } else if (
    declared.kind === "nominal" &&
    actual.kind === "nominal" &&
    declared.id === actual.id
  )
    (declared.args ?? []).forEach((a, i) => {
      const b = actual.args?.[i];
      if (b) bindParams(a, b, owner, out);
    });
}
/** Whether `declared`, as `owner` writes it, names a type parameter of
 * `owner` that is not in `known`. One of another declaration, or of `owner`
 * where it calls itself, is a type like any other: it fits itself only. */
export function isOpen(
  declared: Type,
  owner: string,
  known: ReadonlyMap<string, Type>,
): boolean {
  const open = (t: Type) => isOpen(t, owner, known);
  switch (declared.kind) {
    case "param":
      return declared.owner === owner && !known.has(declared.name);
    case "nominal":
      return (declared.args ?? []).some(open);
    case "list":
    case "set":
    case "channel":
      return open(declared.element);
    case "map":
      return open(declared.key) || open(declared.value);
    case "result":
      return open(declared.ok) || open(declared.error);
    default:
      return false;
  }
}
/** The type of a field or variant payload `ref` declared by the type of
 * `value`, with the value's type arguments in place of its parameters. */
export function memberType(ir: ProjectIR, value: Type, ref: TypeRef): Type {
  const declared = ir.types.get(nodeKey(ref.span)) ?? errorType;
  if (value.kind !== "nominal" || !value.args?.length) return declared;
  const d = ir.symbols.get(value.id);
  return d && "typeParams" in d && d.typeParams
    ? substitute(declared, d.id, d.typeParams, value.args)
    : declared;
}
/** Resolve a record field path, substituting each holder's type arguments. */
export function fieldPathType(
  ir: ProjectIR,
  type: Type | undefined,
  fields: readonly string[],
): Type | undefined {
  for (const name of fields) {
    if (type?.kind !== "nominal") return undefined;
    const holder = ir.symbols.get(type.id);
    const field =
      holder?.kind === "type"
        ? holder.fields?.find((f) => f.name === name)
        : undefined;
    if (!field) return undefined;
    type = memberType(ir, type, field.type);
  }
  return type;
}
/** The element resource of an owned collection, `List<R>`, or null. */
export function resourceCollection(
  ir: ProjectIR,
  t: Type | undefined,
): Resource | null {
  if (t?.kind !== "list" || t.element.kind !== "nominal") return null;
  const d = ir.symbols.get(t.element.id);
  return d?.kind === "resource" ? d : null;
}
export function variants(ir: ProjectIR, t: Type): Map<string, Type | null> {
  if (t.kind === "result") {
    const v = variants(ir, t.error);
    return new Map([["Ok", t.ok], ...v]);
  }
  if (t.kind === "nominal") {
    const d = ir.symbols.get(t.id);
    if (d?.kind === "type" && d.fields === null)
      return new Map(
        d.variants.map((v) => [
          v.name,
          v.payload ? memberType(ir, t, v.payload) : null,
        ]),
      );
  }
  return new Map();
}
/** Whether a name stands for an outcome, as `Declined`: the check has found so
 * where it stands. A local of that name can live beside it, in another block. */
export function isOutcomeName(
  ir: ProjectIR,
  e: Extract<Expr, { kind: "name" }>,
): boolean {
  const info = ir.info.get(nodeKey(e.span));
  return !!info && !info.local && variants(ir, info.type).has(e.name);
}
/** Between which ends a machine keeps what is in a state: what its text says
 * after `in`, and within the range of its type, or of each in a list. */
export function stateEnds<T extends { min: bigint | null; max: bigint | null }>(
  type: Type | undefined,
  ends: T,
): T {
  const held = type?.kind === "list" ? type.element : type,
    range = held?.kind === "primitive" ? held.range : undefined;
  if (!range || ends.min === null || ends.max === null) return ends;
  return {
    ...ends,
    min: ends.min > range.min ? ends.min : range.min,
    max: ends.max < range.max ? ends.max : range.max,
  };
}
/** What a machine state value may be: Bool, Nat or Int; an enum (a union
 * whose variants carry no data); or a record whose fields are those. */
export type MachineValue =
  | { kind: "bool" }
  | { kind: "number" }
  | { kind: "enum"; values: string[] }
  | {
      kind: "record";
      fields: {
        name: string;
        type: Type;
        value: Exclude<MachineValue, { kind: "record" }>;
      }[];
    };
export function machineValue(
  ir: ProjectIR,
  t: Type,
  nested = false,
): MachineValue | null {
  if (t.kind === "primitive")
    return t.name === "Bool"
      ? { kind: "bool" }
      : t.name === "Nat" || t.name === "Int"
        ? { kind: "number" }
        : null;
  if (t.kind !== "nominal") return null;
  const d = ir.symbols.get(t.id);
  if (d?.kind !== "type") return null;
  if (d.fields === null)
    return d.variants.length && d.variants.every((v) => !v.payload)
      ? { kind: "enum", values: d.variants.map((v) => v.name) }
      : null;
  if (nested || !d.fields.length) return null;
  const fields: Extract<MachineValue, { kind: "record" }>["fields"] = [];
  for (const f of d.fields) {
    const type = ir.types.get(nodeKey(f.type.span)) ?? errorType,
      value = machineValue(ir, type, true);
    if (!value || value.kind === "record") return null;
    fields.push({ name: f.name, type, value });
  }
  return { kind: "record", fields };
}
