// SPDX-License-Identifier: MIT
/** What is open of a flow that holds resources and does not say what becomes of
 * them when it is cancelled. Where the design leaves one way to settle them,
 * the handler is written out; where it allows several, they are named, as
 * which of them is right only a person knows. */
import {
  blocks,
  expressions,
  exprChildren,
  type Callable,
  type Expr,
  type Resource,
  type Stmt,
} from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import type { Span } from "../shared/identity.js";
import type { Open } from "../shared/open.js";

/** What can be held under one name when the flow is cancelled, whenever that
 * is, and the states that it can be in by then. */
interface Held {
  resources: Map<string, Resource>;
  states: Set<string>;
  /** A list, each of which is to be settled. */
  isSome: boolean;
  /** It is in a result of that name that nothing is taken out of: a handler
   * can name only what was. */
  isInResult: boolean;
  /** Something else has the name by then. */
  isLost: boolean;
  origin: Span;
}
export type AtCancel = Map<string, Held>;
export function heldAtCancel(
  all: AtCancel,
  name: string,
  resource: Resource,
  {
    states,
    ...now
  }: Omit<Held, "resources" | "states"> & { states: Iterable<string> },
): void {
  const key = `${name}${now.isInResult ? " in a result" : ""}`,
    known: Held = all.get(key) ?? {
      resources: new Map(),
      states: new Set(),
      ...now,
    };
  known.resources.set(resource.id, resource);
  for (const state of states) known.states.add(state);
  known.isSome ||= now.isSome;
  known.isLost ||= now.isLost;
  all.set(key, known);
}

/** Every name that the flow gives or uses, and every one that it can. */
function namesOf(ir: ProjectIR, d: Callable): Set<string> {
  const names = new Set([
    ...d.params.map(({ name }) => name),
    ...(ir.visibleSymbols.get(d.span.file)?.keys() ?? []),
  ]);
  const ofExpr = (e: Expr): void => {
    if (e.kind === "name") names.add(e.name.split(".")[0]!);
    if (e.kind === "quantifier") names.add(e.binder.name);
    if (e.kind === "match")
      for (const { tag, binding } of e.arms) {
        names.add(tag);
        if (binding) names.add(binding);
      }
    exprChildren(e).forEach(ofExpr);
  };
  const ofSteps = (body: readonly Stmt[]): void => {
    for (const s of body) {
      if ("name" in s) names.add(s.name);
      if ("binding" in s && s.binding) names.add(s.binding);
      if (s.kind === "match")
        for (const { tag, binding } of s.arms) {
          names.add(tag);
          if (binding) names.add(binding);
        }
      if (s.kind === "select")
        for (const arm of s.arms) if (arm.op === "recv") names.add(arm.name);
      expressions(s).forEach(ofExpr);
      blocks(s).forEach(ofSteps);
    }
  };
  ofSteps(d.body ?? []);
  return names;
}
const free = (word: string, taken: ReadonlySet<string>): string => {
  for (let n = 1; ; n++) {
    const name = n === 1 ? word : `${word}${n}`;
    if (!taken.has(name)) return name;
  }
};

/** What is open of all that is held: first what stands in the way of a handler,
 * then the handler. */
export function cancelOpen(ir: ProjectIR, d: Callable, all: AtCancel): Open[] {
  const unnamed: Open[] = [],
    before: Open[] = [],
    steps: string[] = [],
    ways: { name: string; ends: readonly string[] }[] = [];
  let isOneWay = true;
  for (const [key, held] of all) {
    const name = key.split(" ")[0]!,
      [resource, other] = [...held.resources.values()] as [Resource, Resource?],
      place = { of: resource.id, span: held.origin, what: name };
    if (held.isInResult) unnamed.push({ kind: "in-result", ...place });
    else if (other || held.isLost) unnamed.push({ kind: "one-name", ...place });
    else {
      const { terminal } = resource,
        leads = (from: string, to: string) =>
          resource.transitions.some((t) => t.from === from && t.to === to),
        states = resource.states.filter((state) => held.states.has(state)),
        under = states.filter((state) => !terminal.includes(state)),
        ended = states.filter((state) => terminal.includes(state)),
        // Only an end that it can come to, from wherever it is.
        can = terminal.filter((end) => under.every((from) => leads(from, end))),
        ends = can.length ? can : terminal,
        of = { of: resource.id, span: resource.nameSpan ?? resource.span };
      const only = terminal.length === 1 ? terminal[0] : undefined;
      if (!can.length)
        for (const from of under)
          if (!terminal.every((end) => leads(from, end)))
            before.push({
              kind: "no-way",
              ...of,
              what: `${name} from ${from} to (${terminal.filter((end) => !leads(from, end)).join(", ")})`,
              ...(only && { write: `${from} -> ${only};` }),
            });
      const stuck = ended.filter(
        (from) => !ends.every((end) => leads(from, end)),
      );
      if (stuck.length)
        before.push(
          only
            ? {
                kind: "settled-before",
                ...of,
                what: name,
                write: `${only} -> ${only};`,
              }
            : {
                kind: "ended-before",
                ...of,
                what: `${name} in (${stuck.join(", ")})`,
              },
        );
      if (!only) isOneWay = false;
      ways.push({ name, ends });
      const settle = (one: string) => `transition ${one} -> ${ends[0]};`;
      if (held.isSome) {
        const one = free("one", namesOf(ir, d));
        steps.push(`for ${one} in ${name} { ${settle(one)} }`);
      } else steps.push(settle(name));
    }
  }
  const isWhole = isOneWay && !unnamed.length;
  return [
    ...unnamed,
    ...before,
    ...(ways.length
      ? [
          {
            kind: "cancel",
            of: d.id,
            span: d.nameSpan ?? d.span,
            what: isWhole
              ? ways.map(({ name }) => name).join(", ")
              : ways
                  .map(({ name, ends }) => `${name} -> (${ends.join(", ")})`)
                  .join("; "),
            ...(isWhole && { write: `on cancel { ${steps.join(" ")} }` }),
          },
        ]
      : []),
  ];
}
