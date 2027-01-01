// SPDX-License-Identifier: MIT
// One ordinary execution step of the top flow frame.
import { promisesInRun } from "../reporting/promises.js";
import { flowStateLimit } from "./flow-scope.js";
import type { Expr } from "../language/ast.js";
import { declaredResultBound, nodeKey, wildcard } from "../language/ast.js";
import {
  callable,
  ownedResource,
  resourceResult,
  variants,
} from "../semantic/core.js";
import {
  argumentBoundError,
  expressionValue,
  outOfRange,
  type Value,
} from "./values.js";
import {
  FlowUnsupported,
  unrunStatements,
  type FlowEdge,
  type FlowProgram,
  type FlowState,
  type Frame,
} from "./flow-program.js";
import { domain, someImplementation } from "./flow-domain.js";
import {
  channelKey,
  channelReady,
  newChannelKey,
  startThreads,
  threadSteps,
} from "./flow-threads.js";
import {
  applyProtocolEvent,
  clone,
  fail,
  materialize,
  resourceIds,
  returned,
} from "./flow-state.js";
import {
  abandon,
  answers,
  cancelFrame,
  cancelParked,
  handOver,
  outcomeName,
  park,
  parkingFrame,
  parkWaiting,
  submittable,
  receive,
  settleTaken,
  unpark,
} from "./flow-protocol.js";
export function ordinarySuccessors(
  plan: FlowProgram,
  state: FlowState,
): FlowEdge[] {
  if (state.status !== "running") return [];
  return (
    threadSteps(plan, state, ordinaryStep) ??
    parkWaiting(plan, state) ??
    ordinaryStep(plan, state)
  );
}
/** The name that a call has given a value to. */
function given({ flow, threads }: Frame, name: string | null) {
  if (name === null) return {};
  const branch = Object.values(threads ?? {})[0]?.active ?? undefined;
  return {
    gives: { flow, name, ...(branch !== undefined && { branch }) },
  };
}
/** One step of the top frame's own next instruction. */
function ordinaryStep(plan: FlowProgram, state: FlowState): FlowEdge[] {
  if (state.status !== "running") return [];
  const f = state.frames.at(-1)!,
    program = plan.programs.get(f.flow)!,
    instruction = program.code[f.pc]!,
    stmt = instruction.stmt,
    span = stmt?.span ?? program.flow.span;
  const next = clone(state),
    frame = next.frames.at(-1)!;
  const value = (e: Expr) => expressionValue(plan.ir, e, frame.env);
  const edge = (
    s: FlowState,
    operation: string = stmt?.kind ?? "return",
    went?: string,
  ): FlowEdge => ({ state: s, operation, span, ...(went && { went }) });
  if (frame.pending) {
    const pending = frame.pending;
    // Outcome guards and values read the machine state and the call's arguments.
    return answers(plan, state, pending).map(({ d, output, span }) => {
      const response = clone(state),
        current = response.frames.at(-1)!;
      delete current.pending;
      receive(plan, response, current, pending, d, output);
      current.pc = instruction.next;
      return {
        state: response,
        kind: "answered",
        operation: d.name + " response",
        span,
        ...given(current, pending.binding),
      };
    });
  }
  // A cancelled frame first cancels the branches it has parked.
  if (frame.cancelling) {
    const parked = cancelParked(plan, state);
    if (parked.length) return parked;
  }
  if (instruction.op === "end") {
    returned(plan, next, null);
    return [edge(next)];
  }
  if (!stmt) throw new FlowUnsupported("Missing flow instruction");
  if (unrunStatements.has(stmt.kind))
    throw new FlowUnsupported(
      `Flow execution does not yet support ${stmt.kind}`,
    );
  if (instruction.op === "for-enter" && stmt.kind === "for") {
    // A cancellation handler's loop over a collection the flow had not yet
    // acquired settles nothing, as its transitions of an unacquired
    // resource do.
    const unacquired =
      frame.cancelling &&
      stmt.count.kind === "name" &&
      !Object.hasOwn(frame.env, stmt.count.name);
    const values = unacquired ? [] : value(stmt.count);
    if (typeof values !== "bigint" && !Array.isArray(values))
      throw new FlowUnsupported("Invalid loop cardinality");
    frame.loops[String(instruction.loop)] = { index: 0n, values };
    frame.pc = instruction.next;
    return [edge(next, "for", "begins")];
  }
  if (instruction.op === "for-test" && stmt.kind === "for") {
    const loop = frame.loops[String(instruction.loop)]!,
      length =
        typeof loop.values === "bigint"
          ? loop.values
          : BigInt(loop.values.length);
    const isOver = loop.index >= length;
    if (!isOver) {
      frame.env[stmt.name] =
        typeof loop.values === "bigint"
          ? loop.index
          : loop.values[Number(loop.index)]!;
      frame.pc = instruction.yes!;
    } else frame.pc = instruction.next;
    return [edge(next, "for", isOver ? "ends" : `round ${loop.index + 1n}`)];
  }
  if (instruction.op === "select" && stmt.kind === "select") {
    // The scheduler runs this only when an arm can go on: each arm that
    // can is one step, so every choice is explored.
    return stmt.arms.flatMap((arm, i) => {
      if (!channelReady(frame, arm.op, arm.channel)) return [];
      const chosen = clone(next),
        at = chosen.frames.at(-1)!;
      const channel = at.channels?.[channelKey(at.env, arm.channel)];
      if (!channel) throw new FlowUnsupported("Unknown channel " + arm.channel);
      if (arm.op === "recv") at.env[arm.name] = received(channel);
      else if (channel.closed) {
        fail(
          chosen,
          "channel",
          `Send on ${arm.channel} after it was closed`,
          arm.span,
        );
        return [edge(chosen, "select send")];
      } else channel.items.push(expressionValue(plan.ir, arm.value, at.env));
      at.pc = instruction.choices![i]!;
      return [edge(chosen, `select ${arm.op} ${arm.channel}`)];
    });
  }
  if (instruction.op === "recv-test" && stmt.kind === "for") {
    // The scheduler runs this only when a value is queued or the channel
    // is closed: the next value, or the end of the loop once drained.
    const channel =
      stmt.count.kind === "name"
        ? frame.channels?.[channelKey(frame.env, stmt.count.name)]
        : undefined;
    if (!channel) throw new FlowUnsupported("Receive from an unknown channel");
    const isDrained = !channel.items.length;
    if (!isDrained) {
      frame.env[stmt.name] = channel.items.shift()!;
      frame.pc = instruction.yes!;
    } else frame.pc = instruction.next;
    return [edge(next, "receive", isDrained ? "ends" : "the next value")];
  }
  if (instruction.op === "for-next") {
    const round = ++frame.loops[String(instruction.loop)]!.index;
    frame.pc = instruction.next;
    return [edge(next, "for", `round ${round} is over`)];
  }
  if (instruction.op === "parallel" && stmt.kind === "parallel" && stmt.each) {
    const key = String(f.pc),
      call = stmt.body[0]!,
      binding = call.kind === "invoke" ? call.binding : null;
    let run = frame.fanout?.[key];
    if (!run) {
      // The list (or count) is read once, before any call starts. A count
      // stays a range: its elements are the indices 0..count-1.
      const source = value(stmt.each.count);
      if (typeof source !== "bigint" && !Array.isArray(source))
        throw new FlowUnsupported("Invalid parallel for list");
      run = {
        ...(Array.isArray(source)
          ? { items: source, count: BigInt(source.length) }
          : { count: source }),
        started: [],
        failure: null,
        running: false,
      };
    } else if (run.running) {
      // A call just finished, or was stopped (no outcome bound).
      const outcome = binding ? frame.env[binding] : undefined;
      if (
        !run.failure &&
        outcome &&
        typeof outcome === "object" &&
        "tag" in outcome &&
        outcome.tag !== "Ok"
      )
        run.failure = outcome;
      run.running = false;
      delete run.current;
      delete frame.stopChild;
    }
    const waiting = run.count - BigInt(run.started.length),
      pending = Object.entries(run.pending ?? {});
    if (waiting === 0n && !pending.length) {
      if (frame.fanout) {
        delete frame.fanout[key];
        if (!Object.keys(frame.fanout).length) delete frame.fanout;
      }
      if (binding) {
        // A Result call joins to Ok or the first error; a Unit call to
        // unit, as its binding is typed.
        const type = plan.ir.info.get(nodeKey(call.span))?.type;
        frame.env[binding] =
          run.failure ??
          (type && variants(plan.ir, type).size
            ? { tag: "Ok", value: null }
            : null);
      }
      frame.pc = instruction.next;
      return [edge(next, "parallel join", "ends")];
    }
    // Every waiting call may start next, each a state of its own: more
    // than the state budget can never be explored, so stop before
    // building them.
    const budget = BigInt(flowStateLimit(plan.scope));
    if (waiting > budget)
      throw new FlowUnsupported(
        `parallel for over ${run.count} elements: exploring every order needs more than maxStates=${budget} states; no truncated check was performed`,
      );
    const settled = run,
      started = new Set(settled.started);
    const choices: FlowEdge[] = [];
    // A protocol call starts with its submit: while the machine does not
    // allow it, no element is offered to start (one waits for its events).
    const target = plan.ir.info.get(nodeKey(call.span))?.target,
      callee = target ? plan.ir.symbols.get(target) : undefined,
      protocol = callee && callable(callee) ? callee.meta.protocol : undefined;
    let submittable = true;
    if (callee && protocol) {
      const machineId = plan.operationProtocols.get(callee.id)!,
        event = plan.protocols
          .get(machineId)!
          .machine.events.find((e) => e.name === protocol.submit)!;
      submittable =
        expressionValue(plan.ir, event.guard, state.protocols[machineId]!) ===
        true;
    }
    for (let i = 0n; i < settled.count; i++) {
      if (started.has(i)) continue;
      const start = (stopped: boolean) => {
        const branch = clone(next),
          current = branch.frames.at(-1)!;
        (current.fanout ??= {})[key] = {
          ...settled,
          started: [...settled.started, i].sort((a, b) =>
            a < b ? -1 : a > b ? 1 : 0,
          ),
          running: !stopped,
          ...(stopped ? {} : { current: String(i) }),
        };
        if (stopped) {
          current.pc = f.pc;
          return edge(branch, "parallel skip", "not started");
        }
        current.env[stmt.each!.name] = settled.items
          ? settled.items[Number(i)]!
          : i;
        if (binding) delete current.env[binding];
        // After a failure, the others are cancelled: a call still to run
        // may be stopped at any point.
        if (settled.failure) current.stopChild = true;
        current.pc = instruction.branches![0]!;
        return edge(branch, "parallel branch", "starts one");
      };
      if (submittable) choices.push(start(false));
      if (settled.failure) choices.push(start(true));
    }
    // Each submitted call may be answered with any outcome its guards
    // allow; after a failure it may also be abandoned (its group is
    // cancelled), like a stopped call.
    for (const [j, p] of pending) {
      if (p.op === undefined) {
        // An element parked while its own block waits: back on top, it
        // takes one step (an answer to one of its block's calls).
        const resumed = clone(next),
          record = resumed.frames.at(-1)!.fanout![key]!,
          call = record.pending![j]!;
        delete record.pending![j];
        record.running = true;
        record.current = j;
        unpark(resumed, call);
        choices.push(...ordinaryStep(plan, resumed));
      }
      for (const { d, output, span } of p.op === undefined
        ? []
        : answers(plan, state, p)) {
        const response = clone(next),
          record = response.frames.at(-1)!.fanout![key]!,
          call = record.pending![j]!;
        delete record.pending![j];
        if (call.frames) {
          // A parked element goes on with its answer; its own flow's
          // return is its outcome.
          record.running = true;
          record.current = j;
          receive(plan, response, unpark(response, call), call, d, output);
        } else {
          receive(plan, response, response.frames.at(-1)!, call, d, output);
          if (
            !record.failure &&
            output &&
            typeof output === "object" &&
            "tag" in output &&
            output.tag !== "Ok"
          )
            record.failure = output;
        }
        choices.push({
          state: response,
          kind: "answered",
          operation: d.name + " response",
          span,
        });
      }
      if (settled.failure) {
        const abandoned = clone(next),
          record = abandoned.frames.at(-1)!.fanout![key]!,
          call = record.pending![j]!;
        delete record.pending![j];
        abandon(plan, abandoned, call);
        // A parked element is stopped as a running one is: its own
        // cancellation cleanup runs.
        if (call.frames) {
          record.running = true;
          record.current = j;
          cancelFrame(plan, unpark(abandoned, call), true);
        }
        choices.push({
          ...edge(abandoned, "parallel stop"),
          kind: "stopped",
        });
      }
    }
    return choices;
  }
  if (
    instruction.op === "parallel" &&
    stmt.kind === "parallel" &&
    stmt.body.some((b) => b.kind === "branch")
  )
    return startThreads(plan, state);
  if (instruction.op === "parallel" && stmt.kind === "parallel") {
    // Branches share no mutable state other than protocol machines
    // (ownership allows only read borrows in common), so a branch without a
    // protocol call runs whole, in every order. A branch's protocol call
    // takes its submit and its response as separate steps, interleaved with
    // the other branches and the machine's own events.
    const key = String(f.pc),
      block = frame.parallel?.[key] ?? {
        remaining: instruction.branches!.map((_, i) => i),
        pending: {},
      };
    if (!block.remaining.length && !Object.keys(block.pending).length) {
      if (frame.parallel) {
        delete frame.parallel[key];
        if (!Object.keys(frame.parallel).length) delete frame.parallel;
      }
      frame.pc = instruction.next;
      return [edge(next, "parallel join", "ends")];
    }
    const edges: FlowEdge[] = [];
    for (const i of block.remaining) {
      // A submit that is not possible now waits; the branch is not chosen.
      if (!submittable(plan, state, stmt.body[i]!)) continue;
      const branch = clone(next),
        current = branch.frames.at(-1)!;
      (current.parallel ??= {})[key] = {
        remaining: block.remaining.filter((j) => j !== i),
        pending: { ...block.pending },
        running: i,
      };
      current.pc = instruction.branches![i]!;
      edges.push(edge(branch, "parallel branch", "starts one"));
    }
    for (const [i, call] of Object.entries(block.pending)) {
      if (call.op === undefined) {
        // A branch parked while its own block waits: back on top, it takes
        // one step (an answer to one of its block's calls).
        const resumed = clone(next),
          current = resumed.frames.at(-1)!,
          answered = (current.parallel ??= {})[key] ?? {
            remaining: block.remaining,
            pending: { ...block.pending },
          };
        current.parallel[key] = answered;
        delete answered.pending[i];
        answered.running = Number(i);
        unpark(resumed, call);
        edges.push(...ordinaryStep(plan, resumed));
        continue;
      }
      for (const { d, output, span } of answers(plan, state, call)) {
        const response = clone(next),
          current = response.frames.at(-1)!,
          answered = (current.parallel ??= {})[key] ?? {
            remaining: block.remaining,
            pending: { ...block.pending },
          };
        current.parallel[key] = answered;
        delete answered.pending[i];
        // A parked branch goes on with its answer; a direct call's answer
        // is the block's.
        if (call.frames) {
          answered.running = Number(i);
          receive(plan, response, unpark(response, call), call, d, output);
        } else receive(plan, response, current, call, d, output);
        edges.push({
          state: response,
          kind: "answered",
          operation: d.name + " response",
          span,
        });
      }
    }
    return edges;
  }

  if (instruction.op === "while-enter" && stmt.kind === "while") {
    const bound = stmt.bound ? value(stmt.bound) : null;
    if (typeof bound !== "bigint")
      throw new FlowUnsupported("While bound must be Nat");
    frame.loops[String(instruction.loop)] = { index: 0n, values: bound };
    frame.pc = instruction.next;
    return [edge(next, "while", "begins")];
  }
  if (instruction.op === "while-test" && stmt.kind === "while") {
    const goesOn = value(stmt.test) === true;
    if (!goesOn) frame.pc = instruction.next;
    else {
      const loop = frame.loops[String(instruction.loop)],
        bound = loop?.values as bigint | undefined;
      if (loop && bound !== undefined && loop.index >= bound)
        fail(
          next,
          "assertion",
          `While loop needs more than its bound of ${bound} iterations`,
          stmt.span,
        );
      else {
        if (loop) loop.index++;
        frame.pc = instruction.yes!;
      }
    }
    return [edge(next, "while", goesOn ? "yes" : "no")];
  }
  if (instruction.op === "retry-enter" && stmt.kind === "retry") {
    const count = value(stmt.count);
    if (typeof count !== "bigint")
      throw new FlowUnsupported("Retry bound must be Nat");
    frame.loops[String(instruction.loop)] = { index: 1n, values: count };
    frame.pc = count === 0n ? instruction.no! : instruction.next;
    return [edge(next, "retry", count === 0n ? "no attempt" : "attempt 1")];
  }
  if (instruction.op === "retry-test" && stmt.kind === "retry") {
    const loop = frame.loops[String(instruction.loop)]!;
    if (
      frame.lastTag === stmt.outcome &&
      loop.index < (loop.values as bigint)
    ) {
      // With `within`, time may run out before any later attempt, so the
      // retry may also stop here (time is not part of the flow state).
      const stopped = stmt.within ? clone(next) : null;
      if (stopped) stopped.frames.at(-1)!.pc = instruction.next;
      loop.index++;
      frame.pc = instruction.yes!;
      return [
        edge(next, "retry", `attempt ${loop.index}`),
        ...(stopped
          ? [edge(stopped, "retry time limit", "no time for another attempt")]
          : []),
      ];
    } else frame.pc = instruction.next;
    return [edge(next, "retry", "no other attempt")];
  }
  frame.pc = instruction.next;
  switch (stmt.kind) {
    case "let":
      if (plan.ir.info.get(nodeKey(stmt.expr.span))?.type.kind === "channel") {
        // `channel(n)`: a new, empty queue of capacity n.
        const capacity =
          stmt.expr.kind === "call" &&
          stmt.expr.args[0]?.expr.kind === "literal" &&
          typeof stmt.expr.args[0].expr.value === "bigint"
            ? Number(stmt.expr.args[0].expr.value)
            : 0;
        if (capacity < 1) throw new FlowUnsupported("Invalid channel capacity");
        // Recorded among the locals: a branch's channel is its own.
        const key = newChannelKey(frame, stmt.name);
        frame.env[stmt.name] = key;
        // A branch's channel is the block's to remove at its join.
        const block = frame.threads && Object.values(frame.threads)[0];
        if (block && block.active !== null && !block.channels?.includes(key))
          (block.channels ??= []).push(key);
        (frame.channels ??= {})[key] = {
          items: [],
          capacity,
          closed: false,
        };
        return [edge(next, "channel")];
      }
      frame.env[stmt.name] = value(stmt.expr);
      // A typed let's conversion to a ranged type fails when it does not fit.
      if (stmt.type) {
        const type = plan.ir.types.get(nodeKey(stmt.type.span));
        if (type?.kind === "primitive" && type.range)
          outOfRange(
            frame.env[stmt.name]!,
            type.range,
            `The value converted to ${type.range.name}`,
            stmt.span,
          );
      }
      break;
    case "assign":
      frame.env[stmt.name] = value(stmt.expr);
      break;
    case "recv": {
      // Run only when a value is queued or the channel is closed.
      const channel = frame.channels?.[channelKey(frame.env, stmt.channel)];
      if (!channel)
        throw new FlowUnsupported("Unknown channel " + stmt.channel);
      frame.env[stmt.name] = received(channel);
      break;
    }
    case "send":
    case "close": {
      const channel = frame.channels?.[channelKey(frame.env, stmt.channel)];
      if (!channel)
        throw new FlowUnsupported("Unknown channel " + stmt.channel);
      if (channel.closed)
        fail(
          next,
          "channel",
          stmt.kind === "send"
            ? `Send on ${stmt.channel} after it was closed`
            : `${stmt.channel} is closed twice`,
          stmt.span,
        );
      else if (stmt.kind === "send") channel.items.push(value(stmt.value));
      else channel.closed = true;
      return [edge(next, stmt.kind)];
    }
    case "try": {
      const outcome = value(stmt.expr);
      if (
        !outcome ||
        typeof outcome !== "object" ||
        Array.isArray(outcome) ||
        !("tag" in outcome)
      )
        throw new FlowUnsupported("? requires a tagged value");
      if (outcome.tag === "Ok") frame.env[stmt.name] = outcome.value;
      else returned(plan, next, outcome);
      break;
    }
    case "own": {
      const resource = ownedResource(plan.ir, stmt);
      if (!resource) throw new FlowUnsupported("Unknown resource");
      frame.env[stmt.name] = materialize(
        plan,
        next,
        { resource: "@new:" + resource.id },
        frame.owner,
      );
      break;
    }
    case "transition": {
      const ref = frame.env[stmt.name];
      if (!ref && frame.cancelling) break;
      if (
        !ref ||
        typeof ref !== "object" ||
        Array.isArray(ref) ||
        !("resource" in ref)
      )
        throw new FlowUnsupported("Invalid resource reference");
      const resource = next.resources[ref.resource],
        type = resource ? plan.ir.symbols.get(resource.type) : undefined;
      if (!resource || type?.kind !== "resource")
        throw new FlowUnsupported("Unknown resource state");
      // Cancellation handler transitions are conditional on acquisition and
      // caller ownership (docs/support.md), matching the ownership analysis.
      if (frame.cancelling && resource.owner !== frame.owner) break;
      if (
        resource.owner !== frame.owner ||
        !type.transitions.some(
          (t) => t.from === resource.state && t.to === stmt.state,
        )
      ) {
        fail(
          next,
          "resource",
          "Invalid ownership or lifecycle transition",
          stmt.span,
        );
        break;
      }
      resource.state = stmt.state;
      break;
    }
    case "assert":
      if (value(stmt.expr) !== true)
        fail(next, "assertion", "Source assertion failed", stmt.span);
      break;
    case "if": {
      const holds = value(stmt.test) === true;
      frame.pc = holds ? instruction.yes! : instruction.no!;
      return [edge(next, "if", holds ? "yes" : "no")];
    }
    case "match": {
      const outcome = value(stmt.expr);
      if (
        !outcome ||
        typeof outcome !== "object" ||
        Array.isArray(outcome) ||
        !("tag" in outcome)
      )
        throw new FlowUnsupported("Match requires a tagged value");
      const arm =
        instruction.arms?.[outcome.tag] ?? instruction.arms?.[wildcard];
      if (!arm)
        throw new FlowUnsupported("Unhandled runtime outcome " + outcome.tag);
      if (arm.binding) frame.env[arm.binding] = outcome.value;
      frame.pc = arm.target;
      return [edge(next, "match", outcome.tag)];
    }
    case "return":
    case "propagate":
      returned(plan, next, value(stmt.expr));
      break;
    case "invoke": {
      const id = plan.ir.info.get(nodeKey(stmt.span))?.target,
        d = id ? plan.ir.symbols.get(id) : undefined;
      if (!d || !callable(d)) throw new FlowUnsupported("Unknown callee");
      if (
        frame.cancelling &&
        stmt.args.some(
          (a, i) =>
            a.expr.kind === "name" &&
            !Object.hasOwn(frame.env, a.expr.name) &&
            d.params[i] &&
            resourceResult(
              plan.ir,
              plan.ir.types.get(nodeKey(d.params[i].type.span)),
            ),
        )
      )
        return [edge(next, d.name)];
      const args = stmt.args.map((a) => value(a.expr)),
        env = Object.fromEntries(d.params.map((p, i) => [p.name, args[i]!]));
      // A shared interface default sees its receiver as `self`.
      const container = d.member ? plan.ir.symbols.get(d.member.of) : null;
      if (container?.kind === "interface")
        env.self = (frame.env[stmt.name.slice(0, stmt.name.indexOf("."))] ??
          someImplementation(container.name)) as (typeof env)[string];
      const boundError = argumentBoundError(plan.ir, d, stmt.args, env);
      if (boundError) {
        fail(next, "precondition", boundError, stmt.span);
        return [edge(next, d.name)];
      }
      for (const pre of d.meta.requires)
        if (expressionValue(plan.ir, pre, env) !== true) {
          fail(next, "precondition", "Call precondition failed", stmt.span);
          next.error!.condition = pre.span;
          return [edge(next, d.name)];
        }
      if (d.kind === "op" && !plan.takes.has(d.id))
        plan.takes.set(d.id, promisesInRun(plan.ir, d));
      if (d.meta.protocol) {
        // A branch of a parallel block (this call returns to the block)
        // leaves its call pending in the block, so other branches go on.
        // So does the call of a parallel for, one per element. A call inside
        // a flow that a branch runs parks the branch's frames with it.
        const join = program.code[instruction.next],
          branch =
            join?.op === "parallel" &&
            join.stmt?.kind === "parallel" &&
            join.branches?.includes(f.pc)
              ? join
              : null,
          parking = branch ? -1 : parkingFrame(plan, next.frames);
        const machineId = plan.operationProtocols.get(d.id)!,
          machine = plan.protocols.get(machineId)!.machine;
        const event = machine.events.find(
          (e) => e.name === d.meta.protocol!.submit,
        )!;
        const machineEnv = state.protocols[machineId]!;
        if (expressionValue(plan.ir, event.guard, machineEnv) !== true)
          return [];
        const call = { op: d.id, binding: stmt.binding, args: env };
        handOver(next, d, env);
        if (branch?.stmt?.kind === "parallel" && branch.stmt.each) {
          const record = frame.fanout![String(instruction.next)]!;
          (record.pending ??= {})[record.current!] = { ...call, binding: null };
          record.running = false;
          delete record.current;
          delete frame.stopChild;
          frame.pc = instruction.next;
        } else if (branch) {
          const block = frame.parallel![String(instruction.next)]!;
          block.pending[String(branch.branches!.indexOf(f.pc))] = call;
          delete block.running;
          frame.pc = instruction.next;
        } else if (parking >= 0) park(next, parking, call);
        else {
          frame.pc = f.pc;
          frame.pending = call;
        }
        applyProtocolEvent(plan, next, machine, event);
        return [edge(next, d.name + " submit")];
      }
      if (d.kind === "flow") {
        if (next.frames.length > 64)
          throw new FlowUnsupported("Call depth exceeds the supported bound");
        const child = plan.programs.get(d.id)!;
        const owner = next.nextOwner++;
        for (let i = 0; i < args.length; i++)
          if (d.params[i]?.mode === "take")
            for (const id of resourceIds(args[i]!)) {
              const r = next.resources[id];
              if (r) r.owner = owner;
            }
        const stoppable = !!(frame.stopChild || frame.stoppable);
        delete frame.stopChild;
        next.frames.push({
          owner,
          flow: d.id,
          pc: child.entry,
          env,
          binding: stmt.binding,
          lastTag: null,
          loops: {},
          cancelling: false,
          ...(stoppable ? { stoppable } : {}),
        });
        return [edge(next, d.name)];
      }
      if (d.kind === "rule") {
        const result = expressionValue(plan.ir, d.expr!, env);
        if (stmt.binding) frame.env[stmt.binding] = result;
        return [edge(next, d.name)];
      }
      // A generic operation's call records its instantiated result type.
      const resultType =
        plan.ir.info.get(nodeKey(stmt.span))?.type ??
        plan.ir.types.get(nodeKey(d.result.span))!;
      if (resourceResult(plan.ir, resultType) && !d.meta.creates)
        throw new FlowUnsupported(`${d.name} must declare creates result`);
      plan.assumptions.add(
        `Abstract outcomes/effects of ${d.id} are environment contracts${d.meta.atomic ? "; atomic boundary explicitly assumed in source" : ""}`,
      );
      if (d.meta.ensures.length)
        plan.assumptions.add(
          `Postconditions of ${d.id} are assumed; the external implementation is not verified`,
        );
      const outputs = domain(
        plan,
        resultType,
        d.name,
        declaredResultBound(d),
      ).filter((output) =>
        d.meta.ensures.every(
          (post) =>
            expressionValue(plan.ir, post, { ...env, result: output }) === true,
        ),
      );
      if (!outputs.length)
        throw new FlowUnsupported(
          `No feasible contract result for ${d.name} in selected scope`,
        );
      return outputs.map((output) => {
        const branch = clone(next),
          current = branch.frames.at(-1)!;
        settleTaken(branch, d, env, outcomeName(d, output));
        const returned = materialize(plan, branch, output, current.owner);
        if (stmt.binding) current.env[stmt.binding] = returned;
        current.lastTag =
          output &&
          typeof output === "object" &&
          !Array.isArray(output) &&
          "tag" in output
            ? output.tag
            : null;
        return { ...edge(branch, d.name), ...given(current, stmt.binding) };
      });
    }
    case "for":
    case "retry":
    case "while":
      throw new FlowUnsupported("Unexpected structured instruction");
  }
  return [edge(next)];
}

/** The next value of a channel that can be received from: `Some(value)`,
 * or `None` once it is closed and drained. */
function received(channel: { items: Value[]; closed: boolean }): Value {
  return channel.items.length
    ? { tag: "Some", value: channel.items.shift()! }
    : { tag: "None", value: null };
}
