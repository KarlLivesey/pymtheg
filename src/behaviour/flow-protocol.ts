// SPDX-License-Identifier: MIT
/** Protocol calls in flow execution: a call's answer and what it hands over,
 * and a call made inside a flow that a parallel branch runs.
 *
 * A protocol call submits at the call and is answered in a later step by an
 * outcome its guards allow. Its `take` arguments go to the operation at the
 * submit and are settled by its `settles` contract for the outcome, as an
 * abstract operation's are; with `creates result`, each `_` in the outcome's
 * value is a fresh resource the caller owns.
 *
 * A branch of a parallel block (or an element of a parallel for) touches no
 * mutable state but its own and the protocol machines', so it runs whole
 * between protocol calls. When it calls a protocol operation from inside a
 * flow it called, its frames are parked with the call in the block, which
 * goes on with its other branches; the answer brings them back. A block
 * cancelled while branches are parked cancels each of them first, so their
 * own cleanup runs. */
import type { Callable, Stmt } from "../language/ast.js";
import { nodeKey, wildcard } from "../language/ast.js";
import { callable, resourceResult } from "../semantic/core.js";
import { expressionValue, type Environment, type Value } from "./values.js";
import {
  FlowUnsupported,
  type FlowEdge,
  type FlowProgram,
  type FlowState,
  type Frame,
} from "./flow-program.js";
import { clone, materialize, resourceIds } from "./flow-state.js";

/** A submitted protocol call not yet answered: the operation, where its
 * answer goes, the call's arguments and, for a call made inside a flow a
 * parallel branch runs, that branch's parked frames (the call's frame last).
 * With no operation, the branch is parked while its own parallel block (in
 * its top frame) waits for answers to its calls: each answer is a step of
 * those frames. */
export interface PendingCall {
  op?: string;
  binding: string | null;
  args: Environment;
  frames?: Frame[];
}

/** The operation of a pending call. */
export function pendingOperation(plan: FlowProgram, call: PendingCall) {
  const d = call.op === undefined ? undefined : plan.ir.symbols.get(call.op);
  if (!d || !callable(d) || !d.meta.protocol)
    throw new FlowUnsupported("Invalid pending protocol call");
  return d;
}

/** The outcome a value is: its tag, else Unit or Return. */
export function outcomeName(d: Callable, output: Value): string {
  return output &&
    typeof output === "object" &&
    !Array.isArray(output) &&
    "tag" in output
    ? output.tag
    : d.result.name === "Unit"
      ? "Unit"
      : "Return";
}

/** The answers a pending call may get now: each enabled outcome's value,
 * read from the machine state and the call's arguments (and `_`, a fresh
 * resource, when the operation creates its result). */
export function answers(
  plan: FlowProgram,
  state: FlowState,
  call: PendingCall,
) {
  const d = pendingOperation(plan, call);
  const created = d.meta.creates
    ? resourceResult(plan.ir, plan.ir.types.get(nodeKey(d.result.span)))
    : null;
  const env: Environment = {
    ...state.protocols[plan.operationProtocols.get(d.id)!]!,
    ...call.args,
    ...(created
      ? { [wildcard]: { resource: "@new:" + created.resource.id } }
      : {}),
  };
  return d.meta
    .protocol!.outcomes.filter(
      (o) => expressionValue(plan.ir, o.guard, env) === true,
    )
    .map((o) => ({
      d,
      span: o.span,
      output: expressionValue(plan.ir, o.value, env),
    }));
}

/** An operation's `take` arguments go to it: no frame owns them any more. */
export function handOver(state: FlowState, d: Callable, args: Environment) {
  for (const param of d.params)
    if (param.mode === "take")
      for (const id of resourceIds(args[param.name] ?? null)) {
        const resource = state.resources[id];
        if (resource) resource.owner = -2;
      }
}

/** Settles an operation's `take` arguments for `outcome` by its `settles`
 * contract; without one for that outcome, execution is not supported. */
export function settleTaken(
  state: FlowState,
  d: Callable,
  args: Environment,
  outcome: string,
) {
  for (const param of d.params)
    if (param.mode === "take") {
      if (
        !d.meta.settles.some(
          (s) => s.param === param.name && s.outcomes.includes(outcome),
        )
      )
        throw new FlowUnsupported(
          `No settlement contract for ${d.name}.${param.name} on ${outcome}`,
        );
      for (const id of resourceIds(args[param.name] ?? null)) {
        const resource = state.resources[id];
        if (resource) {
          resource.owner = -2;
          resource.settled = true;
        }
      }
    }
}

/** A submitted call given up before its answer (its caller cancelled or
 * stopped): its `take` arguments are settled by the `Cancelled` contract. */
export function abandon(
  plan: FlowProgram,
  state: FlowState,
  call: PendingCall,
) {
  // A parked block gives up its own calls when its frame is cancelled.
  if (call.op === undefined) return;
  const d = pendingOperation(plan, call);
  if (d.params.some((p) => p.mode === "take"))
    settleTaken(state, d, call.args, "Cancelled");
}

/** A call's answer received by `frame`: its fresh resources owned there,
 * bound to the call's binding, its tag recorded, its `take` arguments
 * settled. */
export function receive(
  plan: FlowProgram,
  state: FlowState,
  frame: Frame,
  call: PendingCall,
  d: Callable,
  output: Value,
) {
  settleTaken(state, d, call.args, outcomeName(d, output));
  const value = materialize(plan, state, output, frame.owner);
  if (call.binding) frame.env[call.binding] = value;
  frame.lastTag =
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "tag" in value
      ? value.tag
      : null;
}

/** The parallel block or parallel for a protocol call made in the top frame
 * belongs to when that frame was called by a branch: the index of the frame
 * running the block, or -1. */
export function parkingFrame(plan: FlowProgram, frames: Frame[]): number {
  for (let k = frames.length - 2; k >= 0; k--) {
    const f = frames[k]!,
      key = String(f.pc);
    if (
      plan.programs.get(f.flow)!.code[f.pc]?.op === "parallel" &&
      (f.parallel?.[key] || f.fanout?.[key])
    )
      return k;
  }
  return -1;
}

/** Parks the frames above `k` (the branch's) with its submitted call, in
 * the block that frame `k` runs. */
export function park(state: FlowState, k: number, call: PendingCall) {
  const owner = state.frames[k]!,
    key = String(owner.pc),
    frames = state.frames.splice(k + 1);
  const block = owner.parallel?.[key];
  if (block) {
    if (block.running === undefined)
      throw new FlowUnsupported("Parallel branch not recorded");
    block.pending[String(block.running)] = { ...call, frames };
    delete block.running;
    return;
  }
  const run = owner.fanout![key]!;
  (run.pending ??= {})[run.current!] = { ...call, frames };
  run.running = false;
  delete run.current;
}

/**
 * A branch called by a parallel block (or parallel for) further down whose
 * top frame can only wait for answers to its own block's calls: a block
 * with calls submitted, none running and none left to start now, or a
 * parallel for likewise. Parked, its frames leave the outer block to go on
 * with its other branches, as a branch waiting on its own protocol call
 * does; null when the top frame is not so waiting or no block called it.
 */
export function parkWaiting(
  plan: FlowProgram,
  state: FlowState,
): FlowEdge[] | null {
  const top = state.frames.at(-1)!,
    instruction = plan.programs.get(top.flow)!.code[top.pc],
    stmt = instruction?.stmt;
  if (
    top.cancelling ||
    top.pending ||
    top.threads ||
    instruction?.op !== "parallel" ||
    stmt?.kind !== "parallel"
  )
    return null;
  const key = String(top.pc);
  const waits = stmt.each
    ? waitingFor(top.fanout?.[key])
    : waitingOn(plan, state, stmt, top.parallel?.[key]);
  if (!waits) return null;
  const k = parkingFrame(plan, state.frames);
  if (k < 0) return null;
  const next = clone(state);
  park(next, k, { binding: null, args: {} });
  return [{ state: next, operation: "parallel wait", span: stmt.span }];
}
/** A parallel block that can only wait for answers: calls submitted, none
 * running, and every branch left to start a protocol call its machine does
 * not allow yet. */
function waitingOn(
  plan: FlowProgram,
  state: FlowState,
  stmt: Extract<Stmt, { kind: "parallel" }>,
  block: NonNullable<Frame["parallel"]>[string] | undefined,
): boolean {
  return (
    !!block &&
    block.running === undefined &&
    Object.keys(block.pending).length > 0 &&
    block.remaining.every((i) => !submittable(plan, state, stmt.body[i]!))
  );
}
/** A parallel for that can only wait for answers: calls submitted, none
 * running, none failed, and every element started. */
function waitingFor(run: NonNullable<Frame["fanout"]>[string] | undefined) {
  return (
    !!run &&
    !run.running &&
    !run.failure &&
    Object.keys(run.pending ?? {}).length > 0 &&
    BigInt(run.started.length) === run.count
  );
}
/** Whether a branch statement can start now: anything but a protocol call
 * whose submit its machine does not allow. */
export function submittable(
  plan: FlowProgram,
  state: FlowState,
  branch: Stmt,
): boolean {
  const target = plan.ir.info.get(nodeKey(branch.span))?.target,
    d = target ? plan.ir.symbols.get(target) : undefined;
  if (!d || !callable(d) || !d.meta.protocol) return true;
  const machineId = plan.operationProtocols.get(d.id)!,
    event = plan.protocols
      .get(machineId)!
      .machine.events.find((e) => e.name === d.meta.protocol!.submit)!;
  return (
    expressionValue(plan.ir, event.guard, state.protocols[machineId]!) === true
  );
}

/** Brings a parked branch back on top: its frames, the last one the call's. */
export function unpark(state: FlowState, call: PendingCall): Frame {
  state.frames.push(...call.frames!);
  return state.frames.at(-1)!;
}

/** A cancelled frame's calls still waiting in its parallel blocks are given
 * up before its own cleanup runs, one at a time in any order: a parked
 * branch runs its own cancellation. */
export function cancelParked(plan: FlowProgram, state: FlowState): FlowEdge[] {
  const frame = state.frames.at(-1)!;
  const parked: [string, "parallel" | "fanout", string][] = [];
  for (const kind of ["parallel", "fanout"] as const)
    for (const key of Object.keys(frame[kind] ?? {}))
      for (const [slot, call] of Object.entries(pendingOf(frame, kind, key)))
        if (toGiveUp(plan, call)) parked.push([key, kind, slot]);
  return parked.map(([key, kind, slot]) => {
    const next = clone(state),
      pending = pendingOf(next.frames.at(-1)!, kind, key),
      call = pending[slot]!;
    delete pending[slot];
    abandon(plan, next, call);
    const top = call.frames ? unpark(next, call) : next.frames.at(-1)!;
    if (call.frames) cancelFrame(plan, top, false);
    return {
      state: next,
      kind: "given-up",
      operation: "parallel cancel",
      span: plan.programs.get(top.flow)!.flow.span,
    };
  });
}

/** Whether a waiting call still has something to give up when its block is
 * cancelled: a parked branch, or arguments it took. */
const toGiveUp = (plan: FlowProgram, call: PendingCall) =>
  !!call.frames ||
  (call.op !== undefined &&
    pendingOperation(plan, call).params.some((p) => p.mode === "take"));

/** A frame interrupted by cancellation: its own waiting call is given up,
 * its parallel blocks end, and of their waiting calls only those with
 * something to give up stay, for `cancelParked`. */
export function interruptFrame(
  plan: FlowProgram,
  state: FlowState,
  frame: Frame,
) {
  if (frame.pending) abandon(plan, state, frame.pending);
  for (const kind of ["parallel", "fanout"] as const) {
    if (!frame[kind]) continue;
    const kept: Record<string, Record<string, PendingCall>> = {};
    for (const key of Object.keys(frame[kind])) {
      const waiting = Object.entries(pendingOf(frame, kind, key)).filter(
        ([, c]) => toGiveUp(plan, c),
      );
      if (waiting.length) kept[key] = Object.fromEntries(waiting);
    }
    if (!Object.keys(kept).length) delete frame[kind];
    else if (kind === "parallel")
      frame.parallel = Object.fromEntries(
        Object.entries(kept).map(([k, pending]) => [
          k,
          { remaining: [], pending },
        ]),
      );
    else
      frame.fanout = Object.fromEntries(
        Object.entries(kept).map(([k, pending]) => [
          k,
          { count: 0n, started: [], failure: null, running: false, pending },
        ]),
      );
  }
}

/** The waiting calls of a frame's parallel block or parallel for. */
function pendingOf(
  f: Frame,
  kind: "parallel" | "fanout",
  key: string,
): Record<string, PendingCall> {
  return (
    (kind === "parallel"
      ? f.parallel?.[key]?.pending
      : f.fanout?.[key]?.pending) ?? {}
  );
}

/** A frame starts its cancellation cleanup (`stopping`: an iteration of a
 * parallel for stopped after another failed). */
export function cancelFrame(
  plan: FlowProgram,
  frame: Frame,
  stopping: boolean,
) {
  frame.cancelling = true;
  if (stopping) frame.stopping = true;
  delete frame.pending;
  // Branch blocks stop with the flow; its handler sees its own locals.
  const threads = frame.threads && Object.values(frame.threads)[0];
  if (threads) frame.env = threads.outer;
  delete frame.threads;
  frame.pc = plan.programs.get(frame.flow)!.cancel ?? 0;
}
