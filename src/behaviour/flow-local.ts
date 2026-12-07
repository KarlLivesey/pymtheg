// SPDX-License-Identifier: MIT
// Which steps of a parallel block's branch touch nothing but that branch's
// own locals. Branches run in one frame: its call outcome (`lastTag`, which
// a retry reads), its retry state, its channels, the flow's resources and
// its cancellation points are shared by every branch. A step that only
// evaluates expressions over locals and writes the branch's own locals or
// its own loop's counter never waits and commutes with every other branch's
// step, and no cancellation is offered at it. Exploring such a step first,
// alone, reaches every outcome that interleaving it would (partial-order
// reduction); every other step keeps its full interleaving.
import { nodeKey } from "../language/ast.js";
import type { Span } from "../shared/identity.js";
import type { FlowProgram, Instruction } from "./flow-program.js";

/** Whether a branch's step at `instruction` touches only its own locals. */
export function localStep(
  plan: FlowProgram,
  instruction: Instruction,
): boolean {
  const stmt = instruction.stmt;
  switch (instruction.op) {
    // A loop's own counter, over a list or a count (a loop over a channel
    // receives: shared).
    case "for-enter":
    case "for-test":
    case "for-next":
      return !(stmt?.kind === "for" && channelTyped(plan, stmt.count.span));
    case "while-enter":
    case "while-test":
      return true;
    case "statement":
      if (!stmt) return false;
      if (stmt.kind === "if" || stmt.kind === "match" || stmt.kind === "assign")
        return true;
      // A channel's allocation writes the frame's channel table.
      if (stmt.kind === "let") return !channelTyped(plan, stmt.expr.span);
      return false;
    default:
      return false;
  }
}

const channelTyped = (plan: FlowProgram, span: Span): boolean =>
  plan.ir.info.get(nodeKey(span))?.type.kind === "channel";
