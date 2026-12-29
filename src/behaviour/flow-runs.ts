// SPDX-License-Identifier: MIT
// A branch's call to a flow, taken as one step. While the called flow's
// frames are on top, the other branches of the block are held: only the
// frame running the block steps its branches (flow-threads.ts), and the call
// can touch only its own frames and resources, never another branch's
// locals or the block's channels. The states between the call and its end
// therefore differ from one another only in how far the call has run, and
// the graph would hold them again for every place the other branches are
// held at. The call's run is explored here instead, and only where it ends
// is given: back in the branch, finished or violated, or where it can take
// no step of its own (where the graph reports that it cannot complete). An
// end reached through a cancellation is a cancellation step, as the graph's
// completion check reads it.
//
// The run reads nothing of what is held: the other branches' places and
// locals, or the block's channels. It is explored once with those left out,
// and each end gets them back.
import { flowStateLimit } from "./flow-scope.js";
import { valueKey } from "./value-identity.js";
import {
  FlowUnsupported,
  type FlowEdge,
  type FlowProgram,
  type FlowState,
} from "./flow-program.js";
import { clone } from "./flow-state.js";

type Successors = (plan: FlowProgram, state: FlowState) => FlowEdge[];

/** `edges` from `state`, with each step into a branch's call replaced by
 * the ends of the call's run. */
export function callRuns(
  plan: FlowProgram,
  state: FlowState,
  edges: FlowEdge[],
  successors: Successors,
  stuck: (state: FlowState) => boolean,
): FlowEdge[] {
  if (state.status !== "running" || !state.frames.at(-1)!.threads) return edges;
  const depth = state.frames.length,
    runs = (plan.callRuns ??= new Map());
  return edges.flatMap((edge) => {
    if (edge.state.status !== "running" || edge.state.frames.length <= depth)
      return [edge];
    const held = heldOut(edge.state, depth),
      key = edge.operation + "\0" + valueKey(held.state);
    let ends = runs.get(key);
    if (ends === undefined) {
      ends = runEnds(
        plan,
        { ...edge, state: held.state },
        depth,
        successors,
        stuck,
      );
      // A call that parks (a protocol call waiting in an outer call-only
      // parallel block) takes the block's frame with it, out of reach of
      // `restore`: such a call is not summarised, but stepped as before.
      if (ends.some((end) => end.state.frames.length < depth)) ends = null;
      runs.set(key, ends);
    }
    return ends
      ? ends.map((end) => ({ ...end, state: held.restore(end.state) }))
      : [edge];
  });
}

/** `state` without what its branch call cannot read (the other branches'
 * places and locals, the block's channels), and how to give that back to a
 * state the run reaches. The frames below the block do not change while it
 * runs. */
function heldOut(state: FlowState, depth: number) {
  const out = clone(state),
    block = state.frames[depth - 1]!,
    key = Object.keys(block.threads!)[0]!,
    threads = block.threads![key]!,
    active = threads.active,
    outBlock = out.frames[depth - 1]!,
    outThreads = outBlock.threads![key]!;
  // Left in place, emptied: a state's key follows its fields' order.
  if (outBlock.channels) outBlock.channels = {};
  // In place: the active branch's locals are the frame's own (one object).
  outThreads.pcs.forEach((_, i) => {
    if (i === active) return;
    outThreads.pcs[i] = -1;
    outThreads.envs[i] = {};
  });
  const restore = (reached: FlowState): FlowState => {
    const s = clone(reached),
      f = s.frames[depth - 1];
    if (!f) return s;
    if (block.channels && f.channels)
      f.channels = structuredClone(block.channels);
    const t = f.threads?.[key];
    if (t)
      threads.pcs.forEach((pc, i) => {
        if (i === active) return;
        t.pcs[i] = pc;
        t.envs[i] = structuredClone(threads.envs[i]!);
      });
    return s;
  };
  return { state: out, restore };
}

const isCancelling = ({ kind }: FlowEdge) =>
  kind === "cancelled" || kind === "stopped";

/** Where the call entered by `entry` can end, each once per way of reaching
 * it: through a cancellation or not. */
function runEnds(
  plan: FlowProgram,
  entry: FlowEdge,
  depth: number,
  successors: Successors,
  stuck: (state: FlowState) => boolean,
): FlowEdge[] {
  const limit = flowStateLimit(plan.scope),
    seen = new Set<string>(),
    ends = new Map<string, FlowEdge>(),
    queue: [FlowState, boolean][] = [[entry.state, false]];
  const end = (state: FlowState, cancelled: boolean) => {
    const key = (cancelled ? "c" : "n") + valueKey(state);
    if (!ends.has(key))
      ends.set(key, {
        state,
        operation: cancelled ? "cancel" : entry.operation,
        ...(cancelled && { kind: "cancelled" as const }),
        span: entry.span,
      });
  };
  for (let i = 0; i < queue.length; i++) {
    const [state, cancelled] = queue[i]!;
    if (
      state.status !== "running" ||
      state.frames.length <= depth ||
      stuck(state)
    ) {
      end(state, cancelled);
      continue;
    }
    for (const edge of successors(plan, state)) {
      const through = cancelled || isCancelling(edge),
        key = (through ? "c" : "n") + valueKey(edge.state);
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > limit)
        throw new FlowUnsupported(
          `A call's run exceeds maxStates=${limit}; no truncated check was performed`,
        );
      queue.push([edge.state, through]);
    }
  }
  return [...ends.values()];
}
