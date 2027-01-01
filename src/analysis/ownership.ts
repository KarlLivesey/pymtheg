// SPDX-License-Identifier: MIT
import { openCauses } from "../reporting/open-causes.js";
import { noted, type Open } from "../shared/open.js";
import {
  nodeKey,
  isBorrow,
  exprChildren,
  expressions,
  blocks,
  type Expr,
  type Stmt,
  type Callable,
  type Resource,
} from "../language/ast.js";
import {
  type ProjectIR,
  callable,
  blockedSymbols,
  resourceCollection,
  ownedResource,
  resourceResult,
} from "../semantic/core.js";
import { obligationDischarged } from "../shared/judgements.js";
import { finding, type Finding, type AboutFor } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import { result, type AnalysisResult } from "../reporting/report.js";
import {
  clauseSpan,
  creating,
  endsOf,
  givingBack,
  inRounds,
  once,
  settling,
} from "../reporting/promises.js";
import { json } from "../shared/identity.js";
import type { Taken } from "../shared/taken.js";
type LeftOpen = Extract<AboutFor<"O004">, { kind: "left-open" }>;
/** What clean-up rests on: a promise, or what another flow rests on, all of it
 * or for an input that it is lent. `about` is the resource here that is lent:
 * nothing else of a flow is asked by whoever lends it one. */
type Rest = (Taken | { flow: string; input?: string; kind?: undefined }) & {
  about?: string;
};
/** All that a flow rests on, with that of the flows that it hands to. */
function takenThrough(rests: ReadonlyMap<string, Rest[]>, id: string): Taken[] {
  const found: Taken[] = [],
    seen = new Set<string>();
  const visit = (flow: string, input?: string): void => {
    const key = `${flow} ${input ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    for (const { about, ...one } of rests.get(flow) ?? [])
      if (input !== undefined && about !== input) continue;
      else if (one.kind === undefined) visit(one.flow, one.input);
      else found.push(one);
  };
  visit(id);
  return once(found);
}
/** What a flow without `on cancel` can hold when it is cancelled, by name, and
 * all the states that it can be in by then. */
type AtCancel = Map<string, { r: Owned; states: Set<string>; isSome: boolean }>;
function heldAtCancel(all: AtCancel, name: string, r: Owned): void {
  const known = all.get(name) ?? { r, states: new Set(), isSome: false };
  for (const state of r.states) known.states.add(state);
  // One that a loop has in hand is of its list, and settled with it.
  known.isSome ||= !!r.collection || !!r.element;
  all.set(name, known);
}
/** What is open of them, and the handler that would settle them: in the end
 * that most of their states lead to, and with what its resource has yet to
 * allow for the others. */
function cancelOpen(d: Callable, held: AtCancel): Open[] {
  const names = [...held.keys()],
    steps: string[] = [],
    before: Open[] = [];
  for (const [name, { r, states, isSome }] of held) {
    const { resource } = r;
    const shut = (end: string) =>
      [...states].filter(
        (from) =>
          !resource.transitions.some((t) => t.from === from && t.to === end),
      );
    const end = resource.terminal.toSorted(
      (a, b) => shut(a).length - shut(b).length,
    )[0];
    if (end === undefined) continue;
    const settle = (one: string) => `transition ${one} -> ${end};`;
    steps.push(
      isSome ? `for one in ${name} { ${settle("one")} }` : settle(name),
    );
    for (const from of shut(end))
      before.push({
        kind: "settled-before",
        of: resource.id,
        span: resource.nameSpan ?? resource.span,
        what: name,
        write: `${from} -> ${end};`,
      });
  }
  return [
    {
      kind: "cancel",
      of: d.id,
      span: d.nameSpan ?? d.span,
      what: names.join(", "),
      write: `on cancel { ${steps.join(" ")} }`,
    },
    ...before,
  ];
}
interface Owned {
  resource: Resource;
  states: Set<string>;
  moved: "no" | "yes" | "maybe";
  borrow: boolean;
  /** A `borrow mut` parameter: its data may change, its lifecycle may not. */
  mutable?: boolean;
  origin: Span;
  guard?: { result: string; tag: string };
  /** The result it was taken out of: who gives that back, gives back this. */
  from?: string;
  /** An owned `List<R>`: every element starts in R's initial state and is
   * settled one by one in a `for` loop over it, which consumes the list. */
  collection?: boolean;
  /** Set on a collection while a `for` loop over it runs. */
  iterating?: boolean;
  /** Set on a collection that the flow had handed on, or may have, when it was
   * cancelled. Its handler can go through it, and passes over what is gone, as
   * a `transition` there does; what the handler goes through itself is its own
   * still, and is not to be gone through twice. */
  goneBefore?: boolean;
  /** For a loop element: the collection it came from. */
  element?: string;
}
type State = Map<string, Owned>;
/** What a result holds, by a name of its own. */
const takenOut = ({ guard, ...held }: Owned): Owned => ({
  ...held,
  ...(guard && { from: guard.result }),
});
/** The name is of something else from here on: what was taken out of a result
 * of that name does not go with it. */
function rebound(s: State, name: string | null): void {
  for (const r of s.values()) if (name && r.from === name) delete r.from;
}
/** The name in the source: another key is that and where it was opened. */
const nameOf = (key: string) => key.replace(/(:Ok)?(\0.*)?$/, "");
const settled = (r: Owned) =>
  r.borrow ||
  obligationDischarged(r.states, r.resource.terminal, r.moved === "yes");
/** What is still to be settled and has no name any more stays, under a key that
 * is no name. */
function setAside(s: State, key: string, held: Owned): void {
  if (settled(held)) return;
  // Nobody can ask any more whether the result holds it.
  const r = { ...held };
  delete r.guard;
  const aside = `${key.split("\0")[0]}\0${r.origin.file}:${r.origin.start}`,
    other = s.get(aside);
  s.set(aside, other ? eitherOf(other, r) : r);
}
/** From here on the name is of this. */
function put(s: State, name: string, held: Owned): void {
  const old = s.get(name);
  if (old) setAside(s, name, old);
  s.set(name, held);
}
/** One of the two, and not known which. */
const eitherOf = ({ from, ...a }: Owned, b: Owned): Owned => ({
  ...a,
  // Who has it now answers for the state in which it was handed on.
  states: new Set([
    ...(a.moved === "yes" && b.moved !== "yes" ? [] : a.states),
    ...(b.moved === "yes" && a.moved !== "yes" ? [] : b.states),
  ]),
  moved: a.moved === b.moved ? a.moved : "maybe",
  ...(from !== undefined && from === b.from && { from }),
});
const isSame = (a: Span, b: Span) => a.file === b.file && a.start === b.start;
const clone = (s: State): State =>
  new Map([...s].map(([k, v]) => [k, { ...v, states: new Set(v.states) }]));
function sameState(a: State, b: State): boolean {
  if (a.size !== b.size) return false;
  for (const [name, x] of a) {
    const y = b.get(name);
    if (
      !y ||
      x.moved !== y.moved ||
      x.from !== y.from ||
      x.states.size !== y.states.size ||
      [...x.states].some((t) => !y.states.has(t))
    )
      return false;
  }
  return true;
}
function join(a: State | null, b: State | null): State | null {
  if (!a) return b ? clone(b) : null;
  if (!b) return clone(a);
  const s = clone(a);
  for (const [name, v] of b) {
    const old = s.get(name);
    // On the other way there is nothing to settle.
    if (!old) s.set(name, v.moved === "yes" ? v : { ...v, moved: "maybe" });
    // Two that only share a name: each answers for itself.
    else if (!isSame(old.origin, v.origin)) setAside(s, name, v);
    else s.set(name, eitherOf(old, v));
  }
  return s;
}
/** Where a resource is not the flow's own at a place among the steps of a
 * block: handed over on some way there, or lent to it, only to read or also to
 * change what it holds. */
type Held = "gone" | "to-read" | "to-change";
export type NotOwned = ReadonlyMap<string, Held>;
/** Each block's places: before its first step, before the next, at its end. */
export type OwnedPlaces = ReadonlyMap<
  readonly Stmt[],
  ReadonlyMap<number, NotOwned>
>;
export function ownedPlaces(ir: ProjectIR): OwnedPlaces {
  const places = new Map<readonly Stmt[], Map<number, Map<string, Held>>>();
  analyseOwnership(ir, (body, place, state, isCancel) => {
    const block = places.get(body) ?? new Map<number, never>();
    places.set(body, block);
    const here = block.get(place) ?? new Map<string, Held>();
    block.set(place, here);
    // A step of the clean-up passes over what is gone.
    for (const [name, { moved, borrow, mutable, iterating }] of state)
      if (!isCancel && (moved !== "no" || iterating)) here.set(name, "gone");
      else if (borrow && !here.has(name))
        here.set(name, mutable ? "to-change" : "to-read");
  });
  return places;
}
export function analyseOwnership(
  ir: ProjectIR,
  onPlace?: (
    body: readonly Stmt[],
    place: number,
    state: State,
    isCancel: boolean,
  ) => void,
): AnalysisResult[] {
  const results: AnalysisResult[] = [],
    blocked = blockedSymbols(ir),
    causes = openCauses(ir),
    verified = new Map<string, boolean>(),
    inheritedAssumptions = new Map<string, string[]>(),
    rests = new Map<string, Rest[]>(),
    active = new Set<string>();
  let steps = 0;
  function analyse(d: Callable): boolean {
    if (verified.has(d.id)) return verified.get(d.id)!;
    if (active.has(d.id)) return false;
    active.add(d.id);
    const ds: Finding[] = [],
      // With why in words of its own; none where a fault or an `unknown` says it.
      obligations = new Map<string, Open[]>(),
      assumptions = new Set<string>(),
      takes: Rest[] = [],
      atCancel: AtCancel = new Map();
    let used = false,
      quiet = 0;
    const aliases = new Map<string, string>();
    const collectAliases = (body: Stmt[]): void => {
      for (const s of body) {
        if (s.kind === "match" && s.expr.kind === "name")
          for (const arm of s.arms)
            if (arm.tag === "Ok" && arm.binding)
              aliases.set(s.expr.name, arm.binding);
        if (s.kind === "try" && s.expr.kind === "name")
          aliases.set(s.expr.name, s.name);
        for (const b of blocks(s)) collectAliases(b);
      }
    };
    if (d.body) collectAliases(d.body);
    const emit = <C extends string>(
      code: C,
      message: string,
      span: Span,
      related: Span[] = [],
      severity: Finding["severity"] = "error",
      about?: AboutFor<C>,
    ): void => {
      if (quiet) return;
      if (
        !ds.some(
          (x) =>
            x.code === code &&
            x.span.start === span.start &&
            x.message === message,
        )
      )
        ds.push(
          finding(code, message, span, severity, related, [d.name], about),
        );
    };
    /** What is said of a resource that nobody has settled there. */
    const leftOpen = (
      name: string,
      r: Owned,
      at: LeftOpen["at"],
    ): LeftOpen => ({
      kind: "left-open",
      // What a result holds goes by the name of the result.
      name: nameOf(name),
      ...(/:Ok(\0|$)/.test(name) && { inResult: true }),
      resource: r.resource.name,
      within: d.name,
      isSome: !!r.collection,
      states: [...r.states].filter((t) => !r.resource.terminal.includes(t)),
      settled: [...r.resource.terminal],
      at,
    });
    const initial: State = new Map();
    for (const p of d.params) {
      const t = ir.types.get(nodeKey(p.type.span));
      const collection = resourceCollection(ir, t);
      const r =
        collection ??
        (t?.kind === "nominal" ? ir.symbols.get(t.id) : undefined);
      if (r?.kind === "resource") {
        used = true;
        if (p.mode === "value")
          emit("O001", `Resource ${p.name} requires take or borrow`, p.span);
        initial.set(p.name, {
          resource: r,
          states: new Set([r.initial]),
          moved: "no",
          borrow: isBorrow(p.mode),
          ...(p.mode === "borrow mut" ? { mutable: true } : {}),
          ...(collection ? { collection: true } : {}),
          origin: p.span,
        });
      }
    }
    function use(name: string, s: State, span: Span): Owned | undefined {
      const r = s.get(name);
      if (r?.iterating && !r.borrow)
        emit("O003", `${name} used while a loop settles its elements`, span, [
          r.origin,
        ]);
      if (r && r.moved !== "no")
        emit(
          "O003",
          `${name} used after ${r.moved === "maybe" ? "possible " : ""}ownership transfer`,
          span,
          [r.origin],
        );
      return r;
    }
    function checkExpr(e: Expr, s: State): void {
      if (e.kind === "name") use(e.name, s, e.span);
      for (const c of exprChildren(e)) checkExpr(c, s);
    }
    function exit(
      s: State,
      span: Span,
      kind: string,
      at: LeftOpen["at"],
    ): void {
      for (const [name, r] of s)
        if (!r.borrow) {
          const unfinished = [...r.states].filter(
            (t) => !r.resource.terminal.includes(t),
          );
          if (
            !obligationDischarged(
              r.states,
              r.resource.terminal,
              r.moved === "yes",
            )
          )
            emit(
              "O004",
              `${kind} may leave ${r.collection ? "elements of " : ""}${name.split("\0")[0]} unsettled in ${unfinished.join("|")}`,
              span,
              [r.origin],
              "error",
              leftOpen(name, r, at),
            );
        }
    }
    function cancel(s: State, span: Span): void {
      if (![...s.values()].some((r) => !r.borrow && r.moved !== "yes")) return;
      if (!d.cancel) {
        for (const [name, r] of s)
          if (!r.borrow && r.moved !== "yes")
            heldAtCancel(
              atCancel,
              // As it is called where it is taken out of a result.
              r.element ?? aliases.get(r.guard?.result ?? "") ?? nameOf(name),
              r,
            );
        obligations.set(
          "Cancellation cleanup is unspecified for owned resources",
          cancelOpen(d, atCancel),
        );
        return;
      }
      const cancelled = clone(s);
      // The handler takes over an interrupted loop's collection: its live
      // element joins the elements a loop over the collection still settles.
      for (const r of cancelled.values()) {
        delete r.iterating;
        if (r.collection && r.moved !== "no") r.goneBefore = true;
      }
      for (const [key, r] of cancelled)
        if (r.guard) {
          const alias = aliases.get(r.guard.result);
          if (alias) {
            cancelled.delete(key);
            put(cancelled, alias, takenOut(r));
          }
        }
      const after = walk(d.cancel, cancelled, true);
      if (after) exit(after, span, "Cancellation", { exit: "cancel" });
    }
    function walk(body: Stmt[], input: State, inCancel = false): State | null {
      let current: State | null = clone(input);
      const introduced = new Set<string>();
      for (const [place, s] of body.entries()) {
        steps++;
        if (!current) break;
        onPlace?.(body, place, current, inCancel);
        const state: State = current;
        if (!inCancel) cancel(state, s.span);
        const isOverGone =
          inCancel &&
          s.kind === "for" &&
          s.count.kind === "name" &&
          state.get(s.count.name)?.goneBefore;
        if (!isOverGone) for (const e of expressions(s)) checkExpr(e, state);
        if ("binding" in s) rebound(state, s.binding);
        else if ("name" in s) rebound(state, s.name);
        switch (s.kind) {
          case "own": {
            used = true;
            const resource = ownedResource(ir, s);
            if (resource) {
              if (state.has(s.name))
                emit(
                  "O007",
                  `Owned identity ${s.name} cannot be rebound`,
                  s.span,
                );
              put(state, s.name, {
                resource,
                states: new Set([resource.initial]),
                moved: "no",
                borrow: false,
                origin: s.span,
              });
              introduced.add(s.name);
            }
            break;
          }
          case "transition": {
            // Cancellation handler transitions are conditional on acquisition
            // and caller ownership (docs/support.md): a borrowed or already
            // transferred resource is skipped, as in flow exploration.
            if (inCancel) {
              const held = state.get(s.name);
              if (!held || held.borrow || held.moved === "yes") break;
            }
            const r = inCancel ? state.get(s.name) : use(s.name, state, s.span);
            if (!r) {
              if (!inCancel)
                emit("O003", `No owned resource ${s.name}`, s.span);
              break;
            }
            if (r.collection) {
              emit(
                "O007",
                `Transition the elements of ${s.name} in a for loop over it`,
                s.span,
                [r.origin],
              );
              break;
            }
            if (r.borrow)
              emit(
                "O005",
                `Cannot mutate borrowed resource ${s.name}`,
                s.span,
                [r.origin],
              );
            if (!r.resource.states.includes(s.state))
              emit("R002", `Unknown lifecycle state ${s.state}`, s.span, [
                r.resource.span,
              ]);
            for (const from of r.states)
              if (
                !r.resource.transitions.some(
                  (t) => t.from === from && t.to === s.state,
                )
              )
                emit(
                  "R002",
                  `Illegal transition ${s.name}: ${from} -> ${s.state}${inCancel ? " (during cancellation cleanup)" : ""}`,
                  s.span,
                  [r.resource.span],
                );
            r.states = new Set([s.state]);
            break;
          }
          case "move": {
            const r = use(s.name, state, s.span);
            if (r) {
              if (r.borrow)
                emit("O005", `Cannot transfer borrowed ${s.name}`, s.span);
              r.moved = "yes";
              obligations.set(
                `Transfer ${s.name} has no receiver/settlement summary`,
                [{ kind: "moved", of: d.id, span: s.span, what: s.name }],
              );
            }
            break;
          }
          case "invoke": {
            const id = ir.info.get(nodeKey(s.span))?.target,
              target = id ? ir.symbols.get(id) : undefined;
            // A resource passed by take or borrow mut is exclusive to that
            // argument; the same name in a second argument would alias it.
            const passed = new Map<
              string,
              { count: number; exclusive: boolean }
            >();
            for (const a of s.args)
              if (a.expr.kind === "name") {
                const p = passed.get(a.expr.name) ?? {
                  count: 0,
                  exclusive: false,
                };
                p.count++;
                p.exclusive ||= a.mode !== "borrow";
                passed.set(a.expr.name, p);
              }
            for (let i = 0; i < s.args.length; i++) {
              const a = s.args[i]!;
              if (a.expr.kind !== "name") continue;
              const r = use(a.expr.name, state, a.expr.span);
              if (!r) continue;
              const aliasing = passed.get(a.expr.name)!;
              if (aliasing.exclusive && aliasing.count > 1) {
                aliasing.count = 0; // report each aliased resource once
                emit(
                  "O005",
                  `${a.expr.name} is passed twice while mutably borrowed or transferred`,
                  a.expr.span,
                  [r.origin],
                );
              }
              if (a.mode === "borrow mut" && r.borrow && !r.mutable)
                emit(
                  "O005",
                  `Cannot mutably borrow read-only borrowed ${a.expr.name}`,
                  a.expr.span,
                  [r.origin],
                );
              if (a.mode === "value")
                emit(
                  "O007",
                  `Resource ${a.expr.name} cannot be copied`,
                  a.expr.span,
                  [r.origin],
                );
              if ([...r.states].some((state) => state !== r.resource.initial))
                emit(
                  "R003",
                  `${target?.name ?? "Callee"} expects ${r.resource.name}.${r.resource.initial}`,
                  a.expr.span,
                  [r.resource.span],
                );
              const lent = target && callable(target) ? target.params[i] : null;
              if (target && callable(target) && lent && isBorrow(lent.mode)) {
                const about = r.element ?? a.expr.name;
                takes.push(
                  target.kind === "op"
                    ? { ...givingBack(target, lent), about }
                    : { flow: target.id, input: lent.name, about },
                );
              }
              if (a.mode === "take") {
                if (r.borrow)
                  emit(
                    "O005",
                    `Cannot transfer borrowed ${a.expr.name}`,
                    a.expr.span,
                    [r.origin],
                  );
                r.moved = "yes";
                if (target && callable(target)) {
                  const parameter = target.params[i];
                  let settled = false,
                    open: Open[] = [];
                  if (target.kind === "flow") {
                    const isUnderWay = active.has(target.id);
                    settled = analyse(target);
                    for (const assumption of inheritedAssumptions.get(
                      target.id,
                    ) ?? [])
                      assumptions.add(assumption);
                    takes.push({ flow: target.id });
                    open = [
                      {
                        kind: isUnderWay ? "handed-round" : "handed-open",
                        of: target.id,
                        span: target.nameSpan ?? target.span,
                        what: a.expr.name,
                      },
                    ];
                  } else if (target.kind === "op" && parameter) {
                    const declared = target.meta.settles
                        .filter((x) => x.param === parameter.name)
                        .flatMap((x) => x.outcomes),
                      outcomes = endsOf(ir, target),
                      ends = [...outcomes, "Cancelled"],
                      missing = ends.filter((o) => !declared.includes(o));
                    settled = !missing.length;
                    open = [
                      {
                        kind: "handed-over",
                        of: target.id,
                        span:
                          clauseSpan(target, "settles", parameter.name) ??
                          target.nameSpan ??
                          target.span,
                        what: declared.length
                          ? `${parameter.name} on (${missing.join(", ")})`
                          : parameter.name,
                        write: `settles ${parameter.name} on (${ends.join(", ")})`,
                      },
                    ];
                    if (settled) {
                      assumptions.add(
                        `Trusted ${target.name}.${parameter.name} settlement on ${[...outcomes, "Cancelled"].join(", ")}`,
                      );
                      takes.push(settling(ir, target, parameter.name));
                    }
                  }
                  if (!settled) {
                    obligations.set(
                      `${a.expr.name} obligation transferred to ${target.name}; settlement is not established on every outcome/cancellation`,
                      open,
                    );
                    emit(
                      "O006",
                      `Transfer to ${target.name} preserves an unresolved cleanup obligation for ${a.expr.name}`,
                      s.span,
                      [target.span],
                      "warning",
                    );
                  }
                } else
                  obligations.set(
                    `Unknown receiver owns obligation for ${a.expr.name}`,
                    [],
                  );
              }
            }
            const returned =
              target && callable(target)
                ? resourceResult(ir, ir.types.get(nodeKey(target.result.span)))
                : null;
            if (returned) {
              used = true;
              if (target?.kind === "op" && target.meta.creates)
                takes.push(creating(target, returned));
              if (
                target &&
                callable(target) &&
                target.kind === "op" &&
                !target.meta.creates
              )
                obligations.set(
                  `${target.name} must declare creates result or define resource-return provenance`,
                  [
                    {
                      ...creating(target, returned),
                      kind: "not-new",
                      span: target.result.span,
                      write: "creates result",
                    },
                  ],
                );
              if (!s.binding)
                emit(
                  "O004",
                  "Returned owned resource is discarded",
                  s.span,
                  [],
                  "error",
                  target && {
                    kind: "thrown-away",
                    calls: target.name,
                    resource: returned.resource.name,
                    isSome: returned.collection,
                    ...(returned.wrapped && { inResult: true }),
                    settled: [...returned.resource.terminal],
                  },
                );
              else
                put(state, returned.wrapped ? s.binding + ":Ok" : s.binding, {
                  resource: returned.resource,
                  states: new Set([returned.resource.initial]),
                  moved: "no",
                  borrow: false,
                  origin: s.span,
                  // A created List<R>: settled element by element, like an
                  // owned List<R> parameter.
                  ...(returned.collection ? { collection: true } : {}),
                  ...(returned.wrapped
                    ? { guard: { result: s.binding, tag: "Ok" } }
                    : {}),
                });
            }
            break;
          }
          case "let": {
            const t = ir.info.get(nodeKey(s.expr.span))?.type;
            if (
              (t?.kind === "nominal" &&
                ir.symbols.get(t.id)?.kind === "resource") ||
              resourceCollection(ir, t)
            )
              emit(
                "O007",
                "Resource aliases are unsupported; use explicit take/return",
                s.span,
              );
            break;
          }
          case "if": {
            if (s.test.kind === "literal" && typeof s.test.value === "boolean")
              current = walk(s.test.value ? s.yes : s.no, state, inCancel);
            else
              current = join(
                walk(s.yes, state, inCancel),
                walk(s.no, state, inCancel),
              );
            break;
          }
          case "parallel": {
            if (s.each) {
              // Every iteration runs at once: each owns only its element,
              // and an outer resource is shared, so only read-borrowed.
              for (const b of s.body)
                if (b.kind === "invoke")
                  for (const a of b.args)
                    if (
                      a.expr.kind === "name" &&
                      a.expr.name !== s.each.name &&
                      state.has(a.expr.name) &&
                      a.mode !== "borrow"
                    )
                      emit(
                        "O005",
                        `${a.expr.name} is used by every iteration of a parallel for while mutably borrowed or transferred`,
                        a.expr.span,
                        [state.get(a.expr.name)!.origin],
                      );
              // Otherwise ownership is a loop's: elements in turn.
              current = walk(
                [
                  {
                    kind: "for",
                    name: s.each.name,
                    count: s.each.count,
                    body: s.body,
                    span: s.span,
                  },
                ],
                state,
                inCancel,
              );
              break;
            }
            // Branches run at once: a resource two branches use must only
            // be read-borrowed by both. Otherwise the branches act as in
            // sequence, each call checked against the state before it.
            const shared = new Map<
              string,
              { branches: number; exclusive: boolean }
            >();
            for (const b of s.body) {
              // A branch block's calls count as its own, wherever they are.
              const calls = b.kind === "branch" ? callsIn(b.body) : [b];
              const mine = new Map<string, boolean>();
              for (const call of calls)
                if (call.kind === "invoke")
                  for (const a of call.args)
                    if (a.expr.kind === "name" && state.has(a.expr.name))
                      mine.set(
                        a.expr.name,
                        (mine.get(a.expr.name) ?? false) || a.mode !== "borrow",
                      );
              for (const [name, exclusive] of mine) {
                const u = shared.get(name) ?? { branches: 0, exclusive: false };
                u.branches++;
                u.exclusive ||= exclusive;
                shared.set(name, u);
              }
            }
            for (const [name, u] of shared)
              if (u.branches > 1 && u.exclusive)
                emit(
                  "O005",
                  `${name} is used by two parallel branches while mutably borrowed or transferred`,
                  s.span,
                  [state.get(name)!.origin],
                );
            current = walk(s.body, state, inCancel);
            break;
          }
          case "branch":
            // A branch block acts on the state in turn, as a call branch.
            current = walk(s.body, state, inCancel);
            break;
          case "select": {
            // One arm runs.
            let merged: State | null = null;
            for (const arm of s.arms)
              merged = join(merged, walk(arm.body, clone(state), inCancel));
            current = merged;
            break;
          }
          case "match": {
            let merged: State | null = null;
            for (const arm of s.arms) {
              const branch = clone(state);
              rebound(branch, arm.binding);
              if (s.expr.kind === "name") {
                for (const [key, r] of [...branch])
                  if (r.guard?.result === s.expr.name) {
                    branch.delete(key);
                    if (r.guard.tag === arm.tag && arm.binding) {
                      put(branch, arm.binding, takenOut(r));
                    }
                  }
              }
              merged = join(merged, walk(arm.body, branch, inCancel));
            }
            current = merged;
            break;
          }
          case "for":
          case "retry":
          case "while": {
            const count = s.kind === "while" ? s.bound : s.count;
            if (count?.kind === "literal" && count.value === 0n) {
              if (s.kind === "while") takes.push(inRounds(ir, d, count));
              break;
            }
            // Every iteration starts from the join of the loop entry and
            // the states earlier iterations leave behind. The domain is
            // finite (lifecycle state sets and transfer flags of the outer
            // resources), so this fixpoint is reached; findings come from
            // the final walk, which covers every iteration's entry state.
            // `for x in list` over an owned collection binds each element
            // as x, starting in the element's initial state or, in a
            // cancellation handler, any state an interrupted iteration left
            // a live element in; the loop consumes the collection.
            const listed =
              s.kind === "for" && s.count.kind === "name"
                ? s.count.name
                : undefined;
            const list = listed ? state.get(listed) : undefined;
            let element: Owned | undefined;
            if (listed && list?.collection) {
              element = {
                resource: list.resource,
                states: new Set([list.resource.initial]),
                moved: list.goneBefore ? list.moved : "no",
                borrow: list.borrow,
                ...(list.mutable ? { mutable: true } : {}),
                origin: s.span,
                element: listed,
              };
              for (const [key, r] of [...state])
                if (r.element === listed) {
                  if (r.moved !== "yes")
                    for (const t of r.states) element.states.add(t);
                  state.delete(key);
                }
              list.iterating = true;
            }
            const enter = (e: State): State => {
              if (!element || s.kind !== "for") return e;
              const withElement = clone(e);
              put(withElement, s.name, {
                ...element,
                states: new Set(element.states),
              });
              return withElement;
            };
            const outer = new Set(state.keys());
            // Also what was there before and has lost its name meanwhile.
            const isOuter = (key: string, { origin }: Owned) =>
              outer.has(key) ||
              (key.includes("\0") &&
                (origin.start < s.span.start || origin.start >= s.span.end));
            const outerOnly = (after: State | null): State | null => {
              for (const [key, r] of after ?? [])
                if (!isOuter(key, r)) after!.delete(key);
              return after;
            };
            const height =
              1 +
              [...state.values()].reduce(
                (n, r) => n + r.resource.states.length + 2,
                0,
              );
            // One iteration from `from`: findings are reported, a body-local
            // resource left unsettled at its end is O004, and only the outer
            // resources flow on.
            const iteration = (from: State): State | null => {
              const after = walk(s.body, enter(from), inCancel);
              if (after)
                for (const [name, r] of after)
                  if (
                    !isOuter(name, r) &&
                    !r.borrow &&
                    !obligationDischarged(
                      r.states,
                      r.resource.terminal,
                      r.moved === "yes",
                    )
                  )
                    emit(
                      "O004",
                      `Iteration may leave ${name.split("\0")[0]} unsettled`,
                      s.span,
                      [r.origin],
                      "error",
                      leftOpen(name, r, { exit: "round" }),
                    );
              return outerOnly(after);
            };
            // Every later iteration starts from the join of `from` and the
            // states earlier iterations leave behind. The domain is finite
            // (lifecycle state sets and transfer flags of the outer
            // resources), so this fixpoint is reached; findings come from
            // the final walk, which covers every iteration's entry state.
            const fixpoint = (from: State) => {
              let entry = from;
              for (let round = 0; ; round++) {
                quiet++;
                const next = join(
                  entry,
                  outerOnly(walk(s.body, enter(entry), inCancel)),
                );
                quiet--;
                if (!next || sameState(next, entry)) break;
                if (round > height) {
                  const text = "Loop ownership states did not stabilise";
                  obligations.set(text, noted([text]));
                  break;
                }
                entry = next;
              }
              return { entry, after: iteration(entry) };
            };
            // A while loop may stop after any iteration, so it takes the
            // fixpoint below.
            const literal =
              !element &&
              s.kind !== "while" &&
              s.count.kind === "literal" &&
              typeof s.count.value === "bigint"
                ? s.count.value
                : null;
            if (literal !== null) {
              // A literal count runs exactly that many iterations (retry: at
              // most that many, leaving after any of them). Each one starts
              // from the previous one's end; once a state repeats, the rest
              // are identical, and a run longer than the domain's height
              // falls back to the fixpoint for its remaining iterations.
              let from: State | null = state,
                left = literal,
                leaves: State | null = null;
              for (let k = 0; from && left > 0n; k++, left--) {
                if (k > height) {
                  const rest = fixpoint(from);
                  from = rest.after;
                  leaves = join(leaves, rest.after);
                  break;
                }
                const out = iteration(from);
                leaves = join(leaves, out);
                const repeated = !out || sameState(out, from);
                from = out;
                if (repeated) break;
              }
              current = s.kind === "retry" ? leaves : from;
            } else {
              // Any other count may also skip the body.
              const loop = fixpoint(state);
              current = join(loop.entry, loop.after);
            }
            const consumed = listed && element ? current?.get(listed) : null;
            if (consumed) {
              delete consumed.iterating;
              if (element!.moved !== "yes") delete consumed.goneBefore;
              if (!consumed.borrow) consumed.moved = "yes";
            }
            break;
          }
          case "try": {
            // Like match r { Ok(name) => continue, _ => propagate r }: the
            // error path leaves the flow with everything else still owned.
            const result = s.expr.kind === "name" ? s.expr.name : null,
              failed = clone(state);
            for (const [key, r] of [...failed])
              if (r.guard && r.guard.result === result) failed.delete(key);
            exit(failed, s.span, inCancel ? "Cancellation return" : "Return", {
              exit: inCancel ? "cancel" : "error",
            });
            for (const [key, r] of [...state])
              if (r.guard && r.guard.result === result) {
                state.delete(key);
                put(state, s.name, takenOut(r));
              }
            break;
          }
          case "return":
          case "propagate": {
            const mark = (e: Expr): void => {
              if (e.kind === "name")
                for (const [key, r] of state) {
                  // Itself, or a result, and with it what it holds.
                  if (
                    key !== e.name &&
                    r.guard?.result !== e.name &&
                    r.from !== e.name
                  )
                    continue;
                  if (r.borrow)
                    emit(
                      "O005",
                      `Borrowed ${e.name} escapes through return`,
                      s.span,
                      [r.origin],
                    );
                  else r.moved = "yes";
                }
              if (e.kind === "call" && !ir.info.get(nodeKey(e.span))?.target)
                for (const a of e.args) mark(a.expr);
            };
            mark(s.expr);
            exit(state, s.span, inCancel ? "Cancellation return" : "Return", {
              exit: inCancel ? "cancel" : "return",
              ...((s.expr.kind === "name" ||
                (s.expr.kind === "call" &&
                  !ir.info.get(nodeKey(s.expr.span))?.target)) && {
                gives: s.expr.name,
              }),
            });
            current = null;
            break;
          }
          case "unknown":
            obligations.set(s.reason, []);
            break;
        }
      }
      if (current) {
        onPlace?.(body, body.length, current, inCancel);
        if (!inCancel) cancel(current, body.at(-1)?.span ?? d.span);
        for (const name of introduced) {
          const r = current.get(name);
          if (
            r &&
            !r.borrow &&
            !obligationDischarged(
              r.states,
              r.resource.terminal,
              r.moved === "yes",
            )
          )
            emit(
              "O004",
              `Scope exit may leave ${name} unsettled`,
              body.at(-1)?.span ?? d.span,
              [r.origin],
              "error",
              leftOpen(name, r, { exit: "block" }),
            );
          current.delete(name);
        }
      }
      return current;
    }
    if (d.body) {
      const end = walk(d.body, initial);
      if (end) exit(end, d.span, "Flow exit", { exit: "end" });
    }
    const ok =
      !blocked.has(d.id) &&
      !ds.some((x) => x.severity === "error") &&
      !obligations.size;
    verified.set(d.id, ok);
    inheritedAssumptions.set(d.id, [...assumptions]);
    rests.set(d.id, takes);
    active.delete(d.id);
    if (used || ds.length || obligations.size)
      results.push(
        result(ir, d.id + "/ownership", "ownership-lifecycle", {
          outcome: ds.some((x) => x.severity === "error")
            ? "counterexample"
            : ok
              ? "established"
              : "inconclusive",
          completion:
            blocked.has(d.id) || obligations.size ? "incomplete" : "complete",
          method: "abstract_interpretation",
          diagnostics: ds,
          assumptions: [...assumptions],
          takes: [],
          outstandingObligations: [...obligations.keys()],
          open: [
            ...(blocked.has(d.id) ? causes(d.id) : []),
            // Two can say the same: one operation that is handed two files.
            ...new Map(
              [...obligations.values()].flat().map((one) => [json(one), one]),
            ).values(),
          ],
          witnessOrDerivation: {
            subset:
              "single owner; lexical read and mutable borrows; branch state unions; every explicit exit; loop fixpoint over lifecycle states",
            candidate: "conservative paths; no satisfiability proof",
          },
        }),
      );
    return ok;
  }
  for (const d of ir.declarations) if (d.kind === "flow") analyse(d);
  // Once all are known, in whichever order one comes to another.
  for (const one of results)
    one.takes = takenThrough(rests, one.propertyId.replace(/\/ownership$/, ""));
  ir.measurements.ownershipStatements = steps;
  return results;
}

/** Every call in `body`, nested blocks included. */
function callsIn(body: readonly Stmt[]): Stmt[] {
  return body.flatMap((s) => [
    ...(s.kind === "invoke" ? [s] : []),
    ...blocks(s).flatMap(callsIn),
  ]);
}
