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

/** The ends of a resource as a handler comes to them, which brings it there in
 * one step: what leads there from each state that it can be in by then. */
function endsFrom(
  { transitions, terminal, initial }: Resource,
  states: readonly string[],
) {
  const leads = (from: string, to: string) =>
      transitions.some((t) => t.from === from && t.to === to),
    missing = (end: string) => states.filter((from) => !leads(from, end));
  return {
    /** From wherever it can be. */
    common: terminal.filter((end) => !missing(end).length),
    /** The steps that are not there, for each end. */
    ways: terminal.map((end) =>
      missing(end).map((from) => `${from} -> ${end};`),
    ),
    /** An operation takes it in its first state alone. Handed on then, it is
     * in no other when the flow is cancelled. */
    isSettledAtFirst:
      states.some((state) => state !== initial) &&
      terminal.some((end) => leads(initial, end)),
  };
}
/** More than these nobody reads in one sentence. */
const mostWays = 3,
  mostSteps = 2;

/** What is open of all that is held: first what stands in the way of a handler,
 * then the handler. */
export function cancelOpen(ir: ProjectIR, d: Callable, all: AtCancel): Open[] {
  const blocking: Open[] = [],
    before: Open[] = [],
    steps: string[] = [],
    ready: NonNullable<Open["held"]>[number][] = [];
  for (const [key, { resources, isInResult, isLost, ...held }] of all) {
    const name = key.split(" ")[0]!,
      [resource, other] = [...resources.values()] as [Resource, Resource?],
      { terminal, initial } = resource,
      place = { of: resource.id, span: held.origin, what: name };
    if (isInResult || other || isLost) {
      blocking.push({ kind: isInResult ? "in-result" : "one-name", ...place });
      continue;
    }
    const states = resource.states.filter((state) => held.states.has(state)),
      { common, ways, isSettledAtFirst } = endsFrom(resource, states),
      of = {
        of: resource.id,
        span: resource.nameSpan ?? resource.span,
        what: name,
      },
      [end, ...others] = terminal;
    if (end === undefined || (!common.length && others.length)) {
      // Which of the ends is meant nobody here knows, and from one end to
      // another hardly anything goes.
      const isShown =
        !states.some((state) => terminal.includes(state)) &&
        ways.length > 0 &&
        ways.length <= mostWays &&
        ways.every((way) => way.length <= mostSteps);
      blocking.push({
        kind: "no-common-end",
        ...of,
        states,
        ...(isShown && { ways }),
        ...(isSettledAtFirst && { first: initial }),
      });
      continue;
    }
    if (!common.length)
      before.push({
        kind: "no-step",
        ...of,
        states: states.filter((from) =>
          ways[0]!.includes(`${from} -> ${end};`),
        ),
        ends: [end],
        write: ways[0]!.join(" "),
      });
    ready.push({
      name,
      ends: common.length ? common : [end],
      ...(held.isSome && { isList: true }),
    });
    const settle = (one: string) => `transition ${one} -> ${end};`;
    if (held.isSome) {
      const one = free("one", namesOf(ir, d));
      steps.push(`for ${one} in ${name} { ${settle(one)} }`);
    } else steps.push(settle(name));
  }
  const isWritten = [...all.values()].every(({ resources }) =>
    [...resources.values()].every(({ terminal }) => terminal.length === 1),
  );
  return [
    ...blocking,
    ...before,
    // A handler for some of them would leave the others.
    ...(blocking.length
      ? []
      : [
          {
            kind: "cancel",
            of: d.id,
            span: d.nameSpan ?? d.span,
            held: ready,
            ...(isWritten && { write: `on cancel { ${steps.join(" ")} }` }),
          },
        ]),
  ];
}
