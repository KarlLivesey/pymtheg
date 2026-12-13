// SPDX-License-Identifier: MIT
import type { Callable, TypeRef } from "../language/ast.js";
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
      if (type?.kind === "list")
        facts.set(`${p.name}.count`, count(p.type, owner.meta.bounds[p.name]));
      if (type?.kind === "map" || type?.kind === "set")
        facts.set(`${p.name}.size`, count(p.type, undefined));
      if (type?.kind === "primitive" && type.name === "String")
        facts.set(`${p.name}.length`, count(p.type, undefined));
      fieldFacts(ir, facts, p.name, type, owner.meta.bounds);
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
/** Collection sizes and String lengths are natural numbers. A list may
 * also have a declared upper bound. */
const count = (at: TypeRef, bound: bigint | undefined) =>
  typeFact({ name: "Nat", args: [], span: at.span }, bound);
/** Facts for the scalar fields of a record value, so its field preconditions can be refined. */
function fieldFacts(
  ir: ProjectIR,
  facts: Facts,
  path: string,
  type: Type | undefined,
  bounds: Record<string, bigint>,
): void {
  for (const field of scalarFields(ir, path, type)) {
    facts.set(field.path, typeFact(field.type, bounds[field.path]));
    withinType(facts, field.path, ir.types.get(nodeKey(field.type.span)));
    // A String field's length, as a String parameter's.
    if (field.type.name === "String")
      facts.set(`${field.path}.length`, count(field.type, undefined));
  }
}
/** The scalar a constraint can name on a list, including a list in a record. */
export function listCount(path: string, ref: TypeRef) {
  return { path: path + ".count", type: { ...ref, name: "Nat", args: [] } };
}
/** Primitive fields and list counts, including those in nested records. */
export function scalarFields(
  ir: ProjectIR,
  path: string,
  type: Type | undefined,
  depth = 0,
): { path: string; type: TypeRef }[] {
  const d = type?.kind === "nominal" ? ir.symbols.get(type.id) : undefined;
  if (d?.kind !== "type" || !d.fields || depth > 3) return [];
  return d.fields.flatMap((field) => {
    const key = `${path}.${field.name}`;
    // A generic record's field is read with the value's type arguments.
    const resolved = memberType(ir, type!, field.type);
    if (resolved?.kind === "list") return [listCount(key, field.type)];
    return resolved?.kind === "primitive"
      ? [{ path: key, type: { ...field.type, name: resolved.name } }]
      : scalarFields(ir, key, resolved, depth + 1);
  });
}
