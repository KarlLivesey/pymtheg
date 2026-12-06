// SPDX-License-Identifier: MIT
// The typed project IR shared by every analysis: types, edges and the
// type-level helpers that read a typechecked project.
import type { Decl, Callable, Resource, TypeRef } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { Snapshot } from "../language/project.js";
import type { Finding } from "../shared/identity.js";
export type Type =
  | { kind: "primitive"; name: "Int" | "Nat" | "Bool" | "String" | "Unit" }
  | { kind: "nominal"; id: string; args?: Type[] }
  // A type parameter of a generic declaration, seen inside that declaration.
  | { kind: "param"; name: string; owner: string }
  | { kind: "list"; element: Type }
  | { kind: "result"; ok: Type; error: Type }
  | { kind: "error" };
export const errorType: Type = { kind: "error" };
export const primitive = (
  name: Extract<Type, { kind: "primitive" }>["name"],
): Type => ({ kind: "primitive", name });
export const typeKey = (t: Type): string => {
  switch (t.kind) {
    case "primitive":
      return t.name;
    case "nominal":
      return t.args?.length
        ? `${t.id}<${t.args.map(typeKey).join(",")}>`
        : t.id;
    case "param":
      return `${t.owner}::${t.name}`;
    case "list":
      return `List<${typeKey(t.element)}>`;
    case "result":
      return `Result<${typeKey(t.ok)},${typeKey(t.error)}>`;
    case "error":
      return "?";
  }
};
export const compatible = (actual: Type, expected: Type): boolean =>
  actual.kind === "error" ||
  expected.kind === "error" ||
  typeKey(actual) === typeKey(expected) ||
  (actual.kind === "primitive" &&
    actual.name === "Nat" &&
    expected.kind === "primitive" &&
    expected.name === "Int");
export interface ExprInfo {
  type: Type;
  target: string | null;
  local: string | null;
  suggestions?: string[];
  suggestionsComplete?: boolean;
}
export interface Edge {
  from: string;
  to: string;
  // "implements": from an implementation to its interface, and from each
  // implementation member to the interface member it provides.
  kind: "call" | "type" | "rule" | "import" | "assumption" | "implements";
}
export interface ProjectIR {
  schemaVersion: "1";
  snapshot: Snapshot;
  declarations: Decl[];
  symbols: Map<string, Decl>;
  visibleSymbols: Map<string, Map<string, string[]>>;
  info: Map<string, ExprInfo>;
  blockResources: Map<
    string,
    { bindings: { name: string; resourceId: string }[]; total: number }
  >;
  types: Map<string, Type>;
  // Interface id -> type keys of the types that implement it.
  implementations: Map<string, string[]>;
  edges: Edge[];
  diagnostics: Finding[];
  holes: Set<string>;
  effects: Map<string, Set<string>>;
  measurements: Record<string, number>;
}
export const callable = (d: Decl): d is Callable =>
  ["rule", "op", "flow"].includes(d.kind);
export function resourceResult(
  ir: ProjectIR,
  t: Type | undefined,
): { resource: Resource; wrapped: boolean } | null {
  if (!t) return null;
  const inner = t.kind === "result" ? t.ok : t;
  if (inner.kind !== "nominal") return null;
  const d = ir.symbols.get(inner.id);
  return d?.kind === "resource"
    ? { resource: d, wrapped: t.kind === "result" }
    : null;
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
export const hasParam = (t: Type): boolean =>
  t.kind === "param" ||
  (t.kind === "nominal" && (t.args ?? []).some(hasParam)) ||
  (t.kind === "list" && hasParam(t.element)) ||
  (t.kind === "result" && (hasParam(t.ok) || hasParam(t.error)));
/** The type of a field or variant payload `ref` declared by the type of
 * `value`, with the value's type arguments in place of its parameters. */
export function memberType(ir: ProjectIR, value: Type, ref: TypeRef): Type {
  const declared = ir.types.get(nodeKey(ref.span)) ?? errorType;
  if (value.kind !== "nominal" || !value.args?.length) return declared;
  const d = ir.symbols.get(value.id);
  return d?.kind === "type" && d.params
    ? substitute(declared, d.id, d.params, value.args)
    : declared;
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
