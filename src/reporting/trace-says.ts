// SPDX-License-Identifier: MIT
/** What a step of a flow's trace is, in the sentence that Steps has for its
 * statement, and what became of it there. */
import type { FlowEdge, StepKind } from "../behaviour/flow-program.js";
import { blocks, nodeKey, type Stmt } from "../language/ast.js";
import { callable, type ProjectIR } from "../semantic/core.js";
import type { Sentence } from "./sentence.js";
import { sentencesOf } from "./step-sentence.js";

const instead: Record<StepKind, string> = {
  cancelled: "Cancelled at: ",
  stopped: "Stopped at: ",
  "given-up": "A waiting call is given up in: ",
  answered: "Answered: ",
};

/** Null for what is no statement, as the beginning of a flow. */
export function saysOfSteps(ir: ProjectIR) {
  const says = sentencesOf(ir),
    statements = new Map<string, Stmt>();
  const visit = (body: readonly Stmt[]) => {
    for (const s of body) {
      statements.set(nodeKey(s.span), s);
      blocks(s).forEach(visit);
    }
  };
  for (const d of ir.declarations)
    if (callable(d)) {
      visit(d.body ?? []);
      visit(d.cancel ?? []);
    }
  return ({
    span,
    went,
    kind,
  }: Pick<FlowEdge, "span" | "went" | "kind">): Sentence | null => {
    const statement = statements.get(nodeKey(span));
    if (!statement) return null;
    const said = says.ofStatement(statement),
      last = said.at(-1);
    // What has a part below it ends in a colon, and here none follows.
    if (last?.kind === "word") last.text = last.text.replace(/:$/, "");
    return [
      ...(kind ? [{ kind: "word" as const, text: instead[kind] }] : []),
      ...said,
      ...(went && !kind ? [{ kind: "word" as const, text: `: ${went}` }] : []),
    ];
  };
}
