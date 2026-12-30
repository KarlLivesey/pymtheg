// SPDX-License-Identifier: MIT
// Shared state of one typecheck run and the name, type and diagnostic
// helpers every checking phase uses.
import { dirname, relative } from "node:path";
import { nearbyName } from "../shared/names.js";
import type { Decl, Expr, TypeDecl, TypeRef } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { Snapshot } from "../language/project.js";
import { finding, type Finding, type AboutFor } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import {
  callable,
  compatible,
  implementsInterface,
  errorType,
  primitive,
  substitute,
  typeKey,
  rangedName,
  typeName,
  widened,
  type Edge,
  type Place,
  type ProjectIR,
  type Type,
} from "./core-types.js";
/**
 * A local's type; `errorsOnly` marks a Result known not to be Ok here, or, if
 * false, one that was until it was given another value; and `mutable` a `let mut` local that assignment may replace.
 */
export type Env = Map<
  string,
  { type: Type; span: Span; errorsOnly?: boolean; mutable?: boolean }
>;
export interface CheckContext {
  ir: ProjectIR;
  sourcesByFile: Map<string, Snapshot["sources"][number]>;
  visible: Map<string, Map<string, Decl[]>>;
  visibleSyntax: Map<string, Span[]>;
  /** By file, the outcomes without a value that can be meant in it, each with
   * its type; and the places where a name was found to cover one. */
  outcomes: Map<string, Map<string, Decl>>;
  covering: Set<string>;
  nameHintBudget: number;
  // Container ownership is deliberately excluded, rather than losing obligations.
  resourceTypes: Set<string>;
  // Arithmetic expressions whose Int type comes from a subtraction, so a Nat
  // mismatch can say why and suggest a bounded Int (S21). "nat" means the
  // subtraction started from a Nat; "int" means its left side was already Int.
  subtractions: WeakMap<Span, "nat" | "int">;
  // Alias declarations being expanded, so a self-referring alias is reported
  // instead of recursing forever.
  aliasesInProgress: Set<string>;
  // Lower bounds the enclosing conditions (requires, an if test, an event
  // guard) give names in the code being checked, and differences of them
  // (`differenceKey`), so `n - 1` under `n > 0` and `n - k` under `n >= k`
  // stay Nat. Names bind once per scope and machine updates read the state
  // before the event, so a bound holds throughout its region.
  floors: Map<string, bigint>;
  /** Locals assigned in the current floor region: their floors lapse in
   * the enclosing regions too (`lapseFloors`). */
  lapsed: Set<string>;
  /** By the place of a `let` without a type, what its value was seen to be
   * where that ended with the name (`widened`), to say how to keep it. */
  seenBefore: Map<string, Type>;
  /** Locals that began as a list of nothing and were given something, by the
   * place of their `let` (`sayUnsaid`). */
  unsaid: Set<string>;
  /** How many `branch` blocks enclose the statement being checked: channel
   * statements belong inside one. */
  branchDepth: number;
}
/**
 * The floor key of a value a guard can bound: a name, a field path on one
 * (`o.amount`, `Jobs.queued`), or an element whose index is a name or a
 * literal (`pending[w]`). The same text in the guard and the expression is the
 * same value, because names bind once per scope and machine updates read the
 * state before the event.
 */
export function floorKey(e: Expr): string | undefined {
  if (e.kind === "name") return e.name;
  if (e.kind === "field") {
    const base = floorKey(e.base);
    return base === undefined ? undefined : `${base}.${e.name}`;
  }
  if (e.kind === "index") {
    const base = floorKey(e.base);
    const index =
      e.index.kind === "name"
        ? e.index.name
        : e.index.kind === "literal" && typeof e.index.value === "bigint"
          ? String(e.index.value)
          : undefined;
    return base === undefined || index === undefined
      ? undefined
      : `${base}[${index}]`;
  }
  return undefined;
}
/** Lower bounds a true condition gives its names and their differences:
 * `n > 0`, `1 <= n`, `n >= k`, `n == k`, joined by `&&`. */
function conditionFloors(e: Expr, floors: Map<string, bigint>): void {
  if (e.kind !== "binary") return;
  if (e.op === "&&") {
    conditionFloors(e.left, floors);
    conditionFloors(e.right, floors);
    return;
  }
  const constant = (x: Expr) =>
    x.kind === "literal" && typeof x.value === "bigint" ? x.value : null;
  const raise = (key: string | undefined, floor: bigint) => {
    if (key !== undefined && floor > (floors.get(key) ?? floor - 1n))
      floors.set(key, floor);
  };
  // `big >= small` (`>` when strict): a floor on `big` when `small` is a
  // constant, otherwise on the difference `big - small`.
  const atLeast = (big: Expr, small: Expr, strict: boolean) => {
    const k = constant(small),
      extra = strict ? 1n : 0n;
    if (k !== null) raise(floorKey(big), k + extra);
    else raise(differenceKey(big, small), extra);
  };
  if (e.op === ">" || e.op === ">=") atLeast(e.left, e.right, e.op === ">");
  if (e.op === "<" || e.op === "<=") atLeast(e.right, e.left, e.op === "<");
  if (e.op === "==") {
    atLeast(e.left, e.right, false);
    atLeast(e.right, e.left, false);
  }
}
/** The floors key of the difference `a - b` of two values a guard can
 * bound: `a >= b` gives it the floor 0. Floor keys hold no spaces, so it
 * never names a single value. */
export function differenceKey(a: Expr, b: Expr): string | undefined {
  const left = floorKey(a),
    right = floorKey(b);
  return left === undefined || right === undefined
    ? undefined
    : `${left} - ${right}`;
}
/** Checks `work` with the floors the conditions add, then restores the
 * outer ones, less those of the locals `work` assigned. */
export function withFloors<T>(
  ctx: CheckContext,
  conditions: Expr[],
  work: () => T,
): T {
  const outer = ctx.floors,
    outerLapsed = ctx.lapsed;
  const floors = new Map(outer);
  for (const condition of conditions) conditionFloors(condition, floors);
  ctx.floors = floors;
  ctx.lapsed = new Set();
  try {
    return work();
  } finally {
    const lapsed = ctx.lapsed;
    ctx.floors = outer;
    ctx.lapsed = outerLapsed;
    for (const name of lapsed) lapseFloors(ctx, name);
  }
}
/** A local is assigned: a floor that names it (`n`, `n.count`, `xs[n]`,
 * `n - k`) no longer holds, here or in any region around it. */
export function lapseFloors(ctx: CheckContext, name: string): void {
  ctx.lapsed.add(name);
  for (const key of [...ctx.floors.keys()])
    if (key.split(/[^A-Za-z0-9_]+/).includes(name)) ctx.floors.delete(key);
}
const rangeText = ({
  name,
  min,
  max,
}: {
  name: string;
  min: bigint;
  max: bigint;
}) => `${name} of ${min} to ${max}`;
/** Two types by their names, and with their files where the names are one. */
function twoNames(wanted: Type, got: Type) {
  const called = typeName(wanted) === typeName(got) ? typeKey : typeName;
  return { wanted: called(wanted), got: called(got) };
}
export function add<C extends string>(
  ctx: CheckContext,
  code: C,
  msg: string,
  span: Span,
  related: Span[] = [],
  severity: Finding["severity"] = "error",
  about?: AboutFor<C>,
): void {
  ctx.ir.diagnostics.push(
    finding(code, msg, span, severity, related, [], about),
  );
}
/** Whether a file has another among all that it imports: that one cannot
 * import it too. */
function leadsTo(ctx: CheckContext, from: string, to: string): boolean {
  const files = new Set([from]);
  for (const file of files)
    for (const imported of ctx.sourcesByFile.get(file)?.imports ?? [])
      files.add(imported);
  return files.has(to);
}
/** Nothing is called so there. One that is close is named, and another file
 * that was read where all that is called so there and elsewhere is one, and is
 * what is looked for: `isWanted`; without it only a name of this place would
 * do. */
export function notDeclared(
  ctx: CheckContext,
  what: string,
  name: string,
  span: Span,
  candidates: Iterable<string> = [],
  related: Span[] = [],
  isWanted?: (d: Decl) => boolean,
) {
  const limit = Math.max(0, Math.min(128, ctx.nameHintBudget));
  ctx.nameHintBudget -= limit;
  const near = limit ? nearbyName(name, candidates, limit) : null;
  const [other, ...others] = isWanted
    ? ctx.ir.declarations.filter((d) => d.name === name)
    : [];
  const isToImport =
    other &&
    !others.length &&
    other.span.file !== span.file &&
    isWanted?.(other) &&
    !leadsTo(ctx, other.span.file, span.file);
  add(
    ctx,
    "N002",
    `${what} ${name}${near ? `; did you mean ${near}?` : ""}`,
    span,
    related,
    "error",
    {
      kind: "not-declared",
      name,
      ...(near && { near }),
      ...(isToImport && {
        file: relative(dirname(span.file), other.span.file)
          .split("\\")
          .join("/"),
      }),
    },
  );
}
export function lookup(
  ctx: CheckContext,
  name: string,
  span: Span,
  owner: Decl,
  kind: Edge["kind"] = "type",
  {
    isQuiet = false,
    isWanted = (d) =>
      kind === "type"
        ? !callable(d) && d.kind !== "machine"
        : kind === "assumption"
          ? d.kind === "machine"
          : kind === "rule"
            ? d.kind === "rule"
            : callable(d),
  }: {
    isQuiet?: boolean;
    /** What would do here, where that is less than the kind says. */
    isWanted?: (d: Decl) => boolean;
  } = {},
): Decl | undefined {
  function* candidates() {
    if (kind === "type")
      yield* ["Int", "Nat", "Bool", "String", "Unit", "List", "Result"];
    for (const [other, ds] of ctx.visible.get(span.file) ?? [])
      if (ds.some(isWanted)) yield other;
  }
  const ds = ctx.visible.get(span.file)?.get(name) ?? [];
  if (ds.length !== 1) {
    const unread = ctx.visibleSyntax.get(span.file) ?? [];
    if (isQuiet) return undefined;
    if (ds.length)
      add(
        ctx,
        "N002",
        `Ambiguous name ${name}`,
        span,
        ds.map((d) => d.span),
        "error",
        { kind: "declared-often", name, times: ds.length },
      );
    else if (unread.length)
      add(
        ctx,
        "N002",
        `Cannot resolve ${name} while visible source has syntax errors. Fix the related syntax error first, then check this name again.`,
        span,
        unread,
        "error",
        { kind: "not-found-yet", name },
      );
    else
      notDeclared(ctx, "Unknown name", name, span, candidates(), [], isWanted);
    return undefined;
  }
  const d = ds[0]!;
  ctx.ir.edges.push({ from: owner.id, to: d.id, kind });
  return d;
}
export function resolve(ctx: CheckContext, t: TypeRef, owner: Decl): Type {
  const old = ctx.ir.types.get(nodeKey(t.span));
  if (old) return old;
  let r: Type = errorType;
  // Any declaration with type parameters scopes them over its own types.
  if ("typeParams" in owner && owner.typeParams?.includes(t.name)) {
    r = { kind: "param", name: t.name, owner: owner.id };
    if (t.args.length)
      add(
        ctx,
        "T001",
        `Type parameter ${t.name} takes no type arguments`,
        t.span,
      );
  } else if (
    ["Int", "Nat", "Bool", "String", "Unit", "Duration"].includes(t.name)
  ) {
    r = primitive(t.name as Extract<Type, { kind: "primitive" }>["name"]);
    if (t.args.length)
      add(ctx, "T001", `${t.name} takes no type arguments`, t.span);
  } else if (t.name === "List" && t.args.length === 1)
    r = { kind: "list", element: resolve(ctx, t.args[0]!, owner) };
  else if (t.name === "Result" && t.args.length === 2) {
    const error = resolve(ctx, t.args[1]!, owner);
    const domain =
      error.kind === "nominal" ? ctx.ir.symbols.get(error.id) : undefined;
    if (
      error.kind !== "error" &&
      (domain?.kind !== "type" || domain.fields !== null)
    )
      add(
        ctx,
        "T001",
        "Result error argument must be a named closed union",
        t.args[1]!.span,
      );
    if (domain?.kind === "type" && domain.variants.some((v) => v.name === "Ok"))
      add(
        ctx,
        "T001",
        "Result error variants cannot redefine its Ok success tag",
        t.args[1]!.span,
        [domain.span],
      );
    r = { kind: "result", ok: resolve(ctx, t.args[0]!, owner), error };
  } else if (["List", "Result"].includes(t.name))
    add(ctx, "T001", `Invalid type argument count for ${t.name}`, t.span);
  else if (
    !ctx.visible.get(t.span.file)?.has(t.name) &&
    (t.name === "Map" || t.name === "Set")
  ) {
    // Built-in Map<K, V> and Set<T>; keys and elements are scalar so every
    // target can hash and order them the same way.
    const wanted = t.name === "Map" ? 2 : 1;
    if (t.args.length !== wanted)
      add(
        ctx,
        "T001",
        t.name === "Map"
          ? "Map takes a key and a value type: Map<K, V>"
          : "Set takes an element type: Set<T>",
        t.span,
      );
    else {
      const key = resolve(ctx, t.args[0]!, owner);
      if (
        key.kind !== "error" &&
        !(
          key.kind === "primitive" &&
          ["String", "Int", "Nat", "Bool"].includes(key.name)
        )
      )
        add(
          ctx,
          "T001",
          `${t.name === "Map" ? "Map keys" : "Set elements"} are String, Int, Nat or Bool`,
          t.args[0]!.span,
        );
      else
        r =
          t.name === "Map"
            ? { kind: "map", key, value: resolve(ctx, t.args[1]!, owner) }
            : { kind: "set", element: key };
    }
  } else if (
    !ctx.visible.get(t.span.file)?.has(t.name) &&
    t.name === "Channel"
  ) {
    // Built-in Channel<T>: a bounded queue the branches of one parallel
    // block share (`let ch: Channel<T> = channel(4);`).
    if (t.args.length !== 1)
      add(ctx, "T001", "Channel takes an element type: Channel<T>", t.span);
    else r = { kind: "channel", element: resolve(ctx, t.args[0]!, owner) };
  } else {
    const d = lookup(ctx, t.name, t.span, owner);
    const params = (d && "typeParams" in d ? d.typeParams : undefined) ?? [];
    const args = t.args.map((a) => resolve(ctx, a, owner));
    if (
      d &&
      (d.kind === "type" || d.kind === "resource" || d.kind === "interface") &&
      args.length !== params.length
    )
      add(
        ctx,
        "T001",
        params.length
          ? `${t.name} takes ${params.length} type arguments: ${t.name}<${params.join(", ")}>`
          : `${t.name} takes no type arguments`,
        t.span,
        [d.span],
      );
    if (d?.kind === "type" && d.alias) {
      r = resolveAlias(ctx, d, d.alias);
      if (params.length) r = substitute(r, d.id, params, args);
    } else if (
      d &&
      (d.kind === "type" || d.kind === "resource" || d.kind === "interface")
    )
      r = params.length
        ? {
            kind: "nominal",
            id: d.id,
            args: params.map((_, i) => args[i] ?? errorType),
          }
        : { kind: "nominal", id: d.id };
    else if (d) add(ctx, "T001", `${t.name} is not a type`, t.span, [d.span]);
  }
  ctx.ir.types.set(nodeKey(t.span), r);
  return r;
}
/** The target of a transparent alias; every use of the alias has this type. */
export function resolveAlias(
  ctx: CheckContext,
  d: TypeDecl,
  alias: TypeRef,
): Type {
  if (ctx.aliasesInProgress.has(d.id)) {
    add(ctx, "T001", `Type alias ${d.name} refers to itself`, alias.span);
    return errorType;
  }
  ctx.aliasesInProgress.add(d.id);
  const r = resolve(ctx, alias, d);
  ctx.aliasesInProgress.delete(d.id);
  return d.range && rangeProblem(r, d.range) === undefined
    ? {
        ...(r as Extract<Type, { kind: "primitive" }>),
        range: { min: d.range.min, max: d.range.max, name: d.name },
      }
    : r;
}
/** Why `range` cannot narrow `target`, or undefined: a range narrows Int
 * or Nat, from its lowest value to its highest, never below 0 for Nat. */
export function rangeProblem(
  target: Type,
  range: { min: bigint; max: bigint },
): string | undefined {
  if (target.kind === "error") return "";
  if (
    target.kind !== "primitive" ||
    (target.name !== "Int" && target.name !== "Nat") ||
    target.range
  )
    return "A range narrows Int or Nat, for example type U32 = Nat in 0..4294967295;";
  if (range.min > range.max)
    return "A range runs from its lowest value to its highest";
  if (target.name === "Nat" && range.min < 0n)
    return "A Nat range starts at 0 or above";
  return undefined;
}
export const containsResource = (ctx: CheckContext, t: Type): boolean =>
  t.kind === "nominal"
    ? ctx.resourceTypes.has(t.id) ||
      (t.args ?? []).some((a) => containsResource(ctx, a))
    : t.kind === "list"
      ? containsResource(ctx, t.element)
      : t.kind === "map"
        ? containsResource(ctx, t.value)
        : t.kind === "result"
          ? containsResource(ctx, t.ok) || containsResource(ctx, t.error)
          : false;
export function expect(
  ctx: CheckContext,
  a: Type,
  b: Type,
  span: Span,
  related: Span[] = [],
  natHint = "If the value can go below zero, change Nat to Int in its declaration. For machine state, keep a finite range, for example `state count: Int in 0..3 = 0;`.",
): void {
  if (goesInto(ctx, a, b)) return;
  if (!compatible(a, b) && !implementsInterface(ctx.ir, a, b)) {
    const { wanted, got } = twoNames(b, a);
    const subtraction =
      typeKey(a) === "Int" && typeKey(b) === "Nat"
        ? ctx.subtractions.get(span)
        : undefined;
    add(
      ctx,
      "T002",
      `Expected ${wanted}, got ${got}` +
        (subtraction === "nat"
          ? `. Subtracting from a Nat gives an Int, because the result may be below zero. ${natHint}`
          : subtraction === "int"
            ? `. The result of this subtraction is Int, and the target is Nat. ${natHint}`
            : ""),
      span,
      related,
      "error",
      {
        kind: "wrong-type",
        ...{ wanted, got },
        ...(subtraction && { isSubtraction: true }),
      },
    );
  } else if (b.kind === "primitive" && b.range && a.kind === "primitive") {
    // A ranged type takes its own range or a narrower one, as that of a
    // literal; anything else is converted with a typed let.
    const r = b.range,
      isLiteral = a.range?.isSeen && a.range.min === a.range.max;
    if (!isLiteral)
      add(
        ctx,
        "T002",
        `Expected ${r.name}, got ${a.range?.name ?? typeKey(a)}; convert with a typed let, for example let v: ${r.name} = x;`,
        span,
        related,
        "error",
        {
          kind: "wrong-type",
          // Of one name, from two files: by what they hold.
          ...(a.range?.name === r.name
            ? { wanted: rangeText(r), got: rangeText(a.range) }
            : { wanted: r.name, got: a.range?.name ?? typeName(a) }),
        },
      );
    else
      add(
        ctx,
        "T002",
        `${a.range!.min} is outside ${r.name}'s range ${r.min}..${r.max}`,
        span,
        related,
        "error",
        {
          kind: "out-of-range",
          value: String(a.range!.min),
          range: r.name,
          from: String(r.min),
          to: String(r.max),
        },
      );
  } else {
    const name = ctx.ir.info.get(nodeKey(span))?.local,
      before = name && ctx.seenBefore.get(nodeKey(name.span));
    add(
      ctx,
      "T002",
      `Expected ${rangedName(b)}, got ${rangedName(a)}; ` +
        (before && !elementsOutside(before, b)
          ? `give ${name.name} its type where it gets its name: let ${name.name}: ${rangedName(b)} = ...;`
          : b.kind === "channel"
            ? "a channel is handed over only with the same range, since either side may send"
            : b.kind === "nominal" || b.kind === "result"
              ? "convert what it holds with a typed let and build it anew"
              : "convert each element with a typed let"),
      span,
      related,
    );
  }
}
/** Whether a value of `a` may stand where one of `b` is asked for. A range
 * inside the expected one fits, an Int range inside a Nat one too. */
export const goesInto = (ctx: CheckContext, a: Type, b: Type): boolean =>
  a.kind === "error" ||
  b.kind === "error" ||
  (a.kind === "primitive" && b.kind === "primitive" && a.range && b.range
    ? !elementsOutside(a, b)
    : (compatible(a, b) || implementsInterface(ctx.ir, a, b)) &&
      !elementsOutside(a, b));
/** Whether a container's elements (list, set, map, channel, result or
 * generic arguments) fall outside the ranged elements `b` expects. */
export function elementsOutside(a: Type, b: Type): boolean {
  if (b.kind === "primitive")
    return (
      !!b.range &&
      a.kind === "primitive" &&
      !(a.range && a.range.min >= b.range.min && a.range.max <= b.range.max)
    );
  if (
    (a.kind === "list" && b.kind === "list") ||
    (a.kind === "set" && b.kind === "set")
  )
    return elementsOutside(a.element, b.element);
  // Who gets a channel may send as well: what is sent goes the other way.
  if (a.kind === "channel" && b.kind === "channel")
    return (
      elementsOutside(a.element, b.element) ||
      elementsOutside(b.element, a.element)
    );
  if (a.kind === "map" && b.kind === "map")
    return elementsOutside(a.key, b.key) || elementsOutside(a.value, b.value);
  if (a.kind === "result" && b.kind === "result")
    return elementsOutside(a.ok, b.ok) || elementsOutside(a.error, b.error);
  if (a.kind === "nominal" && b.kind === "nominal")
    return (b.args ?? []).some((t, i) => elementsOutside(a.args?.[i] ?? t, t));
  return false;
}
/** A value may not be called as an outcome is that can be meant where it
 * stands: nobody could tell which of the two a name is. */
function coversNoOutcome(
  ctx: CheckContext,
  name: string,
  span: Span,
  word: Span | undefined,
): void {
  let outcomes = ctx.outcomes.get(span.file);
  if (!outcomes) {
    outcomes = new Map();
    // All that is imported is seen, and so are the types of what is called.
    for (const seen of ctx.visible.get(span.file)?.values() ?? [])
      for (const d of seen)
        if (d.kind === "type")
          for (const v of d.variants)
            if (!v.payload && !outcomes.has(v.name)) outcomes.set(v.name, d);
    ctx.outcomes.set(span.file, outcomes);
  }
  const type = outcomes.get(name),
    place = `${name} ${nodeKey(span)}`;
  // One name can be bound twice, as for the steps of a cancellation.
  if (!type || ctx.covering.has(place)) return;
  ctx.covering.add(place);
  // What a machine keeps has no place of its word: it is the first one.
  const text =
      ctx.sourcesByFile.get(span.file)?.text.slice(span.start, span.end) ?? "",
    at = span.start + Math.max(0, text.search(RegExp(`\\b${name}\\b`)));
  add(
    ctx,
    "N001",
    `${name} is an outcome of ${type.name}. Give this value another name.`,
    word ?? { ...span, start: at, end: at + name.length },
    [type.span],
    "error",
    { kind: "covers-outcome", name, type: type.name },
  );
}
export function bind(
  ctx: CheckContext,
  env: Env,
  name: string,
  type: Type,
  span: Span,
  /** Where the name itself stands, if one wrote it. */
  word?: Span,
): void {
  if (env.has(name))
    add(
      ctx,
      "N001",
      `Duplicate local ${name}; to change its value, declare it with let mut and assign ${name} = ...;`,
      span,
      [env.get(name)!.span],
    );
  coversNoOutcome(ctx, name, span, word);
  env.set(name, { type: widened(type), span });
  if (word)
    ctx.ir.localWords.set(nodeKey(word), {
      word,
      of: { name, span },
      own: true,
    });
}
/** Notes which local a word stands for, and gives it back. */
export function standsFor(
  ctx: CheckContext,
  word: Span,
  { name, span }: Place,
): Place {
  const of = { name, span };
  ctx.ir.localWords.set(nodeKey(word), { word, of });
  return of;
}
/** The same for the local that a call `f.m(x)` is made on, if it is one. */
export function calledOn(
  ctx: CheckContext,
  name: string,
  at: Span,
  env: Env,
): void {
  const [on, method] = name.split(".", 2),
    local = method === undefined ? undefined : env.get(on!);
  if (local)
    standsFor(
      ctx,
      { ...at, end: at.start + on!.length },
      { name: on!, span: local.span },
    );
}
