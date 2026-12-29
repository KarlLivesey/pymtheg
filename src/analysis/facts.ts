// SPDX-License-Identifier: MIT
import type { Callable, Param, TypeRef } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import { memberType, type Type } from "../semantic/core-types.js";
import { typeFact, type Facts } from "./facts-core.js";
import { refine, refineResolved } from "./facts-refine.js";
export {
  unknown,
  argumentFacts,
  rememberPredicate,
  typeFact,
  pathFact,
  conditionalPath,
  expressionAssumptions,
  joinFacts,
  feasible,
  type Fact,
  type Facts,
} from "./facts-core.js";
export { affine, type Affine } from "./facts-affine.js";
export { fact, truth } from "./facts-evaluate.js";
export { refine, refineResolved } from "./facts-refine.js";
export function initialFacts(owner: Callable, ir?: ProjectIR): Facts {
  const facts: Facts = new Map();
  for (const p of owner.params) {
    facts.set(p.name, {
      ...typeFact(p.type, owner.meta.bounds[p.name]),
      bindingId: nodeKey(p.span),
    });
    if (ir) {
      const type = ir.types.get(nodeKey(p.type.span));
      withinType(facts, p.name, type);
      if (type?.kind === "primitive" && type.name === "String")
        facts.set(`${p.name}.length`, lengthFact(p.type));
      fieldFacts(ir, facts, p, type, owner.meta.bounds);
    }
  }
  for (const pre of owner.meta.requires) {
    if (ir) refineResolved(ir, facts, pre, true);
    else refine(facts, pre, true);
  }
  return facts;
}
/** A value of a ranged type (`type U32 = Nat in 0..4294967295;`) lies in
 * its range. */
export function withinType(
  facts: Facts,
  path: string,
  type: Type | undefined,
): void {
  const range = type?.kind === "primitive" ? type.range : undefined,
    known = facts.get(path);
  if (!range) return;
  // A ranged alias's name gives no integer fact of its own.
  if (known?.kind !== "integer") {
    facts.set(path, {
      ...known,
      kind: "integer",
      min: range.min,
      max: range.max,
    });
    return;
  }
  facts.set(path, {
    ...known,
    min: known.min === null || known.min < range.min ? range.min : known.min,
    max: known.max === null || known.max > range.max ? range.max : known.max,
  });
}
const lengthFact = (at: TypeRef) =>
  typeFact({ name: "Nat", args: [], span: at.span });
/** Start each scalar field with its declared range before refining it. */
function fieldFacts(
  ir: ProjectIR,
  facts: Facts,
  param: Param,
  type: Type | undefined,
  bounds: Record<string, bigint>,
): void {
  for (const field of scalarFields(ir, param.name, type, param.type)) {
    facts.set(
      field.path,
      typeFact(field.type, bounds[field.collection?.path ?? field.path]),
    );
    if (field.collection) continue;
    withinType(facts, field.path, field.resolved);
    // A String field's length, as a String parameter's.
    if (field.type.name === "String")
      facts.set(`${field.path}.length`, lengthFact(field.type));
  }
}
export interface ScalarField {
  path: string;
  type: TypeRef;
  /** What that is here, with the type arguments put in. */
  resolved?: Type;
  /** Bounds name the collection, while expressions name its count or size. */
  collection?: { path: string; distinct: boolean };
}
/** Primitive fields and collection sizes, including those in nested records. */
export function scalarFields(
  ir: ProjectIR,
  path: string,
  type: Type | undefined,
  ref: TypeRef,
  depth = 0,
): ScalarField[] {
  if (type?.kind === "list" || type?.kind === "map" || type?.kind === "set") {
    const distinct = type.kind !== "list";
    return [
      {
        path: path + (distinct ? ".size" : ".count"),
        type: { name: "Nat", args: [], span: ref.span },
        collection: { path, distinct },
      },
    ];
  }
  const d = type?.kind === "nominal" ? ir.symbols.get(type.id) : undefined;
  if (d?.kind !== "type" || !d.fields || depth > 3) return [];
  return d.fields.flatMap((field) => {
    const key = `${path}.${field.name}`;
    // A generic record's field is read with the value's type arguments.
    const resolved = memberType(ir, type!, field.type);
    return resolved?.kind === "primitive"
      ? [{ path: key, type: { ...field.type, name: resolved.name }, resolved }]
      : scalarFields(ir, key, resolved, field.type, depth + 1);
  });
}
