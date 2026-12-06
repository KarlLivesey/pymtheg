// SPDX-License-Identifier: MIT
import type { Callable } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import type { Type } from "../semantic/core-types.js";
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
    if (ir) fieldFacts(ir, facts, p.name, ir.types.get(nodeKey(p.type.span)));
  }
  for (const pre of owner.meta.requires) {
    if (ir) refineResolved(ir, facts, pre, true);
    else refine(facts, pre, true);
  }
  return facts;
}
/** Facts for the scalar fields of a record value, so its field preconditions can be refined. */
function fieldFacts(
  ir: ProjectIR,
  facts: Facts,
  path: string,
  type: Type | undefined,
  depth = 0,
): void {
  const d = type?.kind === "nominal" ? ir.symbols.get(type.id) : undefined;
  if (d?.kind !== "type" || !d.fields || depth > 3) return;
  for (const field of d.fields) {
    const key = `${path}.${field.name}`;
    const resolved = ir.types.get(nodeKey(field.type.span));
    if (resolved?.kind === "primitive")
      facts.set(key, typeFact({ ...field.type, name: resolved.name }));
    else fieldFacts(ir, facts, key, resolved, depth + 1);
  }
}
