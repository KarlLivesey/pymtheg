// SPDX-License-Identifier: MIT
// Flow state helpers: initial states, resource materialisation, returns
// and linked protocol machines.
import type { Callable, Machine } from "../language/ast.js";
import { isBorrow, nodeKey } from "../language/ast.js";
import type { Span } from "../shared/identity.js";
import { expressionValue, type Value } from "./values.js";
import {
  FlowUnsupported,
  type FlowProgram,
  type FlowState,
} from "./flow-program.js";
import {
  domain,
  product,
  someImplementation,
  widestOf,
} from "./flow-domain.js";
export function initialFlowStates(plan: FlowProgram): FlowState[] {
  const entry = plan.entry,
    p = plan.programs.get(entry.id)!;
  const inputs = entry.params.map((param) =>
    domain(
      plan,
      plan.ir.types.get(nodeKey(param.type.span))!,
      param.name,
      entry.meta.bounds[param.name],
      "inputs",
    ),
  );
  const rows = product(inputs, (limit) => ({
    inputs: limit,
    ...widestOf(
      entry.params.map(({ name }, i) => ({ name, values: inputs[i]!.length })),
    ),
  }));
  const states: FlowState[] = rows.map((values) => ({
    protocols: Object.fromEntries(
      [...plan.protocols].map(([id, { machine }]) => [
        id,
        Object.fromEntries(
          machine.states.map((v) => [
            v.name,
            expressionValue(plan.ir, v.init, {}),
          ]),
        ),
      ]),
    ),
    resources: {},
    nextResource: 0,
    nextOwner: 1,
    frames: [
      {
        owner: 0,
        flow: entry.id,
        pc: p.entry,
        env: Object.fromEntries([
          ...entry.params.map((param, i) => [param.name, values[i]!] as const),
          ...selfOf(plan, entry),
        ]),
        binding: null,
        lastTag: null,
        loops: {},
        cancelling: false,
      },
    ],
    status: "running" as const,
    result: null,
    error: null,
  }));
  for (const state of states)
    for (const param of entry.params)
      state.frames[0]!.env[param.name] = materialize(
        plan,
        state,
        state.frames[0]!.env[param.name]!,
        isBorrow(param.mode) ? -1 : 0,
      );
  const feasible = states.filter((s) =>
    entry.meta.requires.every(
      (e) => expressionValue(plan.ir, e, s.frames[0]!.env) === true,
    ),
  );
  if (!feasible.length)
    throw new FlowUnsupported(
      "No feasible initial state in the selected finite scope",
    );
  for (const s of feasible) checkProtocols(plan, s);
  return feasible;
}
export const clone = (s: FlowState): FlowState => structuredClone(s);
export function fail(
  s: FlowState,
  code: string,
  message: string,
  span: Span,
): void {
  s.status = "violated";
  s.error = { code, message, span };
}
export function resourceIds(value: Value): string[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap(resourceIds);
  if ("resource" in value) return [value.resource];
  if ("tag" in value) return resourceIds(value.value);
  if ("map" in value) return value.map.flat().flatMap(resourceIds);
  if ("set" in value) return [];
  return Object.values(value.fields).flatMap(resourceIds);
}
export function materialize(
  plan: FlowProgram,
  state: FlowState,
  value: Value,
  owner: number,
): Value {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value))
    return value.map((v) => materialize(plan, state, v, owner));
  if ("resource" in value && value.resource.startsWith("@new:")) {
    const type = value.resource.slice(5),
      definition = plan.ir.symbols.get(type);
    if (definition?.kind !== "resource")
      throw new FlowUnsupported("Unknown resource type");
    const id = "r" + state.nextResource++;
    state.resources[id] = {
      type,
      state: definition.initial,
      owner,
      settled: false,
    };
    return { resource: id };
  }
  if ("tag" in value)
    return {
      tag: value.tag,
      value: materialize(plan, state, value.value, owner),
    };
  return value;
}
function unsettled(plan: FlowProgram, s: FlowState, owner: number): boolean {
  return Object.values(s.resources).some((r) => {
    const type = plan.ir.symbols.get(r.type);
    return (
      r.owner === owner &&
      !r.settled &&
      type?.kind === "resource" &&
      !type.terminal.includes(r.state)
    );
  });
}
export function returned(plan: FlowProgram, s: FlowState, value: Value): void {
  const frame = s.frames.at(-1)!,
    flow = plan.programs.get(frame.flow)!.flow,
    env = { ...frame.env, result: value };
  if (!frame.cancelling)
    for (const post of flow.meta.ensures)
      if (expressionValue(plan.ir, post, env) !== true) {
        fail(s, "postcondition", "Postcondition failed", post.span);
        return;
      }
  const parent = s.frames.at(-2);
  if (!frame.cancelling)
    for (const id of resourceIds(value)) {
      const r = s.resources[id];
      if (r) r.owner = parent?.owner ?? -1;
    }
  if (unsettled(plan, s, frame.owner)) {
    fail(
      s,
      "resource",
      `${frame.cancelling ? "Cancellation" : "Return"} leaves an owned resource unsettled`,
      flow.span,
    );
    return;
  }
  s.frames.pop();
  if (!parent) {
    s.status = frame.cancelling ? "cancelled" : "returned";
    s.result = value;
    return;
  }
  if (frame.cancelling) {
    if (frame.stopping && !parent.stoppable) return; // back to the fan-out
    parent.cancelling = true;
    if (frame.stopping) parent.stopping = true;
    parent.pc = plan.programs.get(parent.flow)!.cancel ?? 0;
    return;
  }
  if (frame.binding) parent.env[frame.binding] = value;
  parent.lastTag =
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "tag" in value
      ? value.tag
      : null;
}
function checkProtocols(plan: FlowProgram, state: FlowState): void {
  for (const [id, { machine }] of plan.protocols) {
    const env = state.protocols[id]!;
    for (const v of machine.states) {
      const x = env[v.name];
      if (
        typeof x === "bigint" &&
        ((v.min !== null && x < v.min) || (v.max !== null && x > v.max))
      )
        throw new FlowUnsupported(
          `Protocol ${machine.name}.${v.name} leaves its declared domain`,
        );
    }
    for (const invariant of machine.invariants)
      if (expressionValue(plan.ir, invariant.expr, env) !== true) {
        fail(
          state,
          "environment",
          `Environment invariant ${machine.name}.${invariant.name} failed`,
          invariant.span,
        );
        return;
      }
  }
}
export function applyProtocolEvent(
  plan: FlowProgram,
  state: FlowState,
  machine: Machine,
  event: Machine["events"][number],
): void {
  const old = state.protocols[machine.id]!;
  const updates = Object.fromEntries(
    event.updates.map((u) => [u.name, expressionValue(plan.ir, u.expr, old)]),
  );
  state.protocols[machine.id] = { ...old, ...updates };
  checkProtocols(plan, state);
}
/** A shared interface default checked on its own: `self` is any
 * implementation, reached only through the interface's operations. */
function selfOf(plan: FlowProgram, entry: Callable): [string, Value][] {
  const container = entry.member
    ? plan.ir.symbols.get(entry.member.of)
    : undefined;
  return container?.kind === "interface"
    ? [["self", someImplementation(container.name)]]
    : [];
}
