// SPDX-License-Identifier: MIT
// The typed project IR shared by every analysis: types, edges and the
// type-level helpers that read a typechecked project.
import type { Decl, Callable, Resource } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { Snapshot } from "../language/project.js";
import type { Finding } from "../shared/identity.js";
export type Type =
  | { kind: "primitive"; name: "Int" | "Nat" | "Bool" | "String" | "Unit" }
  | { kind: "nominal"; id: string }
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
      return t.id;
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
  kind: "call" | "type" | "rule" | "import" | "assumption";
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
          v.payload
            ? (ir.types.get(nodeKey(v.payload.span)) ?? errorType)
            : null,
        ]),
      );
  }
  return new Map();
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
