// SPDX-License-Identifier: MIT
// Exploration of a compiled flow: successors of a state, including the
// environment's protocol events and cancellation, and the bounded graph.
// Compilation, value domains, state helpers, one execution step and the
// machine rendering live beside this file in flow-*.ts.
import { json } from "../shared/identity.js";
import { EvaluationViolation, expressionValue } from "./values.js";
import {
  FlowUnsupported,
  type FlowEdge,
  type FlowGraph,
  type FlowProgram,
  type FlowState,
} from "./flow-program.js";
import {
  applyProtocolEvent,
  clone,
  fail,
  initialFlowStates,
} from "./flow-state.js";
import { ordinarySuccessors } from "./flow-step.js";
import { NO_PROPERTY, propertyKinds } from "./flow-machine.js";
export {
  FlowUnsupported,
  compileFlow,
  type FlowEdge,
  type FlowGraph,
  type FlowProgram,
  type FlowScope,
  type FlowState,
  type Frame,
  type RuntimeResource,
} from "./flow-program.js";
export { initialFlowStates } from "./flow-state.js";
export { graphDisplay, graphMachine } from "./flow-machine.js";
function environmentSuccessors(
  plan: FlowProgram,
  state: FlowState,
): FlowEdge[] {
  if (state.status === "violated") return [];
  const edges: FlowEdge[] = [];
  for (const [id, { machine, submits }] of plan.protocols)
    for (const event of machine.events) {
      if (
        submits.has(event.name) ||
        expressionValue(plan.ir, event.guard, state.protocols[id]!) !== true
      )
        continue;
      const next = clone(state);
      applyProtocolEvent(plan, next, machine, event);
      edges.push({
        state: next,
        operation: machine.name + "." + event.name,
        span: event.span,
      });
    }
  return edges;
}
export function flowSuccessors(
  plan: FlowProgram,
  state: FlowState,
): FlowEdge[] {
  let ordinary: FlowEdge[];
  try {
    ordinary = ordinarySuccessors(plan, state);
  } catch (error) {
    if (!(error instanceof EvaluationViolation)) throw error;
    const failed = clone(state);
    fail(failed, error.code, error.message, error.span);
    ordinary = [{ state: failed, operation: error.code, span: error.span }];
  }
  const normal = [...ordinary, ...environmentSuccessors(plan, state)];
  if (state.status !== "running") return normal;
  const frame = state.frames.at(-1)!,
    program = plan.programs.get(frame.flow)!,
    instruction = program.code[frame.pc]!,
    stmt = instruction.stmt;
  if (
    frame.cancelling ||
    (instruction.op !== "end" &&
      !(
        instruction.op === "statement" &&
        stmt &&
        [
          "invoke",
          "transition",
          "own",
          "return",
          "propagate",
          "assert",
        ].includes(stmt.kind)
      ))
  )
    return normal;
  const cancelled = clone(state),
    current = cancelled.frames.at(-1)!;
  current.cancelling = true;
  delete current.pending;
  current.pc = program.cancel ?? 0;
  return [
    ...normal,
    {
      state: cancelled,
      operation: "cancel",
      span: stmt?.span ?? program.flow.span,
    },
  ];
}
export function flowGraph(plan: FlowProgram): FlowGraph {
  const states: FlowState[] = [],
    ids = new Map<string, number>(),
    edges: FlowGraph["edges"] = [],
    limit = plan.scope.maxStates ?? 5000;
  const put = (s: FlowState): number => {
    const key = json(s),
      existing = ids.get(key);
    if (existing !== undefined) return existing;
    if (states.length >= limit)
      throw new FlowUnsupported(
        `Flow graph exceeds maxStates=${limit}; no truncated check was performed`,
      );
    const id = states.length;
    states.push(s);
    ids.set(key, id);
    return id;
  };
  const initial = initialFlowStates(plan).map(put);
  for (let from = 0; from < states.length; from++) {
    for (const edge of flowSuccessors(plan, states[from]!)) {
      edges.push({
        from,
        to: put(edge.state),
        operation: edge.operation,
        span: edge.span,
      });
      if (edges.length > 100000)
        throw new FlowUnsupported("Flow transition budget exceeded");
    }
  }
  const scopeIssues: string[] = [];
  for (const origin of ["inputs", "results"] as const)
    for (const key of Object.keys(plan.scope[origin] ?? {}))
      if (!plan.usedScope.has(origin + ":" + key))
        scopeIssues.push(
          `Unused ${origin} scope key ${key}; it did not constrain this flow`,
        );
  if (scopeIssues.length && !states.some((state) => !!state.error))
    throw new FlowUnsupported(scopeIssues.join("; "));
  const assumptions = [...plan.assumptions];
  if (!propertyKinds(plan, states).length && !assumptions.includes(NO_PROPERTY))
    assumptions.push(NO_PROPERTY);
  return {
    states,
    initial,
    edges,
    assumptions,
    ...(scopeIssues.length ? { scopeIssues } : {}),
    entryId: plan.entry.id,
  };
}
