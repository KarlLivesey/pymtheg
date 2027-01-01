// SPDX-License-Identifier: MIT
import {
  callable,
  causesOfBlocked,
  diagnosticsBySymbol,
  type ProjectIR,
} from "../semantic/core.js";
import { nodeKey, type Decl } from "../language/ast.js";
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import type { Open } from "../shared/open.js";

/** What is wrong with each file as a whole: where it cannot be read, or what is
 * of none of its declarations, as an import that leads nowhere. All of its
 * declarations wait for that. */
function fileFaults(
  ir: ProjectIR,
  bySymbol: ReadonlyMap<string, readonly Finding[]>,
) {
  const owned = new Set([...bySymbol.values()].flat()),
    faults = new Map<string, Pick<Open, "kind" | "span">>();
  for (const { file, unread } of ir.snapshot.sources)
    if (unread) faults.set(file, { kind: "unread", span: unread });
  for (const one of ir.diagnostics)
    if (isError(one) && !owned.has(one) && !faults.has(one.span.file))
      faults.set(one.span.file, { kind: "fault", span: one.span });
  return faults;
}
const isError = ({ severity }: Finding) => severity === "error";
/** That a name is not there, of which a file that was not read can be why. Where
 * there is one much like it, that is the better guess. */
const isMissing = ({ about }: Finding) =>
  about?.kind === "not-found-yet" ||
  (about?.kind === "not-declared" && about.near === undefined);

/** One that waits for another. */
export interface Waits {
  from: string;
  to: string;
}
/** What an implementation's operation waits for: that of its interface. */
function* ofInterfaces(ir: ProjectIR): Generator<Waits> {
  for (const { from, to } of throughImplementations(ir))
    yield { from: to, to: from };
}
/** An operation of an interface, and each that stands for it: a count goes
 * through these. */
export function* throughImplementations(ir: ProjectIR): Generator<Waits> {
  for (const [id, byType] of ir.implementations ?? []) {
    const required = ir.symbols.get(id);
    if (required?.kind !== "interface") continue;
    for (const implId of byType.values()) {
      const impl = ir.symbols.get(implId);
      if (impl?.kind !== "impl") continue;
      for (const one of required.members) {
        const own = impl.members.find(
          ({ member }) => member!.name === one.member!.name,
        );
        if (own) yield { from: one.id, to: own.id };
      }
    }
  }
}

function byWaitedFor(all: Iterable<Waits>): Map<string, string[]> {
  const by = new Map<string, string[]>();
  for (const { from, to } of all) {
    const known = by.get(to);
    if (known) known.push(from);
    else by.set(to, [from]);
  }
  return by;
}
/** So many causes are looked for, and the nearest of them kept with a result: a
 * design in which one name is wrong can have as many as it has flows, and each
 * flow would have them all. */
const mostFound = 50,
  mostKept = 2;
/** For each that waits for one of `causes`, the nearest of them. Each is handed
 * on to who waits for it, step by step. */
function nearestOf(
  causes: Iterable<string>,
  waitedForBy: ReadonlyMap<string, readonly string[]>,
): Map<string, Set<string>> {
  const nearest = new Map<string, Set<string>>();
  let step = [...causes].map((id): [id: string, cause: string] => [id, id]);
  while (step.length) {
    const next: typeof step = [];
    for (const [id, cause] of step) {
      const known = nearest.get(id) ?? new Set<string>();
      if (known.size >= mostFound || known.has(cause)) continue;
      nearest.set(id, known.add(cause));
      for (const one of waitedForBy.get(id) ?? []) next.push([one, cause]);
    }
    step = next;
  }
  return nearest;
}

/** For a declaration that cannot be checked to the end: what is wrong or
 * undecided among what it uses, and in it itself, the nearest first. */
export function openCauses(
  ir: ProjectIR,
  /** What it goes through beside what it names. */
  goesThrough: Iterable<Waits> = [],
): (id: string) => Open[] {
  const bySymbol = diagnosticsBySymbol(ir),
    faults = fileFaults(ir, bySymbol),
    imports = new Map(
      ir.snapshot.sources.map((source) => [source.file, source.imports]),
    ),
    causes = new Map<string, Open[]>(),
    /** Those of which others see what is wrong: a type, or how it is called. */
    seen = new Set<string>();
  const nearestFault = (file: string) => {
    const files = new Set([file]);
    for (const one of files) {
      const fault = faults.get(one);
      if (fault) return fault;
      for (const next of imports.get(one) ?? []) files.add(next);
    }
    return undefined;
  };
  for (const id of causesOfBlocked(ir)) {
    const d = ir.symbols.get(id);
    if (!d) continue;
    const found = bySymbol.get(id) ?? [],
      ofFile = found.some(isMissing)
        ? nearestFault(d.span.file)
        : faults.get(d.span.file),
      fault = found.find(isError);
    if (ofFile || (fault && !isWithin(d, fault.span))) seen.add(id);
    if (ofFile) causes.set(id, [{ ...ofFile, of: id }]);
    else if (fault)
      causes.set(id, [{ kind: "fault", of: id, span: fault.span }]);
    else
      causes.set(
        id,
        found.flatMap(({ about, span }) =>
          about?.kind === "undecided"
            ? [{ kind: "undecided", of: id, span, what: about.what }]
            : [],
        ),
      );
  }
  if (!causes.size) return () => [];
  const named = [...ir.edges, ...ofInterfaces(ir)],
    // What a fault can come of is what is named, and not what is gone through:
    // an interface does not go wrong by who stands for it.
    waitedForBy = byWaitedFor(named),
    isUndecided = (id: string) => causes.get(id)![0]?.kind === "undecided",
    // Of two as near, what is wrong comes before what is to be decided.
    nearest = nearestOf(
      [...causes.keys()].toSorted(
        (a, b) => Number(isUndecided(a)) - Number(isUndecided(b)),
      ),
      byWaitedFor([...named, ...goesThrough]),
    ),
    beneath = nearestOf(seen, waitedForBy),
    // Those that have nothing wrong beneath them that is seen from outside.
    roots = nearestOf(
      [...seen].filter((id) => beneath.get(id)!.size === 1),
      waitedForBy,
    );
  return (id) => {
    const inOrder = new Set<string>();
    for (const one of nearest.get(id) ?? []) {
      // What is wrong beneath can be all that is wrong here: a value of a type
      // that is not there fits nowhere. In a ring none is the first.
      if (causes.get(one)![0]?.kind === "fault")
        for (const first of roots.get(one) ?? beneath.get(one) ?? [])
          if (first !== one) inOrder.add(first);
      inOrder.add(one);
    }
    // Several can lead to one place.
    const places = new Map<string, Open>();
    for (const one of inOrder)
      for (const cause of causes.get(one) ?? []) {
        const key = cause.span ? nodeKey(cause.span) : one;
        if (!places.has(key)) places.set(key, cause);
      }
    const all = [...places.values()],
      more = all.length - mostKept,
      isMore = (nearest.get(id)?.size ?? 0) >= mostFound;
    return more > 0
      ? [
          ...all.slice(0, mostKept),
          {
            kind: "more",
            number: more,
            ...(isMore && { atLeast: true as const }),
          },
        ]
      : all;
  };
}
/** Whether it is of the steps of a flow or the sum of a rule, which nobody sees
 * from outside. */
function isWithin(d: Decl, { start }: Span): boolean {
  if (!callable(d)) return false;
  const first = d.body?.[0] ?? d.cancel?.[0] ?? d.expr;
  return !!first && start >= first.span.start;
}
