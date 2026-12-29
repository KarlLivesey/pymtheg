// SPDX-License-Identifier: MIT
// Exploration of a compiled flow: successors of a state, including the
// environment's protocol events and cancellation, and the bounded graph.
// Compilation, value domains, state helpers, one execution step and the
// machine rendering live beside this file in flow-*.ts.
import { flowStateLimit } from "./flow-scope.js";
import { valueKey } from "./value-identity.js";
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
import type { Untried } from "../shared/finding.js";
import { unusedScopeKeys, widestOf } from "./flow-domain.js";
import { callRuns } from "./flow-runs.js";
import { cancelFrame, interruptFrame } from "./flow-protocol.js";
import { json, type Span } from "../shared/identity.js";
import { nodeKey } from "../language/ast.js";
import { callable } from "../semantic/core.js";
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
/** The steps from `state`; a branch's call is one step, to where its run
 * ends (flow-runs.ts). */
export function flowSuccessors(
  plan: FlowProgram,
  state: FlowState,
): FlowEdge[] {
  return callRuns(
    plan,
    state,
    stepSuccessors(plan, state),
    stepSuccessors,
    (s) => blockedStep(plan, s) !== undefined,
  );
}
/** The single steps from `state`: its own, the environment's, and
 * cancellation. */
function stepSuccessors(plan: FlowProgram, state: FlowState): FlowEdge[] {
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
  // Cancellation abandons a parallel block: unstarted branches never run.
  // An iteration started after a parallel for failed may also be stopped
  // on its own: it cleans up and the flow that started it carries on.
  const interrupt = (stopping: boolean): FlowEdge => {
    const cancelled = clone(state),
      current = cancelled.frames.at(-1)!;
    interruptFrame(plan, cancelled, current);
    cancelFrame(plan, current, stopping);
    return {
      state: cancelled,
      kind: stopping ? "stopped" : "cancelled",
      operation: stopping ? "parallel stop" : "cancel",
      span: stmt?.span ?? program.flow.span,
    };
  };
  return [
    ...normal,
    interrupt(false),
    ...(frame.stoppable ? [interrupt(true)] : []),
  ];
}
/**
 * Why a running flow state can take no step of its own, or undefined when it
 * can: a protocol call whose submit event is disabled, or a submitted call no
 * outcome of which holds.
 */
export function blockedStep(
  plan: FlowProgram,
  state: FlowState,
): { message: string; span: Span } | undefined {
  if (state.status !== "running") return undefined;
  try {
    if (ordinarySuccessors(plan, state).length) return undefined;
  } catch {
    return undefined;
  }
  const frame = state.frames.at(-1)!,
    program = plan.programs.get(frame.flow)!,
    stmt = program.code[frame.pc]?.stmt;
  const span = stmt?.span ?? program.flow.span;
  const threads = frame.threads && Object.values(frame.threads)[0];
  if (threads) {
    // Every branch left waits on a channel: name what each waits for.
    const waits = threads.pcs
      .filter((pc) => pc !== frame.pc)
      .map((pc) => {
        const s = program.code[pc]!.stmt;
        const empty = (name: string) =>
          `a value from ${name}, which is empty and never closed`;
        return s?.kind === "send"
          ? `a send on ${s.channel}, which is full`
          : s?.kind === "for" && s.count.kind === "name"
            ? empty(s.count.name)
            : s?.kind === "recv"
              ? empty(s.channel)
              : s?.kind === "select"
                ? `a select on ${s.arms.map((a) => a.channel).join(", ")}, where no arm can go on`
                : "another branch";
      });
    return {
      message: `The branches wait on each other and none can go on: ${[...new Set(waits)].join("; ")}`,
      span,
    };
  }
  const pending =
    frame.pending?.op !== undefined && plan.ir.symbols.get(frame.pending.op);
  if (pending)
    return {
      message: `The flow cannot complete: no outcome of ${pending.name} can ever hold, so the call is never answered`,
      span,
    };
  const target =
    stmt?.kind === "invoke"
      ? plan.ir.info.get(nodeKey(stmt.span))?.target
      : undefined;
  const called = target ? plan.ir.symbols.get(target) : undefined;
  if (called && callable(called) && called.meta.protocol)
    return {
      message: `The flow cannot complete: ${called.name} can never be submitted, because protocol event ${called.meta.protocol.submit} stays disabled`,
      span,
    };
  return { message: "The flow cannot complete: no step can follow", span };
}
/**
 * What the stored states of one flow graph may hold, counted as twice each
 * state's key (the key, and the state it describes). A state cap alone lets
 * large states outgrow a verify worker's 512 MiB heap before it fires: a
 * graph counted at about 250 MiB still verifies there, one at about 400 MiB
 * ran out of memory. The budget fires first, as a reported result.
 */
export const FLOW_GRAPH_BYTES = 256 * 1024 * 1024;
export function flowGraph(
  plan: FlowProgram,
  byteBudget = FLOW_GRAPH_BYTES,
): FlowGraph {
  const states: FlowState[] = [],
    ids = new Map<string, number>(),
    edges: FlowGraph["edges"] = [],
    limit = flowStateLimit(plan.scope);
  const starts = initialFlowStates(plan);
  /** How many values each input is started with. */
  const started = () =>
    plan.entry.params.map(({ name }) => ({
      name,
      values: new Set(starts.map((s) => json(s.frames[0]!.env[name]))).size,
    }));
  const tooManyStates = (): Untried => {
    const widest = widestOf(started()),
      hasLoops = [...plan.programs.values()].some(({ code }) =>
        code.some(({ op }) => /^(?:for|while|retry)-/.test(op)),
      );
    return {
      states: limit,
      ...widest,
      ...(!widest.widest && hasLoops && { hasLoops }),
    };
  };
  let held = 0;
  const put = (s: FlowState): number => {
    const key = valueKey(s),
      existing = ids.get(key);
    if (existing !== undefined) return existing;
    if (states.length >= limit)
      throw new FlowUnsupported(
        `Flow graph exceeds maxStates=${limit}; no truncated check was performed`,
        tooManyStates(),
      );
    held += key.length * 2;
    if (held > byteBudget)
      throw new FlowUnsupported(
        `Flow graph exceeds its memory budget: ${states.length} states hold about ${Math.round(held / 1048576)} MiB (budget ${Math.round(byteBudget / 1048576)} MiB); no truncated check was performed`,
      );
    const id = states.length;
    states.push(s);
    ids.set(key, id);
    return id;
  };
  const initial = starts.map(put);
  for (let from = 0; from < states.length; from++) {
    for (const edge of flowSuccessors(plan, states[from]!)) {
      edges.push({
        from,
        to: put(edge.state),
        operation: edge.operation,
        span: edge.span,
        ...(edge.went && { went: edge.went }),
        ...(edge.kind && { kind: edge.kind }),
        ...(edge.gives && { gives: edge.gives }),
      });
      if (edges.length > 100000)
        throw new FlowUnsupported("Flow transition budget exceeded");
    }
  }
  // A running state from which no path reaches a return or a violation,
  // other than by cancelling it, cannot complete; the points where its own
  // step is impossible are reported.
  const finishing = new Set<number>(),
    predecessors = new Map<number, number[]>();
  for (const e of edges)
    if (e.kind !== "cancelled")
      predecessors.set(e.to, [...(predecessors.get(e.to) ?? []), e.from]);
  const queue = states.flatMap((s, i) =>
    s.status === "returned" || s.status === "violated" ? [i] : [],
  );
  for (const i of queue) finishing.add(i);
  for (let k = 0; k < queue.length; k++)
    for (const p of predecessors.get(queue[k]!) ?? [])
      if (!finishing.has(p)) {
        finishing.add(p);
        queue.push(p);
      }
  const blocked = states.flatMap((s, i) => {
    if (finishing.has(i)) return [];
    const why = blockedStep(plan, s);
    return why ? [{ state: i, ...why }] : [];
  });
  const scopeIssues: string[] = [];
  for (const origin of ["inputs", "results"] as const)
    for (const key of unusedScopeKeys(plan, origin))
      scopeIssues.push(
        `Unused ${origin} scope key ${key}; it did not constrain this flow`,
      );
  if (scopeIssues.length && !states.some((state) => !!state.error))
    throw new FlowUnsupported(scopeIssues.join("; "));
  const assumptions = [...plan.assumptions];
  if (
    !propertyKinds(plan, states).length &&
    !blocked.length &&
    !assumptions.includes(NO_PROPERTY)
  )
    assumptions.push(NO_PROPERTY);
  return {
    states,
    initial,
    edges,
    assumptions,
    ...(scopeIssues.length ? { scopeIssues } : {}),
    ...(blocked.length ? { blocked } : {}),
    entryId: plan.entry.id,
  };
}
