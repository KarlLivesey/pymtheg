// SPDX-License-Identifier: MIT
import type { Callable, Expr, Param } from "../language/ast.js";
import {
  declaredResultBound,
  exprChildren,
  isBorrow,
  nodeKey,
} from "../language/ast.js";
import type { Span } from "../shared/identity.js";
import { asWritten } from "./as-written.js";
import {
  callable,
  resourceResult,
  variants,
  type ProjectIR,
} from "../semantic/core.js";
import type { Taken } from "../shared/taken.js";

const conditions = new WeakMap<ProjectIR, Map<string, Taken>>();
/** What is taken for granted there, the same one each time, so that a set has
 * it once. */
function theSame(ir: ProjectIR, key: string, make: () => Taken): Taken {
  const known = conditions.get(ir) ?? new Map<string, Taken>();
  conditions.set(ir, known);
  const taken = known.get(key) ?? make();
  known.set(key, taken);
  return taken;
}
/** A condition of a declaration, as what is taken for granted of it. */
export const condition = (
  ir: ProjectIR,
  kind: "callers" | "answers",
  of: string,
  span: Span,
): Taken =>
  theSame(ir, `${kind} ${nodeKey(span)}`, () => ({
    kind,
    of,
    span,
    what: asWritten(ir, span),
  }));
/** That an input, a field of one or what comes back is at most so much: a name
 * of `d.meta.bounds`. */
export const boundCondition = (
  ir: ProjectIR,
  d: Callable,
  name: string,
): Taken =>
  theSame(ir, `bound ${d.id} ${name}`, () => {
    // Of two for one name the later one counts.
    const span = d.meta.clauses?.findLast(
      (one) =>
        one.kind === "bound" &&
        /^bound([^<]*)/
          .exec(asWritten(ir, one.span))?.[1]
          ?.replace(/\s/g, "") === name,
    )?.span;
    return {
      kind:
        name === "result" && declaredResultBound(d) !== undefined
          ? "answers"
          : "callers",
      of: d.id,
      ...(span && { span }),
      what: `${name} <= ${d.meta.bounds[name]}`,
    };
  });
/** What makes two the same. A loop has no name: it is known by its place. */
export const takenKey = ({ kind, of, what, span }: Taken): string =>
  `${kind} ${of} ${what}${kind === "rounds" ? ` ${span?.start}` : ""}`;
/** Each once, as they came. */
export const once = (takes: readonly Taken[]): Taken[] => [
  ...new Map(takes.map((one) => [takenKey(one), one])).values(),
];
/** What is asked of callers about some inputs, and about those that a
 * condition ties to them (`n <= m`, and of m). */
export function askedAbout(
  ir: ProjectIR,
  d: Callable,
  inputs: Iterable<string>,
): Taken[] {
  const about = new Set(inputs);
  const asked = [
    ...Object.keys(d.meta.bounds).map((name) => ({
      names: new Set([name.split(".")[0]!]),
      taken: boundCondition(ir, d, name),
    })),
    ...d.meta.requires.map((pre) => ({
      names: namesIn(pre),
      taken: condition(ir, "callers", d.id, pre.span),
    })),
  ];
  const concerns = ({ names }: { names: ReadonlySet<string> }) =>
    [...names].some((name) => about.has(name));
  for (let before = -1; before < about.size; ) {
    before = about.size;
    for (const one of asked.filter(concerns))
      for (const name of one.names) about.add(name);
  }
  return asked.filter(concerns).map(({ taken }) => taken);
}
/** The names that an expression reads, without their fields. */
function namesIn(e: Expr, found = new Set<string>()): Set<string> {
  if (e.kind === "name") found.add(e.name.split(".")[0]!);
  for (const child of exprChildren(e)) namesIn(child, found);
  return found;
}
/** Where a clause of a declaration stands, if it has one. */
export const clauseSpan = (
  d: Callable,
  kind: string,
  input?: string,
): Span | undefined =>
  d.meta.clauses?.find(
    (one) =>
      one.kind === kind && (input === undefined || one.input?.name === input),
  )?.span;
export const placed = (span: Span | undefined) => (span ? { span } : {});
function outcomesOf(ir: ProjectIR, op: Callable): Taken {
  const type = ir.types.get(nodeKey(op.result.span)),
    ends = type ? [...variants(ir, type).keys()] : [];
  return {
    kind: "outcomes",
    of: op.id,
    span: op.result.span,
    ...(ends.length && { what: ends.join(", ") }),
  };
}
/** In which ways it can end, as a `settles` names them. */
export const endsOf = (ir: ProjectIR, op: Callable): string[] => {
  const ends = [...variants(ir, ir.types.get(nodeKey(op.result.span))!).keys()];
  return ends.length ? ends : [op.result.name === "Unit" ? "Unit" : "Return"];
};
/** That it is done with what it is given for good, where it ends in one of the
 * ways that its clauses name: `f`, if that is every way, or `f on (Unit)`. */
export const settling = (ir: ProjectIR, op: Callable, input: string): Taken => {
  const named = op.meta.settles
      .filter(({ param }) => param === input)
      .flatMap(({ outcomes }) => outcomes),
    isAll = [...endsOf(ir, op), "Cancelled"].every((end) =>
      named.includes(end),
    );
  return {
    kind: "settles",
    of: op.id,
    ...placed(clauseSpan(op, "settles", input)),
    what: isAll ? input : `${input} on (${[...new Set(named)].join(", ")})`,
  };
};
/** That what it only borrows is in the same state afterwards. */
export const givingBack = (op: Callable, { name, span }: Param): Taken => ({
  kind: "gives-back",
  of: op.id,
  span,
  what: name,
});
/** That what it gives is new, and its receiver's. */
export const creating = (
  op: Callable,
  { resource, collection }: NonNullable<ReturnType<typeof resourceResult>>,
): Taken => ({
  kind: "creates",
  of: op.id,
  ...placed(clauseSpan(op, "creates")),
  what: collection ? `List<${resource.name}>` : resource.name,
});
/** That a loop goes round no more often than it says: a run checks that, and a
 * count of work does not. */
export const inRounds = (
  ir: ProjectIR,
  d: Callable,
  { span }: Expr,
): Taken => ({
  kind: "rounds",
  of: d.id,
  span,
  what: asWritten(ir, span),
});
/** What is asked of whoever calls it. */
export const askedOfCallers = (ir: ProjectIR, d: Callable): Taken[] => [
  ...Object.keys(d.meta.bounds)
    .map((name) => boundCondition(ir, d, name))
    .filter(({ kind }) => kind === "callers"),
  ...d.meta.requires.map(({ span }) => condition(ir, "callers", d.id, span)),
];
/** What is taken of an operation where a run goes through it: how it ends,
 * with what, and what becomes of what it is given. With a protocol the machine
 * says how it ends and with what. */
export function promisesInRun(ir: ProjectIR, op: Callable): Taken[] {
  const { ensures, settles, atomic, protocol, creates } = op.meta,
    given = resourceResult(ir, ir.types.get(nodeKey(op.result.span)));
  return [
    ...(protocol
      ? [
          {
            kind: "protocol",
            of: op.id,
            span: protocol.span,
            what: protocol.machine,
          },
        ]
      : [
          outcomesOf(ir, op),
          ...ensures.map(({ span }) => condition(ir, "answers", op.id, span)),
          ...(declaredResultBound(op) === undefined
            ? []
            : [boundCondition(ir, op, "result")]),
        ]),
    ...[...new Set(settles.map(({ param }) => param))].map((param) =>
      settling(ir, op, param),
    ),
    ...op.params
      .filter(
        ({ mode, type }) =>
          isBorrow(mode) &&
          resourceResult(ir, ir.types.get(nodeKey(type.span))),
      )
      .map((param) => givingBack(op, param)),
    ...(given && creates ? [creating(op, given)] : []),
    ...(atomic
      ? [
          {
            kind: "event-whole",
            of: op.id,
            ...placed(clauseSpan(op, "atomic")),
          },
        ]
      : []),
  ];
}

/** What the check of a callable's outcomes and effects takes from operations:
 * an outcome that it does not handle, or an effect that it does not name, is a
 * fault, so without one it rests on them all. The outcomes are those of the
 * operations it calls itself. Effects come through what it calls too. */
export function promisesOf(ir: ProjectIR): (d: Callable) => Taken[] {
  const calls = new Map<string, Set<Callable>>();
  // As `checkEffects` follows them.
  for (const { from, to, kind } of ir.edges) {
    const target = ir.symbols.get(to);
    if ((kind !== "call" && kind !== "rule") || !target || !callable(target))
      continue;
    const all = calls.get(from);
    if (all) all.add(target);
    else calls.set(from, new Set([target]));
  }
  const isOperation = ({ kind }: Callable) => kind === "op";
  return (d) => {
    const reached = new Set(calls.get(d.id));
    for (const one of reached)
      for (const next of calls.get(one.id) ?? []) reached.add(next);
    return [
      ...[...(calls.get(d.id) ?? [])]
        .filter(isOperation)
        .map((op) => outcomesOf(ir, op)),
      ...[...reached].filter(isOperation).map((op) => {
        const effects = [...(ir.effects.get(op.id) ?? [])];
        return {
          kind: "effects",
          of: op.id,
          span: op.meta.effectSpans?.[0] ?? op.span,
          ...(effects.length && { what: effects.join(", ") }),
        };
      }),
    ];
  };
}
