// SPDX-License-Identifier: MIT
import type { Callable } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import { typeFact, type Facts } from "./facts-core.js";
import { refine, refineResolved } from "./facts-refine.js";
export {
  unknown,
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
  for (const p of owner.params)
    facts.set(p.name, {
      ...typeFact(p.type, owner.meta.bounds[p.name]),
      bindingId: nodeKey(p.span),
    });
  for (const pre of owner.meta.requires) {
    if (ir) refineResolved(ir, facts, pre, true);
    else refine(facts, pre, true);
  }
  return facts;
}
