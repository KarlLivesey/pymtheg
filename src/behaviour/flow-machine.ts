// SPDX-License-Identifier: MIT
// Property kinds of an explored flow graph and its rendering as a finite
// machine and as display rows.
import type { Callable, Expr, Stmt } from "../language/ast.js";
import { blocks } from "../language/ast.js";
import { callable } from "../semantic/core.js";
import { json } from "../shared/identity.js";
import type { FlowGraph, FlowProgram, FlowState } from "./flow-program.js";
// The executionSafe fallback carries this assumption. flowGraph() records it
// in the graph it builds, so graphMachine() never has to change its inputs.
export const NO_PROPERTY =
  "No explicit assertion, concrete contract, acquired resource or linked invariant was exercised; executionSafe carries no business-safety claim";
// Property kinds the explored states can violate. Reads its arguments only.
export function propertyKinds(
  plan: FlowProgram,
  states: FlowState[],
): string[] {
  const reached = new Set(states.flatMap((s) => s.frames.map((f) => f.flow)));
  const queue = [...reached];
  for (let i = 0; i < queue.length; i++)
    for (const edge of plan.ir.edges)
      if (
        edge.from === queue[i] &&
        ["call", "rule"].includes(edge.kind) &&
        !reached.has(edge.to)
      ) {
        reached.add(edge.to);
        queue.push(edge.to);
      }
  const declarations = plan.ir.declarations.filter(
    (d) => reached.has(d.id) && callable(d),
  ) as Callable[];
  const hasAssertion = (body: Stmt[]): boolean =>
    body.some(
      (s) =>
        s.kind === "assert" ||
        (s.kind === "while" && s.bound !== null) ||
        blocks(s).some(hasAssertion),
    );
  const kinds: string[] = [
    ...new Set(states.flatMap((s) => (s.error ? [s.error.code] : []))),
  ];
  if (
    declarations.some(
      (d) => hasAssertion(d.body ?? []) || hasAssertion(d.cancel ?? []),
    )
  )
    kinds.push("assertion");
  if (declarations.some((d) => d.meta.requires.length))
    kinds.push("precondition");
  const usesChannels = (body: Stmt[]): boolean =>
    body.some(
      (s) =>
        s.kind === "send" || s.kind === "close" || blocks(s).some(usesChannels),
    );
  if (declarations.some((d) => usesChannels(d.body ?? [])))
    kinds.push("channel");
  if (declarations.some((d) => d.kind !== "op" && d.meta.ensures.length))
    kinds.push("postcondition");
  if (states.some((s) => Object.keys(s.resources).length))
    kinds.push("resource");
  if (plan.protocols.size) kinds.push("environment");
  return kinds;
}
export function graphMachine(
  plan: FlowProgram,
  graph: FlowGraph,
): import("../language/ast.js").Machine {
  const span = plan.entry.span;
  const lit = (value: bigint | boolean): Expr => ({
    kind: "literal",
    value,
    span,
  });
  const ref = (): Expr => ({ kind: "name", name: "state", span });
  const comparison = (op: string, n: number): Expr => ({
    kind: "binary",
    op,
    left: ref(),
    right: lit(BigInt(n)),
    span,
  });
  const all = (xs: Expr[]): Expr =>
    xs.length === 0
      ? lit(true)
      : xs.length === 1
        ? xs[0]!
        : {
            kind: "binary",
            op: "&&",
            left: all(xs.slice(0, Math.floor(xs.length / 2))),
            right: all(xs.slice(Math.floor(xs.length / 2))),
            span,
          };
  const transitions = [
    ...graph.initial.map((to) => ({
      from: 0,
      to: to + 1,
      operation: "start",
      span,
    })),
    ...graph.edges.map((e) => ({ ...e, from: e.from + 1, to: e.to + 1 })),
  ];
  const kinds = propertyKinds(plan, graph.states);
  if (graph.blocked?.length) kinds.push("progress");
  if (!kinds.length) kinds.push("execution");
  return {
    kind: "machine",
    id: plan.entry.id,
    name: plan.entry.name,
    span,
    states: [
      {
        name: "state",
        type: { name: "Nat", args: [], span },
        min: 0n,
        max: BigInt(graph.states.length),
        init: lit(0n),
        span,
      },
    ],
    events: transitions.map((e, i) => ({
      name: `${e.operation} [${i}]`,
      guard: comparison("==", e.from),
      updates: [{ name: "state", expr: lit(BigInt(e.to)), span: e.span }],
      span: e.span,
    })),
    invariants: [...new Set(kinds)].map((code) => ({
      name:
        code === "assertion"
          ? "assertionsHold"
          : code === "precondition"
            ? "callContractsHold"
            : code === "channel"
              ? "channelsUsedSafely"
              : code === "resource"
                ? "resourcesSettled"
                : code === "environment"
                  ? "environmentInvariantsHold"
                  : code === "execution"
                    ? "executionSafe"
                    : code === "arithmetic"
                      ? "arithmeticDefined"
                      : code === "progress"
                        ? "flowCanComplete"
                        : "postconditionsHold",
      expr: all(
        code === "progress"
          ? (graph.blocked ?? []).map((b) => comparison("!=", b.state + 1))
          : graph.states.flatMap((s, i) =>
              s.error?.code === code ? [comparison("!=", i + 1)] : [],
            ),
      ),
      span:
        code === "progress"
          ? (graph.blocked?.[0]?.span ?? span)
          : (graph.states.find((s) => s.error?.code === code)?.error?.span ??
            span),
    })),
  };
}
export function graphDisplay(
  state: FlowState,
): Record<string, string | boolean> {
  const display: Record<string, string | boolean> = Object.create(
    null,
  ) as Record<string, string | boolean>;
  display.status = state.status;
  for (const [id, env] of Object.entries(state.protocols))
    for (const [name, value] of Object.entries(env))
      display[`${id.split("#").at(-1)}.${name}`] =
        typeof value === "boolean"
          ? value
          : typeof value === "object" && value !== null
            ? json(value).trim()
            : String(value);
  for (const [id, r] of Object.entries(state.resources)) {
    const name = r.type.split("#").at(-1);
    display[`${name} ${id}`] = r.settled
      ? "settled by contract"
      : `${r.state} · ${r.owner < 0 ? "transferred" : "owned"}`;
  }
  for (const frame of state.frames) {
    const prefix = frame.flow.split("#").at(-1)!;
    for (const [name, value] of Object.entries(frame.env))
      display[`${prefix}.${name}`] =
        typeof value === "boolean"
          ? value
          : typeof value === "bigint"
            ? String(value)
            : json(value).trim();
  }
  if (state.status !== "running") display.result = json(state.result).trim();
  if (state.error) display.violation = state.error.message;
  return display;
}
