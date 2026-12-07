// SPDX-License-Identifier: MIT
// Which steps of a parallel block's branch touch only that branch's own
// state. Branches share channels, protocol machines and nothing else: they
// read the locals from before the block but never change them, and share a
// resource only by read borrow. A step that uses no channel, no protocol
// machine and no nested parallel block (directly, or in a flow it calls)
// therefore changes only its own branch's locals and resources, never waits,
// and commutes with every other branch's step. Exploring such a step first,
// alone, reaches every outcome that interleaving it would (partial-order
// reduction); the shared steps keep their full interleaving.
import { nodeKey } from "../language/ast.js";
import { callable } from "../semantic/core.js";
import type { FlowProgram, Instruction } from "./flow-program.js";

/** Per program: the flows (by id) whose code, and the code of every flow it
 * calls, uses no channel, protocol machine or parallel block. */
const localFlows = new WeakMap<FlowProgram, Map<string, boolean>>();

/** Whether a branch's step at `instruction` touches only its own state. */
export function localStep(
  plan: FlowProgram,
  instruction: Instruction,
): boolean {
  return !shares(plan, instruction, new Set());
}

function shares(
  plan: FlowProgram,
  instruction: Instruction,
  calling: Set<string>,
): boolean {
  if (
    instruction.op === "recv-test" ||
    instruction.op === "select" ||
    instruction.op === "parallel"
  )
    return true;
  const stmt = instruction.stmt;
  if (instruction.op !== "statement" || !stmt) return false;
  if (stmt.kind === "send" || stmt.kind === "recv" || stmt.kind === "close")
    return true;
  if (stmt.kind !== "invoke") return false;
  const target = plan.ir.info.get(nodeKey(stmt.span))?.target,
    d = target ? plan.ir.symbols.get(target) : undefined;
  // An unresolved call, a call through an interface (any implementation)
  // or one linked to a protocol machine counts as shared.
  if (!d || !callable(d) || d.member || d.meta.protocol) return true;
  return plan.programs.has(d.id) && !localFlow(plan, d.id, calling);
}

function localFlow(
  plan: FlowProgram,
  id: string,
  calling: Set<string>,
): boolean {
  let known = localFlows.get(plan);
  if (!known) localFlows.set(plan, (known = new Map<string, boolean>()));
  const cached = known.get(id);
  if (cached !== undefined) return cached;
  // A flow already being decided is decided by the rest of its cycle; an
  // answer that assumed so is kept only for the flow the question began at.
  if (calling.has(id)) return true;
  const outermost = calling.size === 0;
  calling.add(id);
  const local = !plan.programs
    .get(id)!
    .code.some((instruction) => shares(plan, instruction, calling));
  calling.delete(id);
  if (outermost) known.set(id, local);
  return local;
}
