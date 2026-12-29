// SPDX-License-Identifier: MIT
import type { Span } from "../shared/identity.js";
export interface Located {
  span: Span;
}
export interface TypeRef extends Located {
  name: string;
  args: TypeRef[];
}
/** Passing mode. `borrow` reads the resource; `borrow mut` may also change
 * its data (state effects) but never its lifecycle state or ownership. */
export type PassMode = "value" | "take" | "borrow" | "borrow mut";
export const passModes: readonly PassMode[] = [
  "value",
  "take",
  "borrow",
  "borrow mut",
];
export const isBorrow = (mode: PassMode): boolean =>
  mode === "borrow" || mode === "borrow mut";
export interface Arg {
  mode: PassMode;
  expr: Expr;
}
export type Expr = Located &
  (
    | {
        kind: "literal";
        value: bigint | boolean | string | null;
        /** A duration literal such as `30min`; `value` is in milliseconds. */
        duration?: true;
      }
    /** `nameSpan`: the word itself, where brackets stand around it. */
    | { kind: "name"; name: string; nameSpan?: Span }
    | { kind: "field"; base: Expr; name: string }
    | { kind: "index"; base: Expr; index: Expr }
    /** `xs[from..to]`, either bound optional: the elements from `from`
     * (default 0) up to but not including `to` (default the count). */
    | { kind: "slice"; base: Expr; from: Expr | null; to: Expr | null }
    | {
        kind: "quantifier";
        op: "all" | "any";
        binder: MachineIndex;
        body: Expr;
      }
    | {
        kind: "call";
        name: string;
        /** Where it begins, if brackets stand around all of it. */
        nameSpan?: Span;
        args: Arg[];
        /** The receiver of `a.f.m(x)` (`a.f`) or of a method called on any
         * other value (`s.slice(0, 1).contains(x)`); a call on a local alone
         * (`a.m(x)`) names it in `name`. */
        receiver?: Expr;
      }
    | {
        kind: "record";
        name: string;
        fields: { name: string; value: Expr }[];
        /** `..base` copies every field the literal does not set. */
        base?: Expr;
      }
    | { kind: "list"; items: Expr[] }
    | { kind: "unary"; op: string; expr: Expr }
    | { kind: "binary"; op: string; left: Expr; right: Expr }
    | { kind: "unknown"; reason: string }
    | { kind: "if"; test: Expr; yes: Expr; no: Expr }
    | { kind: "match"; expr: Expr; arms: ExprArm[] }
  );
/** One `tag(binding) => value` arm of a match expression. */
export interface ExprArm extends Located {
  tag: string;
  binding: string | null;
  bindingSpan?: Span;
  value: Expr;
}
export interface Param extends Located {
  name: string;
  nameSpan?: Span;
  type: TypeRef;
  mode: Arg["mode"];
}
export interface CostAnnotation extends Located {
  kind: "cost" | "overhead" | "budget";
  metric: string;
  quality: "exact" | "upper";
  expr: Expr;
}
export interface Meta {
  clauses?: {
    kind: string;
    span: Span;
    /** The input that a `bound` or a `settles` is about, and its word. */
    input?: { name: string; span: Span };
  }[];
  effects: string[];
  effectSpans?: Span[];
  costs: CostAnnotation[];
  bounds: Record<string, bigint>;
  requires: Expr[];
  ensures: Expr[];
  settles: { param: string; outcomes: string[] }[];
  stable: boolean;
  creates: boolean;
  atomic?: boolean;
  /** `timeout 5s` on an op: it takes at most 5s, failing with Timeout. */
  timeout?: { expr: Expr; span: Span };
  /** `deadline 30s` on a flow: its time budget. */
  deadline?: { expr: Expr; span: Span };
  protocol?: {
    machine: string;
    submit: string;
    outcomes: { value: Expr; guard: Expr; span: Span }[];
    span: Span;
  };
}
/** A callable's cost clauses, with `timeout d` read as `cost time upper d`
 * and `deadline d` as `budget time <= d`. */
export function costClauses(m: Meta): CostAnnotation[] {
  const time = (
    kind: "cost" | "budget",
    clause: { expr: Expr; span: Span },
  ): CostAnnotation => ({
    kind,
    metric: "time",
    quality: "upper",
    expr: clause.expr,
    span: clause.span,
  });
  return [
    ...m.costs,
    ...(m.timeout ? [time("cost", m.timeout)] : []),
    ...(m.deadline ? [time("budget", m.deadline)] : []),
  ];
}
/** One arm of a `select`: a receive binding `name` (an Option, as `recv`
 * binds), or a send of `value`; then its statements. */
export type SelectArmHead = (
  | { op: "recv"; channel: string; name: string; nameSpan?: Span }
  | { op: "send"; channel: string; value: Expr }
) & { channelSpan?: Span };
export type SelectArm = SelectArmHead & {
  body: Stmt[];
  bodySpan?: Span;
  span: Span;
};
export type Stmt = Located & {
  bodySpan?: Span;
  yesSpan?: Span;
  noSpan?: Span;
} & (
    | {
        kind: "let";
        name: string;
        nameSpan?: Span;
        expr: Expr;
        mutable?: boolean;
        /** `let x: T = e;` states the local's type. */
        type?: TypeRef;
      }
    /** `name = expr;` replaces the value of a `let mut` local. */
    | { kind: "assign"; name: string; expr: Expr; nameSpan?: Span }
    /** `let name = result?;` binds the Ok payload or passes the error on. */
    | { kind: "try"; name: string; expr: Expr; nameSpan?: Span }
    | {
        kind: "invoke";
        name: string;
        args: Arg[];
        binding: string | null;
        bindingSpan?: Span;
        nameSpan?: Span;
      }
    | { kind: "if"; test: Expr; yes: Stmt[]; no: Stmt[] }
    | {
        kind: "match";
        expr: Expr;
        arms: {
          tag: string;
          binding: string | null;
          bindingSpan?: Span;
          body: Stmt[];
          bodySpan?: Span;
          span: Span;
        }[];
      }
    | {
        kind: "for";
        name: string;
        count: Expr;
        body: Stmt[];
        nameSpan?: Span;
      }
    /** Repeats while `test` holds; `bound` caps the iterations it may take. */
    | { kind: "while"; test: Expr; bound: Expr | null; body: Stmt[] }
    | {
        kind: "retry";
        count: Expr;
        outcome: string;
        /** `backoff 1s..30s`: wait base, doubling up to cap, between attempts. */
        backoff?: { base: Expr; cap?: Expr; span: Span };
        /** `within 15min`: no attempt starts once this much time has passed. */
        within?: { expr: Expr; span: Span };
        body: Stmt[];
      }
    | { kind: "return" | "propagate" | "assert"; expr: Expr }
    /** `branch { ... }`: one branch of a parallel block that runs its own
     * statements, interleaved with the other branches. */
    | { kind: "branch"; body: Stmt[] }
    /** `send ch(v);`: puts v in the channel, waiting while it is full. */
    | { kind: "send"; channel: string; value: Expr; channelSpan?: Span }
    /** `close ch;`: no more sends; receivers end once it is drained. */
    | { kind: "close"; channel: string; channelSpan?: Span }
    /** `recv ch as x;`: takes one value, waiting while the channel is empty
     * and open; `x` is `Some(value)`, or `None` once it is closed and
     * drained. */
    | {
        kind: "recv";
        channel: string;
        name: string;
        channelSpan?: Span;
        nameSpan?: Span;
      }
    /** `select { recv a as x => { ... } send b(v) => { ... } }`: waits until
     * one arm's channel operation can go on, then runs one such arm. */
    | { kind: "select"; arms: SelectArm[] }
    /** `parallel { call a() as x; call b() as y; }`: each statement is a
     * branch; the branches run at once and the block ends when all have. */
    | {
        kind: "parallel";
        body: Stmt[];
        /** `parallel for x in xs { call g(x) as r; }`: one call per element
         * (or index), all at once; r is Ok, or the error of a failing call. */
        each?: { name: string; count: Expr; nameSpan?: Span };
      }
    | {
        kind: "own";
        name: string;
        resource: string;
        nameSpan?: Span;
        resourceSpan?: Span;
      }
    | { kind: "move"; name: string; nameSpan?: Span }
    | {
        kind: "transition";
        name: string;
        state: string;
        nameSpan?: Span;
        stateSpan?: Span;
      }
    | { kind: "unknown"; reason: string; reasonSpan?: Span }
  );
export interface BaseDecl extends Located {
  nameSpan?: Span;
  name: string;
  id: string;
}
export interface TypeDecl extends BaseDecl {
  kind: "type";
  /** Set for `type Name = Target;`: a transparent alias. Its uses resolve to
   * the target type, and it has no fields or variants of its own. */
  alias?: TypeRef;
  /** `type U32 = Nat in 0..4294967295;`: the values an Int or Nat alias
   * holds; arithmetic on them is checked against it. */
  range?: { min: bigint; max: bigint; span: Span };
  /** Type parameters of a generic declaration, `type Page<T> = ...`. */
  typeParams?: string[];
  fields: { name: string; type: TypeRef; span: Span }[] | null;
  variants: { name: string; payload: TypeRef | null; span: Span }[];
}
export interface Resource extends BaseDecl {
  kind: "resource";
  states: string[];
  initial: string;
  terminal: string[];
  transitions: { from: string; to: string }[];
}
export interface Callable extends BaseDecl {
  kind: "op" | "flow" | "rule";
  /** Type parameters of a generic operation, `op first<T>(...)`. */
  typeParams?: string[];
  params: Param[];
  paramsSpan?: Span;
  result: TypeRef;
  meta: Meta;
  body: Stmt[] | null;
  bodySpan?: Span;
  expr: Expr | null;
  cancel: Stmt[] | null;
  cancelSpan?: Span;
  /** A member op of an interface or impl: the container's id and the
   * member's own name (the callable's name is `Owner.member`). */
  member?: { of: string; name: string };
}
/** A parameter named result owns its bound, like any other parameter. */
export function declaredResultBound(d: Callable): bigint | undefined {
  const bound = d.meta.bounds.result;
  if (bound === undefined || d.params.some((p) => p.name === "result"))
    return undefined;
  return bound;
}
/** `interface Sink { op build(...) -> T ...; }`: required operations and
 * their contracts, which every implementation must conform to. */
export interface Interface extends BaseDecl {
  kind: "interface";
  members: Callable[];
}
/** `impl Sink for HttpSink { op build(...) -> T ...; }` */
export interface Impl extends BaseDecl {
  kind: "impl";
  interface: string;
  interfaceSpan: Span;
  target: string;
  targetSpan: Span;
  members: Callable[];
}
/** An index binder `w in workers`: w ranges over 0..size-1. */
export interface MachineIndex extends Located {
  name: string;
  nameSpan?: Span;
  size: Expr;
}
export interface Machine extends BaseDecl {
  kind: "machine";
  /** Scope parameters `machine Pool(workers: Nat = 3)`: fixed per check. */
  params?: { name: string; value: bigint; span: Span }[];
  states: {
    name: string;
    /** `state busy[workers]: Bool`: one element per index 0..size-1. */
    size?: Expr;
    type: TypeRef;
    min: bigint | null;
    max: bigint | null;
    minSpan?: Span;
    maxSpan?: Span;
    init: Expr;
    /** `timer t upto 30min`: a Duration that grows as time passes. */
    timer?: true;
    /** Enum domain (variant names) of a lowered state; never in source. */
    values?: string[];
    /** `state w: List<Nat> in 0..7 max 4 = [];`: a list of at most `max`
     * elements (machine-lists.ts); `min`/`max` are its elements' range. */
    length?: { max: bigint; span: Span };
    span: Span;
  }[];
  /** `clock 5min [when guard];`: time passes in steps of `step` ms, by an
   * implicit fair `tick` event enabled while `guard` holds. */
  clock?: { step: bigint; stepSpan: Span; guard?: Expr; span: Span };
  events: {
    name: string;
    params?: MachineIndex[];
    /** `fair event`: weakly fair, so if it stays enabled it eventually happens. */
    fair?: boolean;
    guard: Expr;
    updates: { name: string; index?: Expr; expr: Expr; span: Span }[];
    span: Span;
  }[];
  invariants: {
    name: string;
    params?: MachineIndex[];
    expr: Expr;
    span: Span;
    /** A List state's bound obligation, over its length state `count` in
     * 0..`most`: proved before any search when its final expression holds
     * at every length (machine-list-proof.ts). */
    lengthBound?: { count: string; most: bigint };
  }[];
  /** `eventually name [after p] = q;`: whenever p holds (or from the start
   * without `after`), q holds then or in a later state. */
  liveness?: {
    name: string;
    params?: MachineIndex[];
    after?: Expr;
    expr: Expr;
    span: Span;
  }[];
}
export type Decl = TypeDecl | Resource | Callable | Machine | Interface | Impl;
export interface Parsed {
  declarations: Decl[];
  imports: { path: string; span: Span }[];
}
/** The match arm tag that covers every outcome no other arm names. */
export const wildcard = "_";
/** The fields of one path share a place: for `p.items` in `p.items.count` this
 * is the key of the whole, and what is kept under it is said of the whole. */
export const nodeKey = (s: Span): string => `${s.file}:${s.start}:${s.end}`;
export function exprChildren(e: Expr): Expr[] {
  switch (e.kind) {
    case "literal":
    case "name":
    case "unknown":
      return [];
    case "field":
      return [e.base];
    case "index":
      return [e.base, e.index];
    case "slice":
      return [e.base, ...(e.from ? [e.from] : []), ...(e.to ? [e.to] : [])];
    case "quantifier":
      return [e.body];
    case "call":
      return [
        ...(e.receiver ? [e.receiver] : []),
        ...e.args.map((a) => a.expr),
      ];
    case "record":
      return [...e.fields.map((f) => f.value), ...(e.base ? [e.base] : [])];
    case "list":
      return e.items;
    case "unary":
      return [e.expr];
    case "binary":
      return [e.left, e.right];
    case "if":
      return [e.test, e.yes, e.no];
    case "match":
      return [e.expr, ...e.arms.map((a) => a.value)];
  }
}
export function expressions(s: Stmt): Expr[] {
  switch (s.kind) {
    case "let":
    case "assign":
    case "try":
    case "return":
    case "propagate":
    case "assert":
    case "match":
      return [s.expr];
    case "invoke":
      return s.args.map((a) => a.expr);
    case "send":
      return [s.value];
    case "select":
      return s.arms.flatMap((a) => (a.op === "send" ? [a.value] : []));
    case "if":
      return [s.test];
    case "while":
      return s.bound ? [s.test, s.bound] : [s.test];
    case "for":
      return [s.count];
    case "parallel":
      return s.each ? [s.each.count] : [];
    case "retry":
      return [
        s.count,
        ...(s.backoff ? [s.backoff.base] : []),
        ...(s.backoff?.cap ? [s.backoff.cap] : []),
        ...(s.within ? [s.within.expr] : []),
      ];
    default:
      return [];
  }
}
/** Locals that `body` assigns anywhere inside it, nested blocks included. */
export function assignedNames(body: Stmt[]): Set<string> {
  const names = new Set<string>();
  const visit = (statements: Stmt[]): void => {
    for (const s of statements) {
      if (s.kind === "assign") names.add(s.name);
      for (const b of blocks(s)) visit(b);
    }
  };
  visit(body);
  return names;
}
/** The locals that a block binds, and the blocks in it. */
export function boundNames(body: Stmt[]): Set<string> {
  const names = new Set<string>();
  const visit = (statements: Stmt[]): void => {
    for (const s of statements) {
      switch (s.kind) {
        case "let":
        case "try":
        case "own":
        case "recv":
        case "for":
          names.add(s.name);
          break;
        case "invoke":
          if (s.binding) names.add(s.binding);
          break;
        case "match":
          for (const { binding } of s.arms) if (binding) names.add(binding);
          break;
        case "select":
          for (const arm of s.arms) if (arm.op === "recv") names.add(arm.name);
          break;
      }
      for (const b of blocks(s)) visit(b);
    }
  };
  visit(body);
  return names;
}
export function blocks(s: Stmt): Stmt[][] {
  switch (s.kind) {
    case "if":
      return [s.yes, s.no];
    case "select":
      return s.arms.map((a) => a.body);
    case "match":
      return s.arms.map((a) => a.body);
    case "for":
    case "retry":
    case "parallel":
    case "while":
    case "branch":
      return [s.body];
    default:
      return [];
  }
}
/** Every guard, update, rule and index expression of a machine. */
export function machineExpressions(m: Machine): Expr[] {
  return [
    ...m.events.flatMap((e) => [
      e.guard,
      ...e.updates.flatMap((u) => (u.index ? [u.index, u.expr] : [u.expr])),
    ]),
    ...m.invariants.map((i) => i.expr),
    ...(m.clock?.guard ? [m.clock.guard] : []),
    ...(m.liveness ?? []).flatMap((l) =>
      l.after ? [l.after, l.expr] : [l.expr],
    ),
  ];
}
/** The name of every type a declaration writes: its signatures, fields,
 * variants, states and `let` annotations, with their type arguments. */
export function typeNames(d: Decl): Set<string> {
  const names = new Set<string>();
  const ref = (t: TypeRef | null | undefined): void => {
    if (!t) return;
    names.add(t.name);
    t.args.forEach(ref);
  };
  const body = (statements: Stmt[] | null): void => {
    for (const s of statements ?? []) {
      if (s.kind === "let") ref(s.type);
      blocks(s).forEach(body);
    }
  };
  const callable = (c: Callable): void => {
    c.params.forEach((p) => ref(p.type));
    ref(c.result);
    body(c.body);
    body(c.cancel);
  };
  switch (d.kind) {
    case "type":
      ref(d.alias);
      d.fields?.forEach((f) => ref(f.type));
      d.variants.forEach((v) => ref(v.payload));
      break;
    case "interface":
    case "impl":
      d.members.forEach(callable);
      break;
    case "machine":
      d.states.forEach((s) => ref(s.type));
      break;
    case "resource":
      break;
    default:
      callable(d);
  }
  return names;
}
/** What a method call is called on: its receiver expression, or the local
 * a dotted name starts with (`m` of `m.get(k)`); undefined for a plain call. */
export function receiverOf(
  e: Extract<Expr, { kind: "call" }>,
): Expr | undefined {
  if (e.receiver) return e.receiver;
  const dot = e.name.indexOf(".");
  return dot > 0
    ? { kind: "name", name: e.name.slice(0, dot), span: e.span }
    : undefined;
}
