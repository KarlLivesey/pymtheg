// SPDX-License-Identifier: MIT
/**
 * Eventually rules on the complete reachable graph of a machine. A rule
 * `eventually r after p = q` fails when some run reaches a p-state and then
 * never reaches a q-state. A run that stays out of q either stops in a state
 * with no enabled event (it then stays there for ever) or loops for ever.
 * Under the stated fairness a loop counts only when it is fair: every `fair`
 * event that is enabled in all of its states is taken in it (weak fairness).
 * Within one strongly connected component of the not-q graph a fair loop
 * exists exactly when the whole component is fair, so one test per
 * component decides the rule.
 */
import type { Machine } from "../language/ast.js";
import type { Span } from "../shared/identity.js";
import {
  evaluate,
  step,
  initial,
  type GeneratedModel,
  type State,
  type TraceState,
} from "./model.js";

export interface LivenessVerdict {
  property: string;
  verdict: "passed" | "violated" | "vacuous" | "incomplete";
  /** Present only after successful source replay. Includes the initial state. */
  trace?: TraceState[];
  /** The trace's last state repeats the state at this index: a loop. Absent
   * on a violation, the run stops in the last state. */
  loopsTo?: number;
}
export interface ReachableGraph {
  nodes: { values: State; event: number; parent: number }[];
  edges: { event: number; to: number }[][];
}
type Rule = NonNullable<Machine["liveness"]>[number];

/** Source event indexes of the `fair` events. */
function fairEvents(model: GeneratedModel): number[] {
  const fair = new Set(
    model.machine.events.filter((e) => e.fair).map((e) => e.name),
  );
  return model.events.filter((e) => fair.has(e.source)).map((e) => e.index);
}

export function livenessVerdicts(
  model: GeneratedModel,
  graph: ReachableGraph,
): LivenessVerdict[] {
  const fair = fairEvents(model);
  return (model.machine.liveness ?? []).map((rule) => {
    const found = counterexample(rule, graph, fair);
    if (found === "vacuous" || found === null)
      return {
        property: rule.name,
        verdict: found === null ? "passed" : "vacuous",
      };
    const check = replayLiveness(model, rule.name, found.trace, found.loopsTo);
    if (!check.valid) throw Error(`Witness replay failed: ${check.reason}`);
    return {
      property: rule.name,
      verdict: "violated",
      trace: found.trace,
      ...(found.loopsTo === undefined ? {} : { loopsTo: found.loopsTo }),
    };
  });
}

function counterexample(
  rule: Rule,
  graph: ReachableGraph,
  fair: number[],
): { trace: TraceState[]; loopsTo?: number } | "vacuous" | null {
  const { nodes, edges } = graph;
  const goal = nodes.map((n) => evaluate(rule.expr, n.values) === true);
  const triggers = rule.after
    ? nodes.flatMap((n, i) =>
        evaluate(rule.after!, n.values) === true ? [i] : [],
      )
    : [0];
  if (!triggers.length) return "vacuous";
  // Breadth-first through not-goal states from every trigger outside the goal.
  const parent = new Map<number, { from: number; event: number } | null>();
  const order: number[] = [];
  for (const t of triggers)
    if (!goal[t] && !parent.has(t)) {
      parent.set(t, null);
      order.push(t);
    }
  for (let head = 0; head < order.length; head++)
    for (const e of edges[order[head]!]!)
      if (!goal[e.to] && !parent.has(e.to)) {
        parent.set(e.to, { from: order[head]!, event: e.event });
        order.push(e.to);
      }
  /** Initial state to a trigger, then through not-goal states to `end`. */
  const prefix = (end: number): TraceState[] => {
    const tail: TraceState[] = [];
    let at = end;
    for (let p = parent.get(at); p; p = parent.get(at)) {
      tail.push({ values: nodes[at]!.values, event: p.event });
      at = p.from;
    }
    const head: TraceState[] = [];
    for (let i = at; i >= 0; i = nodes[i]!.parent)
      head.push({ values: nodes[i]!.values, event: nodes[i]!.event });
    return [...head.reverse(), ...tail.reverse()];
  };
  const stops = order.find((i) => !edges[i]!.length);
  if (stops !== undefined) return { trace: prefix(stops) };
  for (const component of components(order, edges, parent)) {
    const inside = new Set(component);
    const internal = component.flatMap((from) =>
      edges[from]!.filter((e) => inside.has(e.to)).map((e) => ({ from, ...e })),
    );
    if (!internal.length) continue;
    // Waypoints: a taken edge for each fair event taken inside, otherwise a
    // state where it is disabled; a component lacking either is unfair.
    const waypoints: { at: number; edge?: { event: number; to: number } }[] =
      [];
    let unfair = false;
    for (const f of fair) {
      const taken = internal.find((e) => e.event === f);
      const off = component.find((s) => !edges[s]!.some((e) => e.event === f));
      if (taken) waypoints.push({ at: taken.from, edge: taken });
      else if (off !== undefined) waypoints.push({ at: off });
      else unfair = true;
    }
    if (unfair) continue;
    // The component state reached first, for the shortest stem.
    const entry = order.find((i) => inside.has(i))!;
    const trace = prefix(entry),
      loopsTo = trace.length - 1;
    let at = entry;
    const walk = (to: number) => {
      for (const e of pathWithin(inside, edges, at, to))
        trace.push({ values: nodes[e.to]!.values, event: e.event });
      at = to;
    };
    for (const w of waypoints) {
      walk(w.at);
      if (w.edge) {
        trace.push({ values: nodes[w.edge.to]!.values, event: w.edge.event });
        at = w.edge.to;
      }
    }
    if (trace.length - 1 === loopsTo) {
      const e = internal.find((x) => x.from === at)!;
      trace.push({ values: nodes[e.to]!.values, event: e.event });
      at = e.to;
    }
    walk(entry);
    return { trace, loopsTo };
  }
  return null;
}

/** Shortest edge path from `from` to `to` inside one component. */
function pathWithin(
  inside: Set<number>,
  edges: ReachableGraph["edges"],
  from: number,
  to: number,
): { event: number; to: number }[] {
  const back = new Map<number, { from: number; event: number } | null>([
    [from, null],
  ]);
  const queue = [from];
  for (let head = 0; head < queue.length && !back.has(to); head++)
    for (const e of edges[queue[head]!]!)
      if (inside.has(e.to) && !back.has(e.to)) {
        back.set(e.to, { from: queue[head]!, event: e.event });
        queue.push(e.to);
      }
  const path: { event: number; to: number }[] = [];
  for (let at = to, p = back.get(at); p; at = p.from, p = back.get(at))
    path.push({ event: p.event, to: at });
  return path.reverse();
}

/** Strongly connected components of the subgraph on `nodes` (iterative Tarjan). */
function components(
  nodes: number[],
  edges: ReachableGraph["edges"],
  member: Map<number, unknown>,
): number[][] {
  const index = new Map<number, number>(),
    low = new Map<number, number>(),
    stack: number[] = [],
    onStack = new Set<number>(),
    out: number[][] = [];
  for (const root of nodes) {
    if (index.has(root)) continue;
    const work: { node: number; next: number }[] = [{ node: root, next: 0 }];
    index.set(root, index.size);
    low.set(root, index.get(root)!);
    stack.push(root);
    onStack.add(root);
    while (work.length) {
      const frame = work.at(-1)!;
      const next = edges[frame.node]!;
      if (frame.next < next.length) {
        const to = next[frame.next++]!.to;
        if (!member.has(to)) continue;
        if (!index.has(to)) {
          index.set(to, index.size);
          low.set(to, index.get(to)!);
          stack.push(to);
          onStack.add(to);
          work.push({ node: to, next: 0 });
        } else if (onStack.has(to))
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(to)!));
        continue;
      }
      work.pop();
      const caller = work.at(-1);
      if (caller)
        low.set(
          caller.node,
          Math.min(low.get(caller.node)!, low.get(frame.node)!),
        );
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: number[] = [];
        let n: number;
        do {
          n = stack.pop()!;
          onStack.delete(n);
          component.push(n);
        } while (n !== frame.node);
        out.push(component);
      }
    }
  }
  return out;
}

/**
 * Checks a liveness witness against the source machine alone: every step is
 * a source event, the rule's trigger holds and its goal then never holds, and
 * the run either stops in a state with no enabled event or loops fairly.
 */
export function replayLiveness(
  model: GeneratedModel,
  property: string,
  trace: TraceState[],
  loopsTo?: number,
): {
  valid: boolean;
  events: { operation: string; span: Span }[];
  reason: string | null;
} {
  const events: { operation: string; span: Span }[] = [];
  try {
    const m = model.machine,
      rule = m.liveness?.find((l) => l.name === property);
    if (!rule) throw Error(`Missing eventually rule ${property}`);
    const same = (a: State, b: State) =>
      model.variables.every((v) => a[v.source] === b[v.source]);
    if (!trace.length || trace[0]!.event !== -2)
      throw Error("Witness does not start in the initial state");
    if (!same(initial(m), trace[0]!.values))
      throw Error("Initial state mismatch");
    for (let i = 1; i < trace.length; i++) {
      const event = model.events.find((e) => e.index === trace[i]!.event);
      if (!event) throw Error("Invalid source event ID");
      if (!same(step(m, trace[i - 1]!.values, event.source), trace[i]!.values))
        throw Error("Source transition mismatch");
      events.push({ operation: event.source, span: event.span });
    }
    const holds = (e: Rule["expr"], s: State) => evaluate(e, s) === true;
    let first = trace.length;
    while (first > 0 && !holds(rule.expr, trace[first - 1]!.values)) first--;
    const triggered = rule.after
      ? trace.slice(first).some((t) => holds(rule.after!, t.values))
      : first === 0;
    if (first === trace.length || !triggered)
      throw Error("The goal is reached after the trigger");
    const last = trace.at(-1)!.values;
    const enabled = (s: State) =>
      m.events.filter((e) => evaluate(e.guard, s) === true).map((e) => e.name);
    if (loopsTo === undefined) {
      if (enabled(last).length)
        throw Error("The run ends where an event is still enabled");
    } else {
      if (
        !Number.isSafeInteger(loopsTo) ||
        loopsTo < 0 ||
        loopsTo >= trace.length - 1 ||
        !same(trace[loopsTo]!.values, last)
      )
        throw Error("The loop does not return to its start");
      const loop = trace.slice(loopsTo, -1),
        taken = new Set(events.slice(loopsTo).map((e) => e.operation));
      for (const e of m.events)
        if (
          e.fair &&
          !taken.has(e.name) &&
          loop.every((t) => enabled(t.values).includes(e.name))
        )
          throw Error(`The loop starves fair event ${e.name}`);
    }
    return { valid: true, events, reason: null };
  } catch (error) {
    return { valid: false, events, reason: String(error) };
  }
}
