// SPDX-License-Identifier: MIT
import type { ProjectIR, Type } from "../semantic/core.js";
import { memberType } from "../semantic/core-types.js";
import { passModes, type PassMode } from "../language/ast.js";
import { integerLessThan } from "../editing/numeric-range.js";
export type ValueShape =
  | { kind: "bool" | "string" | "unit"; label: string }
  | { kind: "int" | "nat"; label: string; range?: { min: string; max: string } }
  | { kind: "list" | "set"; label: string; item: ValueShape }
  | { kind: "map"; label: string; key: ValueShape; value: ValueShape }
  | {
      kind: "record";
      label: string;
      fields: { name: string; shape: ValueShape }[];
    }
  | {
      kind: "tagged";
      label: string;
      variants: {
        tag: string;
        payload: ValueShape | null;
        inheritsBound?: true;
      }[];
    }
  | { kind: "resource" | "unsupported"; label: string };
export interface CallableShape {
  fieldBounds?: Record<string, string>;
  resultBound?: string;
  parameters: {
    name: string;
    shape: ValueShape;
    typeKey?: string;
    bound?: string;
    mode?: PassMode;
  }[];
  result: ValueShape;
  abstract: boolean;
  protocol: boolean;
}
export const guidedShapeLimits = {
  perShape: 512,
  perRun: 8192,
  metadataChunk: 64,
} as const;
export interface ShapeBudget {
  remaining: number;
}
/** Unwinds a shape walk that exceeds its budget; caught in valueShape. */
class ShapeTooLarge extends Error {}
export function valueShape(
  ir: ProjectIR,
  type: Type | undefined,
  budget: ShapeBudget = { remaining: guidedShapeLimits.perShape },
): ValueShape {
  // A single form is bounded even when a shared type DAG could unfold exponentially.
  const local: ShapeBudget = {
    remaining: Math.min(guidedShapeLimits.perShape, budget.remaining),
  };
  try {
    return visitShape(ir, type, new Set(), 0, local);
  } catch (error) {
    if (!(error instanceof ShapeTooLarge)) throw error;
    return {
      kind: "unsupported",
      label: "Guided input size limit reached; use the source editor",
    };
  } finally {
    budget.remaining -=
      Math.min(guidedShapeLimits.perShape, budget.remaining) - local.remaining;
  }
}
function visitShape(
  ir: ProjectIR,
  type: Type | undefined,
  ancestors: ReadonlySet<string>,
  depth: number,
  budget: ShapeBudget,
): ValueShape {
  if (budget.remaining <= 0) throw new ShapeTooLarge("guided shape limit");
  budget.remaining--;
  if (!type || type.kind === "error")
    return { kind: "unsupported", label: "Unresolved type" };
  if (depth > 8)
    return {
      kind: "unsupported",
      label: "Type nesting exceeds the form limit",
    };
  const nested = (t: Type | undefined) =>
    visitShape(ir, t, ancestors, depth + 1, budget);
  switch (type.kind) {
    case "primitive":
      if (type.range)
        return {
          kind: type.name === "Nat" ? "nat" : "int",
          label: type.range.name,
          range: { min: String(type.range.min), max: String(type.range.max) },
        };
      if (type.name === "Duration")
        return {
          kind: "unsupported",
          label: "Duration: write it in the source, for example 30s",
        };
      return {
        kind: (
          {
            Bool: "bool",
            Int: "int",
            Nat: "nat",
            String: "string",
            Unit: "unit",
          } as const
        )[type.name],
        label: type.name,
      };
    case "list":
      return { kind: "list", label: "List", item: nested(type.element) };
    case "set":
      return { kind: "set", label: "Set", item: nested(type.element) };
    case "map":
      return {
        kind: "map",
        label: "Map",
        key: nested(type.key),
        value: nested(type.value),
      };
    case "channel":
      return {
        kind: "unsupported",
        label: "Channel: a flow's own, written in the source",
      };
    case "result": {
      const errors = nested(type.error);
      if (errors.kind !== "tagged")
        return { kind: "unsupported", label: "Unresolved Result errors" };
      return {
        kind: "tagged",
        label: "Result",
        variants: [
          { tag: "Ok", payload: nested(type.ok), inheritsBound: true },
          ...errors.variants,
        ],
      };
    }
    case "param":
      return { kind: "unsupported", label: "Type parameter" };
    case "nominal": {
      const declaration = ir.symbols.get(type.id);
      if (!declaration) return { kind: "unsupported", label: "Unknown type" };
      if (declaration.kind === "resource")
        return { kind: "resource", label: declaration.name };
      if (declaration.kind !== "type" || ancestors.has(type.id))
        return { kind: "unsupported", label: "Recursive type" };
      if (
        (declaration.fields ?? declaration.variants).length > budget.remaining
      )
        throw new ShapeTooLarge("guided shape limit");
      const next = new Set(ancestors).add(type.id);
      const field = (t: import("../language/ast.js").TypeRef) =>
        visitShape(ir, memberType(ir, type, t), next, depth + 1, budget);
      return declaration.fields === null
        ? {
            kind: "tagged",
            label: declaration.name,
            variants: declaration.variants.map((v) => ({
              tag: v.name,
              payload: v.payload ? field(v.payload) : null,
            })),
          }
        : {
            kind: "record",
            label: declaration.name,
            fields: declaration.fields.map((f) => ({
              name: f.name,
              shape: field(f.type),
            })),
          };
    }
  }
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function isValueShape(v: unknown, depth = 0): v is ValueShape {
  if (
    depth > 10 ||
    !object(v) ||
    typeof v.label !== "string" ||
    typeof v.kind !== "string"
  )
    return false;
  if (v.kind === "nat" || v.kind === "int") {
    const range = v.range;
    if (range === undefined) return true;
    const integer = v.kind === "nat" ? /^\d+$/ : /^-?\d+$/;
    return (
      object(range) &&
      typeof range.min === "string" &&
      integer.test(range.min) &&
      typeof range.max === "string" &&
      integer.test(range.max) &&
      !integerLessThan(range.max, range.min)
    );
  }
  if (["bool", "string", "unit", "resource", "unsupported"].includes(v.kind))
    return true;
  if (v.kind === "list" || v.kind === "set")
    return isValueShape(v.item, depth + 1);
  if (v.kind === "map")
    return isValueShape(v.key, depth + 1) && isValueShape(v.value, depth + 1);
  if (v.kind === "record")
    return (
      Array.isArray(v.fields) &&
      v.fields.every(
        (f) =>
          object(f) &&
          typeof f.name === "string" &&
          isValueShape(f.shape, depth + 1),
      )
    );
  if (v.kind === "tagged")
    return (
      Array.isArray(v.variants) &&
      v.variants.every(
        (f) =>
          object(f) &&
          typeof f.tag === "string" &&
          (f.inheritsBound === undefined || f.inheritsBound === true) &&
          (f.payload === null || isValueShape(f.payload, depth + 1)),
      )
    );
  return false;
}
export function isCallableShape(v: unknown): v is CallableShape {
  return (
    object(v) &&
    (v.resultBound === undefined ||
      (typeof v.resultBound === "string" && /^\d+$/.test(v.resultBound))) &&
    (v.fieldBounds === undefined ||
      (object(v.fieldBounds) &&
        Object.values(v.fieldBounds).every(
          (limit) => typeof limit === "string" && /^\d+$/.test(limit),
        ))) &&
    Array.isArray(v.parameters) &&
    v.parameters.every(
      (p) =>
        object(p) &&
        typeof p.name === "string" &&
        (p.typeKey === undefined || typeof p.typeKey === "string") &&
        isValueShape(p.shape) &&
        (p.mode === undefined ||
          (typeof p.mode === "string" &&
            (passModes as readonly string[]).includes(p.mode))) &&
        (p.bound === undefined ||
          (typeof p.bound === "string" && /^\d+$/.test(p.bound))),
    ) &&
    isValueShape(v.result) &&
    typeof v.abstract === "boolean" &&
    typeof v.protocol === "boolean"
  );
}
