// SPDX-License-Identifier: MIT
// The branch blocks of a parallel block, run as threads of one frame: each
// keeps its own next instruction and locals, and every order in which their
// steps can interleave is explored. Channels are what they share.
import { callable } from "../semantic/core.js";
import { nodeKey } from "../language/ast.js";
import {
  FlowUnsupported,
  type FlowEdge,
  type FlowProgram,
  type FlowState,
  type Frame,
  type Instruction,
} from "./flow-program.js";
import { clone, fail } from "./flow-state.js";
import { EvaluationViolation, type Environment } from "./values.js";
import { localStep } from "./flow-local.js";

type Step = (plan: FlowProgram, state: FlowState) => FlowEdge[];

/** The block whose branches run in the top frame, if any. */
const running = (frame: Frame) => {
  const key = frame.threads && Object.keys(frame.threads)[0];
  return key === undefined ? undefined : { key, block: frame.threads![key]! };
};

/**
 * Starts the branch blocks of the parallel block at the top frame's
 * instruction: each from its own entry, with its own copy of the locals.
 */
export function startThreads(plan: FlowProgram, state: FlowState): FlowEdge[] {
  const next = clone(state),
    frame = next.frames.at(-1)!,
    instruction = plan.programs.get(frame.flow)!.code[frame.pc]!;
  frame.threads = {
    [String(frame.pc)]: {
      pcs: [...instruction.branches!],
      envs: instruction.branches!.map(() => ({ ...frame.env })),
      active: null,
      outer: frame.env,
    },
  };
  return [
    { state: next, operation: "parallel start", span: instruction.stmt!.span },
  ];
}

/**
 * The steps of a frame running branch blocks: one instruction of any branch
 * that can go on (not waiting to send on a full channel or to receive from
 * an empty, open one), or the join once every branch has ended. A branch
 * that called a flow goes on when the call returns. None when every branch
 * left waits: the branches deadlock. Undefined for a frame without them.
 */
export function threadSteps(
  plan: FlowProgram,
  state: FlowState,
  step: Step,
): FlowEdge[] | undefined {
  const top = state.frames.at(-1)!,
    found = running(top);
  if (!found) return undefined;
  let current = state;
  if (found.block.active !== null) {
    // A branch's call returned: its step ends here.
    current = clone(state);
    settle(current.frames.at(-1)!, found.key);
  }
  const frame = current.frames.at(-1)!,
    block = frame.threads![found.key]!,
    join = Number(found.key),
    code = plan.programs.get(frame.flow)!.code,
    instruction = code[join]!;
  if (block.pcs.every((pc) => pc === join)) {
    const next = clone(current),
      done = next.frames.at(-1)!;
    // The branches' own channels end with them.
    for (const env of block.envs)
      for (const [name, key] of Object.entries(env))
        if (typeof key === "string" && block.outer[name] !== key)
          delete done.channels?.[key];
    delete done.threads;
    done.pc = instruction.next;
    return [
      { state: next, operation: "parallel join", span: instruction.stmt!.span },
    ];
  }
  // A branch whose next step touches only its own state takes it alone:
  // it commutes with every other branch's step (flow-local.ts).
  const edges: FlowEdge[] = [];
  /** Steps branch `i`; false when an evaluation error failed its step. */
  const stepBranch = (i: number): boolean => {
    const pc = block.pcs[i]!;
    if (pc === join || waiting(plan, frame, code[pc]!, block.envs[i]!))
      return true;
    const at = clone(current),
      f = at.frames.at(-1)!,
      b = f.threads![found.key]!;
    b.active = i;
    f.pc = b.pcs[i]!;
    f.env = b.envs[i]!;
    let stepped: FlowEdge[];
    try {
      stepped = step(plan, at);
    } catch (error) {
      // An evaluation error fails this branch's step only: the others'
      // steps, and the violations they reach, are still explored.
      if (!(error instanceof EvaluationViolation)) throw error;
      fail(at, error.code, error.message, error.span);
      edges.push({ state: at, operation: error.code, span: error.span });
      return false;
    }
    for (const edge of stepped) {
      const s = edge.state;
      // The step stayed in this frame: the branch's turn ends with it. A
      // flow it called runs first, and its step ends when that returns.
      if (s.status === "running" && s.frames.length === current.frames.length)
        settle(s.frames.at(-1)!, found.key);
      edges.push(edge);
    }
    return true;
  };
  // The first local step that can be taken is taken alone. One that fails
  // gives its failure and ends only its branch: the next branch's local
  // step is tried, and only when none goes on do the rest interleave.
  const failed = new Set<number>();
  for (const [i, pc] of block.pcs.entries()) {
    if (pc === join || !localStep(plan, code[pc]!)) continue;
    if (stepBranch(i)) return edges;
    failed.add(i);
  }
  for (const i of block.pcs.keys()) if (!failed.has(i)) stepBranch(i);
  return edges;
}

/** Ends the active branch's turn: its place and locals are kept, and the
 * frame is back at the join with the locals from before the block. */
function settle(frame: Frame, key: string) {
  const block = frame.threads![key]!,
    i = block.active!;
  block.pcs[i] = frame.pc;
  block.envs[i] = frame.env;
  block.active = null;
  frame.pc = Number(key);
  frame.env = block.outer;
}

/** The table key of the channel a local names: the key its `let`
 * recorded among the locals. Branches run in one frame and share its
 * channel table, so two branches' channels of one name stay apart. */
export function channelKey(env: Environment, name: string): string {
  const key = env[name];
  return typeof key === "string" ? key : name;
}

/** A new channel's table key: the one its name already holds in these
 * locals (declared again, as in a loop: the channel is made afresh), else
 * its name, or its name with a number when another branch's channel has it. */
export function newChannelKey(frame: Frame, name: string): string {
  const held = frame.env[name];
  if (typeof held === "string" && frame.channels?.[held]) return held;
  let key = name;
  for (let n = 2; frame.channels?.[key]; n++) key = `${name}#${n}`;
  return key;
}

/** Whether a channel operation can go on now: a receive when a value is
 * queued or the channel is closed, a send when there is room or the
 * channel is closed (a send after close is a violation, not a wait). */
export function channelReady(
  frame: Frame,
  op: "recv" | "send",
  name: string,
  env: Environment = frame.env,
): boolean {
  const channel = frame.channels?.[channelKey(env, name)];
  if (!channel) return true;
  return op === "recv"
    ? channel.items.length > 0 || channel.closed
    : channel.items.length < channel.capacity || channel.closed;
}

/** Whether a branch at `instruction` must wait: a send on a full channel, or
 * a receive on an empty channel not closed. A protocol call inside a branch
 * block is not explored yet. */
function waiting(
  plan: FlowProgram,
  frame: Frame,
  instruction: Instruction,
  env: Environment,
): boolean {
  const stmt = instruction.stmt;
  // A send on a closed channel goes on, as a send-after-close violation.
  if (instruction.op === "statement" && stmt?.kind === "send")
    return !channelReady(frame, "send", stmt.channel, env);
  if (instruction.op === "recv-test" && stmt?.kind === "for") {
    const name = stmt.count.kind === "name" ? stmt.count.name : "";
    const channel = frame.channels?.[channelKey(env, name)];
    return !!channel && !channel.items.length && !channel.closed;
  }
  if (instruction.op === "statement" && stmt?.kind === "recv")
    return !channelReady(frame, "recv", stmt.channel, env);
  if (instruction.op === "select" && stmt?.kind === "select")
    return !stmt.arms.some((arm) =>
      channelReady(frame, arm.op, arm.channel, env),
    );
  if (instruction.op === "statement" && stmt?.kind === "invoke") {
    const target = plan.ir.info.get(nodeKey(stmt.span))?.target,
      d = target ? plan.ir.symbols.get(target) : undefined;
    if (d && callable(d) && d.meta.protocol)
      throw new FlowUnsupported(
        `${d.name} is linked to a protocol machine and is called in a branch block; only a call written directly in a parallel block interleaves with the machine yet`,
      );
  }
  return false;
}
