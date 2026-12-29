// SPDX-License-Identifier: MIT
import type { Expr, Callable, Stmt } from "../language/ast.js";
import {
  assignedNames,
  blocks,
  costClauses,
  declaredResultBound,
  nodeKey,
  exprChildren,
} from "../language/ast.js";
import { formatDuration } from "../language/lexer.js";
import { callable, blockedSymbols, type ProjectIR } from "../semantic/core.js";
import { implementationsOf } from "../semantic/core-interfaces.js";
import { fieldPathType } from "../semantic/core-types.js";
import { result, type AnalysisResult } from "../reporting/report.js";
import { finding, type Finding } from "../shared/finding.js";
import { compareBudget, budgetLimits } from "./budget.js";
import { guaranteeCheck } from "./feasibility.js";
import { sendsTo, sentChannels } from "./cost-channels.js";
export type Cost =
  /** `ms`: a time as the design states one, and no count of something. */
  | { kind: "constant"; value: bigint; ms?: true }
  | { kind: "variable"; name: string }
  /** `isWrong`: for a fault in what it is of. */
  | { kind: "unknown"; reason: string; isWrong?: true }
  | { kind: "add" | "multiply" | "maximum"; terms: Cost[] };
export const constant = (value: bigint, isTime = false): Cost => ({
  kind: "constant",
  value,
  ...(isTime && { ms: true }),
});
const isTime = (c: Cost | undefined) => c?.kind === "constant" && !!c.ms;
const zero = constant(0n);
/** A cost as text; `constantText` writes its numbers (durations for time).
 * In a product only one part is a time, and the others say how often. */
export function show(
  c: Cost,
  constantText: (value: bigint) => string = String,
  isInProduct = false,
): string {
  const inner = (t: Cost) =>
    show(t, constantText, isInProduct || c.kind === "multiply");
  switch (c.kind) {
    case "constant":
      return isInProduct && !c.ms ? String(c.value) : constantText(c.value);
    case "variable":
      return c.name;
    case "unknown":
      return `unknown(${c.reason})`;
    case "add":
      return c.terms.map(inner).join(" + ");
    case "multiply":
      return c.terms
        .map((t) => (t.kind === "add" ? `(${inner(t)})` : inner(t)))
        .join(" * ");
    case "maximum":
      return `max(${c.terms.map(inner).join(", ")})`;
  }
}
export function multiply(...values: Cost[]): Cost {
  const terms: Cost[] = [];
  let factor = 1n,
    time = false;
  for (const v of values) {
    const a = v.kind === "multiply" ? v.terms : [v];
    for (const t of a)
      if (t.kind === "constant") {
        factor *= t.value;
        time ||= isTime(t);
      } else terms.push(t);
  }
  if (factor === 0n) return zero;
  if (factor !== 1n || time || !terms.length)
    terms.unshift(constant(factor, time));
  if (terms.length > 256)
    return { kind: "unknown", reason: "expression size limit" };
  return terms.length === 1 ? terms[0]! : { kind: "multiply", terms };
}
/** Of two numbers of one kind. */
const sum = (a: Cost, b: Cost) =>
  constant(evaluate(a, {})! + evaluate(b, {})!, isTime(a) || isTime(b));
export function add(...values: Cost[]): Cost {
  const groups = new Map<string, { term: Cost; factor: Cost }>();
  let total = zero;
  for (const v of values)
    for (const t of v.kind === "add" ? v.terms : [v]) {
      if (t.kind === "constant") {
        total = sum(total, t);
        continue;
      }
      let factor = constant(1n);
      let term: Cost = t;
      if (t.kind === "multiply" && t.terms[0]?.kind === "constant") {
        factor = t.terms[0];
        term =
          t.terms.length === 2
            ? t.terms[1]!
            : { kind: "multiply", terms: t.terms.slice(1) };
      }
      const key = show(term),
        g = groups.get(key);
      if (g) g.factor = sum(g.factor, factor);
      else groups.set(key, { term, factor });
    }
  const terms: Cost[] = [];
  if (evaluate(total, {})) terms.push(total);
  for (const { term, factor } of groups.values())
    terms.push(multiply(factor, term));
  if (terms.length > 256)
    return { kind: "unknown", reason: "expression size limit" };
  return !terms.length
    ? zero
    : terms.length === 1
      ? terms[0]!
      : { kind: "add", terms };
}
export function maximum(...values: Cost[]): Cost {
  const unique = new Map<string, Cost>();
  for (const v of values)
    for (const t of v.kind === "maximum" ? v.terms : [v])
      unique.set(show(t), t);
  const terms = [...unique.values()];
  if (terms.every((t) => t.kind === "constant"))
    return constant(
      terms.reduce(
        (n, t) => (t.kind === "constant" && t.value > n ? t.value : n),
        0n,
      ),
      terms.some(isTime),
    );
  return terms.length === 1 ? terms[0]! : { kind: "maximum", terms };
}
export function evaluate(
  c: Cost,
  bounds: Record<string, bigint>,
): bigint | null {
  switch (c.kind) {
    case "constant":
      return c.value;
    case "variable":
      return Object.hasOwn(bounds, c.name) ? bounds[c.name]! : null;
    case "unknown":
      return null;
    default: {
      const v = c.terms.map((t) => evaluate(t, bounds));
      if (v.some((x) => x === null)) return null;
      const ns = v as bigint[];
      return c.kind === "add"
        ? ns.reduce((a, b) => a + b, 0n)
        : c.kind === "multiply"
          ? ns.reduce((a, b) => a * b, 1n)
          : ns.reduce((a, b) => (a > b ? a : b), 0n);
    }
  }
}
/** The binding that counts every value sent on `channel` so far. */
const sentSoFar = (channel: string) => `\0sent ${channel}`;
const restsOnWrong = (c: Cost): boolean =>
  c.kind === "unknown"
    ? !!c.isWrong
    : "terms" in c && c.terms.some(restsOnWrong);
/** The names in it, each once. */
const namesIn = (c: Cost): string[] =>
  c.kind === "variable"
    ? [c.name]
    : "terms" in c
      ? [...new Set(c.terms.flatMap(namesIn))]
      : [];
const containsUnknown = (c: Cost): boolean =>
  c.kind === "unknown" || ("terms" in c && c.terms.some(containsUnknown));
/** Sizes a branch or loop body reassigns are no longer known after it. */
function forgetReassigned(s: Stmt, bindings: Map<string, Cost>): void {
  for (const b of blocks(s))
    for (const name of assignedNames(b))
      for (const key of [name, ...bindings.keys()])
        if (key === name || key.startsWith(name + "."))
          bindings.set(key, {
            kind: "unknown",
            reason: `${name} is reassigned in a branch or loop`,
          });
}
/** Whether `e` reads the local `name`. */
function mentions(e: Expr, name: string): boolean {
  return (
    (e.kind === "name" && e.name === name) ||
    exprChildren(e).some((c) => mentions(c, name))
  );
}
/** What one run of `body` adds to the size of `name` (a list's count or a
 * counter's value) when every assignment to it there adds onto itself
 * (`name = name + E`, or `E + name`): each adds E's size, a branch its larger
 * side and a loop its count times its body's. Null when the body assigns
 * `name` any other way, or when E or a nested loop's count reads a name in
 * `changed` (every name the loop assigns, `name` included): its size before
 * the loop is not its size on every run, so the size after is not known. */
function joinGrowth(
  body: Stmt[],
  name: string,
  bindings: Map<string, Cost>,
  changed: ReadonlySet<string>,
): Cost | null {
  const fixed = (e: Expr) => ![...changed].some((n) => mentions(e, n));
  let total: Cost = zero;
  for (const s of body) {
    let step: Cost | null = zero;
    if (s.kind === "assign" && s.name === name) {
      const e = s.expr,
        named = (x: Expr) => x.kind === "name" && x.name === name,
        other =
          e.kind === "binary" && e.op === "+"
            ? named(e.left)
              ? e.right
              : named(e.right)
                ? e.left
                : null
            : null;
      if (!other || !fixed(other)) return null;
      step = resolvedSize(other, bindings);
    } else if (s.kind === "if" || s.kind === "match") {
      const sides = blocks(s).map((b) =>
        joinGrowth(b, name, bindings, changed),
      );
      if (sides.some((x) => x === null)) return null;
      step = maximum(...(sides as Cost[]));
    } else if (s.kind === "for" || s.kind === "retry" || s.kind === "while") {
      const inner = joinGrowth(s.body, name, bindings, changed),
        bound = s.kind === "while" ? s.bound : s.count;
      if (inner === null || (bound && !fixed(bound))) return null;
      const count: Cost =
        s.kind === "while"
          ? s.bound
            ? resolvedSize(s.bound, bindings)
            : { kind: "unknown", reason: "while loop without a bound" }
          : resolvedSize(s.count, bindings);
      step = multiply(count, inner);
    } else if (blocks(s).some((b) => assignedNames(b).has(name))) return null;
    total = add(total, step);
  }
  return total;
}
/** The sizes a loop of `count` runs leaves on the locals it only adds onto:
 * each one's size before the loop plus `count` runs' growth. */
function grownSizes(
  body: Stmt[],
  count: Cost,
  bindings: Map<string, Cost>,
): Map<string, Cost> {
  const grown = new Map<string, Cost>(),
    changed = assignedNames(body);
  for (const name of changed) {
    const before = bindings.get(name);
    const growth = before && joinGrowth(body, name, bindings, changed);
    if (before && growth) grown.set(name, add(before, multiply(count, growth)));
  }
  return grown;
}
/** `a.b.c` for a chain of field reads on a name, else null. */
function pathOf(e: Expr): string | null {
  if (e.kind === "name") return e.name;
  if (e.kind !== "field") return null;
  const base = pathOf(e.base);
  return base === null ? null : base + "." + e.name;
}
/** The sizes known for a Result value at `subject` (its Ok payload's) and
 * at its field paths, as the sizes of `name`, the Ok payload's binding. */
function okPayloadSizes(
  bindings: Map<string, Cost>,
  subject: string,
  name: string,
): [string, Cost][] {
  return [...bindings]
    .filter(([k]) => k === subject || k.startsWith(subject + "."))
    .map(([k, v]) => [name + k.slice(subject.length), v]);
}
function resolvedSize(e: Expr, bindings: Map<string, Cost>): Cost {
  const path = pathOf(e);
  if (path !== null && bindings.has(path)) return bindings.get(path)!;
  if (e.kind === "name") return size(e);
  if (e.kind === "field" && (e.name === "count" || e.name === "size")) {
    const base = pathOf(e.base);
    if (base !== null && bindings.has(base)) return bindings.get(base)!;
    return size(e);
  }
  if (e.kind === "binary" && e.op === "+")
    return add(resolvedSize(e.left, bindings), resolvedSize(e.right, bindings));
  if (e.kind === "binary" && e.op === "*")
    return multiply(
      resolvedSize(e.left, bindings),
      resolvedSize(e.right, bindings),
    );
  return size(e);
}
export function size(e: Expr): Cost {
  switch (e.kind) {
    case "list":
      return constant(BigInt(e.items.length));
    case "literal":
      return typeof e.value === "bigint" && e.value >= 0n
        ? constant(e.value, e.duration)
        : { kind: "unknown", reason: "not a nonnegative integer" };
    case "name":
      return { kind: "variable", name: e.name };
    // A list's count or a map's size is the collection's bounded size.
    case "field":
      return (e.name === "count" || e.name === "size") && e.base.kind === "name"
        ? { kind: "variable", name: e.base.name }
        : { kind: "unknown", reason: "dependent size" };
    case "binary":
      return e.op === "+"
        ? add(size(e.left), size(e.right))
        : e.op === "*"
          ? multiply(size(e.left), size(e.right))
          : { kind: "unknown", reason: "unsupported size expression" };
    default:
      return {
        kind: "unknown",
        reason: e.kind === "unknown" ? e.reason : "unsupported size expression",
      };
  }
}
interface Summary {
  cost: Cost;
  upper: boolean;
  assumptions: string[];
  path: string[];
}
interface Paths {
  next: Cost | null;
  returned: Cost | null;
  upper: boolean;
}
export function analyseCosts(
  ir: ProjectIR,
  guaranteesPossible = guaranteeCheck(ir),
): AnalysisResult[] {
  const metrics = new Set(
      ir.declarations.filter(callable).flatMap((d) =>
        costClauses(d.meta)
          .filter((c) => c.kind !== "budget")
          .map((c) => c.metric),
      ),
    ),
    blocked = blockedSymbols(ir, false),
    memo = new Map<string, Summary>(),
    active = new Set<string>(),
    results: AnalysisResult[] = [];
  let operations = 0;
  const budgetWork = {
    remaining: budgetLimits.operations as number,
    operations: 0,
  };
  const join = (a: Cost | null, b: Cost | null): Cost | null =>
    a === null ? b : b === null ? a : maximum(a, b);
  for (const d of ir.declarations)
    if (callable(d))
      for (const c of costClauses(d.meta))
        if (c.kind === "budget" && !metrics.has(c.metric))
          results.push(
            result(ir, d.id + "/budget/" + c.metric, "budget", {
              outcome: "counterexample",
              diagnostics: [
                finding(
                  "K004",
                  `Budget metric ${c.metric} has no compatible work declaration`,
                  c.span,
                ),
              ],
            }),
          );
  function infer(d: Callable, metric: string): Summary {
    const key = d.id + "/" + metric,
      cached = memo.get(key);
    if (cached) return cached;
    if (active.size > 256)
      return {
        cost: { kind: "unknown", reason: "call depth limit" },
        upper: true,
        assumptions: [],
        path: [d.name],
      };
    if (active.has(key))
      return {
        cost: { kind: "unknown", reason: `recursive call ${d.name}` },
        upper: true,
        assumptions: [],
        path: [d.name],
      };
    if (blocked.has(d.id))
      return {
        cost: {
          kind: "unknown",
          reason: `incomplete ${d.name}`,
          isWrong: true,
        },
        upper: true,
        assumptions: [],
        path: [d.name],
      };
    active.add(key);
    let upper = false;
    const assumptions = new Set<string>(),
      path = [d.name];
    function expression(
      e: Expr,
      bindings: Map<string, Cost> = new Map(),
    ): Cost {
      if (e.kind === "unknown") return { kind: "unknown", reason: e.reason };
      if (e.kind === "call") {
        const target = ir.info.get(nodeKey(e.span))?.target,
          callee = target ? ir.symbols.get(target) : undefined;
        const argumentCost = add(
          ...e.args.map((a) => expression(a.expr, bindings)),
        );
        return callee && callable(callee)
          ? add(
              argumentCost,
              call(
                callee,
                e.args.map((a) => a.expr),
                bindings,
              ),
            )
          : argumentCost;
      }
      if (
        e.kind === "binary" &&
        ((e.op === "&&" &&
          e.left.kind === "literal" &&
          e.left.value === false) ||
          (e.op === "||" && e.left.kind === "literal" && e.left.value === true))
      )
        return expression(e.left, bindings);
      if (e.kind === "quantifier") {
        // The body runs at most once per element.
        upper = true;
        return add(
          expression(e.binder.size, bindings),
          multiply(
            resolvedSize(e.binder.size, bindings),
            expression(e.body, bindings),
          ),
        );
      }
      if (e.kind === "if" || e.kind === "match") {
        const test = expression(e.kind === "if" ? e.test : e.expr, bindings);
        if (
          e.kind === "if" &&
          e.test.kind === "literal" &&
          typeof e.test.value === "boolean"
        )
          return add(test, expression(e.test.value ? e.yes : e.no, bindings));
        upper = true;
        const branches =
          e.kind === "if" ? [e.yes, e.no] : e.arms.map((a) => a.value);
        return add(
          test,
          branches.reduce<Cost | null>(
            (n, b) => join(n, expression(b, bindings)),
            null,
          ) ?? zero,
        );
      }
      if (e.kind === "binary" && ["&&", "||"].includes(e.op)) {
        upper = true;
        return add(expression(e.left, bindings), expression(e.right, bindings));
      }
      return add(
        ...exprChildren(e).map((child) => expression(child, bindings)),
      );
    }
    function substitute(c: Cost, values: Map<string, Cost>): Cost {
      switch (c.kind) {
        case "variable":
          return values.get(c.name) ?? c;
        case "add":
          return add(...c.terms.map((t) => substitute(t, values)));
        case "multiply":
          return multiply(...c.terms.map((t) => substitute(t, values)));
        case "maximum":
          return maximum(...c.terms.map((t) => substitute(t, values)));
        default:
          return c;
      }
    }
    function call(
      callee: Callable,
      args: Expr[],
      bindings: Map<string, Cost> = new Map(),
    ): Cost {
      const summary = infer(callee, metric);
      if (callee.meta.requires.length)
        assumptions.add(
          `Cost contract for ${callee.id} assumes its declared preconditions`,
        );
      upper ||= summary.upper;
      for (const a of summary.assumptions) assumptions.add(a);
      path.push(...summary.path);
      return substitute(
        summary.cost,
        new Map(
          callee.params.map((p, i) => [
            p.name,
            args[i]
              ? resolvedSize(args[i], bindings)
              : { kind: "unknown", reason: "missing argument" },
          ]),
        ),
      );
    }
    // An `ensures result.count <= E` (or `result.f.count`, with `<`, `==`
    // or the mirrored form) on the callee bounds the size of what it returns.
    // Returns the bounded paths relative to `result` ("" for the result).
    function resultSizes(
      callee: Callable,
      args: Expr[],
      bindings: Map<string, Cost>,
    ): Map<string, Cost> {
      const sizes = new Map<string, Cost>();
      // `root.count` or `root.f.count`: the sized path relative to root.
      const counter = (root: string) => (e: Expr) => {
        if (e.kind !== "field" || e.name !== "count") return null;
        const path = pathOf(e.base);
        return path === root
          ? ""
          : path?.startsWith(root + ".")
            ? path.slice(root.length)
            : null;
      };
      const values = new Map<string, Cost>(
        callee.params.map((p, i) => [
          p.name,
          args[i]
            ? resolvedSize(args[i], bindings)
            : { kind: "unknown", reason: "missing argument" },
        ]),
      );
      // Size clauses of a condition: comparisons, also inside `&&`.
      const sizeClauses = (
        e: Expr,
        counted: (x: Expr) => string | null,
      ): void => {
        if (e.kind === "binary" && e.op === "&&") {
          sizeClauses(e.left, counted);
          sizeClauses(e.right, counted);
          return;
        }
        if (e.kind !== "binary") return;
        const left = counted(e.left),
          right = counted(e.right);
        const [path, limit] =
          ["<=", "<", "=="].includes(e.op) && left !== null
            ? [left, e.right]
            : [">=", ">", "=="].includes(e.op) && right !== null
              ? [right, e.left]
              : [null, null];
        if (path === null || !limit || sizes.has(path)) return;
        const bound = size(limit);
        if (containsUnknown(bound)) return;
        assumptions.add(
          `Result size of ${callee.id} assumes its declared postcondition`,
        );
        sizes.set(path, substitute(bound, values));
      };
      // An impossible contract sizes nothing: no result satisfies it.
      const possible = guaranteesPossible(callee);
      for (const e of possible ? callee.meta.ensures : []) {
        sizeClauses(e, counter("result"));
        // `match result { Ok(items) => items.count <= E, _ => true }`: the
        // Ok arm sizes the Ok payload, which a match on the bound value
        // hands to its Ok binding.
        if (e.kind === "match" && pathOf(e.expr) === "result")
          for (const arm of e.arms)
            if (
              arm.tag === "Ok" &&
              arm.binding &&
              guaranteesPossible(callee, arm)
            )
              sizeClauses(arm.value, counter(arm.binding));
      }
      // `bound result <= N`: the result's size, or its Ok payload's.
      const stated = declaredResultBound(callee);
      if (stated !== undefined && !sizes.has("")) {
        assumptions.add(
          `Result size of ${callee.id} assumes its declared bound`,
        );
        sizes.set("", constant(stated));
      }
      return sizes;
    }
    function walk(
      body: Stmt[],
      bindings: Map<string, Cost> = new Map(),
    ): Paths {
      let next: Cost | null = zero,
        returned: Cost | null = null,
        up = false;
      for (const s of body) {
        operations++;
        if (next === null) break;
        let item: Paths = { next: zero, returned: null, upper: false };
        // Locals a loop only adds onto keep a size after it.
        let grown: Map<string, Cost> | undefined;
        switch (s.kind) {
          case "invoke": {
            const id = ir.info.get(nodeKey(s.span))?.target,
              callee = id ? ir.symbols.get(id) : undefined;
            item.next = add(
              ...s.args.map((a) => expression(a.expr, bindings)),
              callee && callable(callee)
                ? call(
                    callee,
                    s.args.map((a) => a.expr),
                    bindings,
                  )
                : { kind: "unknown", reason: `unknown callee ${s.name}` },
            );
            if (s.binding && callee && callable(callee))
              for (const [path, bound] of resultSizes(
                callee,
                s.args.map((a) => a.expr),
                bindings,
              ))
                bindings.set(s.binding + path, bound);
            break;
          }
          case "parallel": {
            // Branches run at once: elapsed time is the longest branch, and
            // work in every other metric adds up.
            if (s.each) {
              // One call per element, all at once: time is one call's,
              // other work is per element.
              const count = resolvedSize(s.each.count, bindings);
              // A provably empty fan-out makes no call, as a loop.
              if (evaluate(count, d.meta.bounds) === 0n) {
                item.next = zero;
                break;
              }
              const one = walk(s.body, new Map(bindings)).next ?? zero;
              item = {
                next: metric === "time" ? one : multiply(count, one),
                returned: null,
                upper: true,
              };
              break;
            }
            // Branch blocks share channels: a loop receiving on one runs at
            // most once per value the block's branches send on it. A branch
            // may wait for another, so their times add rather than overlap.
            // An earlier block's values may still be buffered, so a loop
            // here may receive every value sent on the channel so far.
            const shared = s.body.some((b) => b.kind === "branch");
            if (shared)
              for (const channel of sentChannels(s.body)) {
                const sent = add(
                  bindings.get(sentSoFar(channel)) ?? zero,
                  sendsTo(channel, s.body, (e) => resolvedSize(e, bindings)),
                );
                bindings.set(sentSoFar(channel), sent);
                bindings.set(channel, sent);
              }
            const branches = s.body.map((b) =>
              b.kind === "branch"
                ? walk(b.body, new Map(bindings))
                : walk([b], bindings),
            );
            const costs = branches.map((b) => b.next ?? zero);
            item = {
              next:
                metric === "time" && !shared
                  ? maximum(...costs)
                  : add(...costs),
              returned: null,
              upper: branches.some((b) => b.upper),
            };
            break;
          }
          case "send":
            item.next = expression(s.value, bindings);
            break;
          case "select": {
            // One arm runs: its send's value, then its statements.
            const parts = s.arms.map((arm) => {
              const body = walk(arm.body, new Map(bindings));
              const value =
                arm.op === "send" ? expression(arm.value, bindings) : zero;
              return {
                next: body.next === null ? null : add(value, body.next),
                returned:
                  body.returned === null ? null : add(value, body.returned),
              };
            });
            item = {
              next: parts.reduce<Cost | null>((n, p) => join(n, p.next), null),
              returned: parts.reduce<Cost | null>(
                (n, p) => join(n, p.returned),
                null,
              ),
              upper: true,
            };
            break;
          }
          case "let":
          case "assign": {
            // A new value drops any sizes known for the old one's fields.
            const size = resolvedSize(s.expr, bindings);
            for (const key of [...bindings.keys()])
              if (key.startsWith(s.name + ".")) bindings.delete(key);
            bindings.set(s.name, size);
            item.next = expression(s.expr, bindings);
            break;
          }
          case "assert":
            item.next = expression(s.expr, bindings);
            break;
          case "try": {
            // The error leaves here; the Ok payload continues, bound to the
            // name with the size known for the Result, as a match's Ok arm.
            const work = expression(s.expr, bindings),
              subject = pathOf(s.expr),
              sizes =
                subject !== null &&
                ir.info.get(nodeKey(s.expr.span))?.type?.kind === "result"
                  ? okPayloadSizes(bindings, subject, s.name)
                  : [];
            for (const key of [...bindings.keys()])
              if (key === s.name || key.startsWith(s.name + "."))
                bindings.delete(key);
            for (const [key, bound] of sizes) bindings.set(key, bound);
            item = { next: work, returned: work, upper: true };
            break;
          }
          case "return":
          case "propagate":
            item = {
              next: null,
              returned: expression(s.expr, bindings),
              upper: false,
            };
            break;
          case "if": {
            const test = expression(s.test, bindings);
            if (
              s.test.kind === "literal" &&
              typeof s.test.value === "boolean"
            ) {
              item = walk(s.test.value ? s.yes : s.no, new Map(bindings));
              item.next = item.next === null ? null : add(test, item.next);
              item.returned =
                item.returned === null ? null : add(test, item.returned);
            } else {
              const a = walk(s.yes, new Map(bindings)),
                b = walk(s.no, new Map(bindings));
              const n = join(a.next, b.next),
                r = join(a.returned, b.returned);
              item = {
                next: n === null ? null : add(test, n),
                returned: r === null ? null : add(test, r),
                upper: true,
              };
            }
            break;
          }
          case "match": {
            // The size known for a Result value is its Ok payload's size,
            // so the Ok arm's binding takes it (and its field paths).
            const subject = pathOf(s.expr),
              result =
                ir.info.get(nodeKey(s.expr.span))?.type?.kind === "result";
            const test = expression(s.expr, bindings),
              parts = s.arms.map((a) => {
                const inner = new Map(bindings);
                if (result && subject !== null && a.tag === "Ok" && a.binding)
                  for (const [k, v] of okPayloadSizes(
                    bindings,
                    subject,
                    a.binding,
                  ))
                    inner.set(k, v);
                return walk(a.body, inner);
              });
            const n = parts.reduce<Cost | null>(
                (n, p) => join(n, p.next),
                null,
              ),
              r = parts.reduce<Cost | null>(
                (n, p) => join(n, p.returned),
                null,
              );
            item = {
              next: n === null ? null : add(test, n),
              returned: r === null ? null : add(test, r),
              upper: true,
            };
            break;
          }
          case "for":
          case "retry": {
            const count = resolvedSize(s.count, bindings);
            grown = grownSizes(s.body, count, bindings);
            // Every iteration may see any value the body assigns.
            forgetReassigned(s, bindings);
            if (evaluate(count, d.meta.bounds) === 0n) {
              item.next = zero;
              break;
            }
            const a = walk(s.body, new Map(bindings)),
              n = evaluate(count, {});
            if (a.next === null && a.returned !== null) {
              item = {
                next: n !== null && n > 0n ? null : zero,
                returned: a.returned,
                upper: true,
              };
            } else {
              const all = join(a.next, a.returned) ?? zero,
                attempts = add(
                  multiply(count, all),
                  s.kind === "retry" && s.backoff && metric === "time"
                    ? backoffWaits(count, s.backoff)
                    : zero,
                ),
                work =
                  s.kind === "retry" && s.within && metric === "time"
                    ? withinLimit(attempts, size(s.within.expr), all)
                    : attempts;
              item = {
                next: work,
                returned: a.returned === null ? null : work,
                upper: true,
              };
            }
            break;
          }
          case "while": {
            // Only a stated bound limits the iterations; without one the
            // work stays unknown.
            grown = s.bound
              ? grownSizes(s.body, resolvedSize(s.bound, bindings), bindings)
              : undefined;
            forgetReassigned(s, bindings);
            const count: Cost = s.bound
                ? resolvedSize(s.bound, bindings)
                : { kind: "unknown", reason: "while loop without a bound" },
              test = expression(s.test, bindings),
              a = walk(s.body, new Map(bindings)),
              work = add(
                test,
                multiply(count, add(test, join(a.next, a.returned) ?? zero)),
              );
            item = {
              next: work,
              returned: a.returned === null ? null : work,
              upper: true,
            };
            break;
          }
          case "unknown":
            item.next = { kind: "unknown", reason: s.reason };
            break;
          case "own":
          case "move":
          case "transition":
            break;
        }
        forgetReassigned(s, bindings);
        for (const [name, size] of grown ?? []) bindings.set(name, size);
        if (item.returned !== null)
          returned = join(returned, add(next, item.returned));
        next = item.next === null ? null : add(next, item.next);
        up ||= item.upper;
      }
      return { next, returned, upper: up };
    }
    const annotations = costClauses(d.meta).filter(
      (c) =>
        c.metric === metric &&
        c.kind === (d.kind === "op" ? "cost" : "overhead"),
    );
    let cost: Cost = zero;
    if (d.kind === "op") {
      // An op that states any cost has stated its cost profile: a metric it
      // leaves out is zero for it. An op that states no cost stays unknown.
      const declaresCosts = costClauses(d.meta).some((c) => c.kind === "cost");
      const iface =
        d.member && ir.symbols.get(d.member.of)?.kind === "interface";
      if (iface && !annotations.length) {
        // An interface that states no cost for this metric costs what its
        // costliest implementation in the project declares; with no
        // implementation, or one without the operation, it is unknown.
        const impls = implementationsOf(ir, d);
        if (!impls?.length) {
          cost = {
            kind: "unknown",
            reason: impls
              ? `no implementation of ${d.name} states ${metric}`
              : `an implementation does not provide ${d.name}`,
          };
        } else {
          const each = impls.map((m) => infer(m, metric));
          cost = maximum(...each.map((s) => s.cost));
          upper ||= impls.length > 1 || each.some((s) => s.upper);
          for (const s of each) {
            for (const a of s.assumptions) assumptions.add(a);
            path.push(...s.path);
          }
          assumptions.add(
            `${d.id}: ${metric} is the maximum over its ${impls.length} implementation(s) in this project`,
          );
        }
      } else if (!annotations.length && declaresCosts)
        assumptions.add(`${d.id}: ${metric} exact 0 (not declared)`);
      // A timeout bounds the stated time; it is not more time.
      const timeout = metric === "time" ? timeoutOf(d) : null,
        stated = annotations.filter((c) => c.expr !== d.meta.timeout?.expr);
      if (!iface || annotations.length) {
        cost = stated.length
          ? add(...stated.map((c) => size(c.expr)))
          : declaresCosts
            ? zero
            : { kind: "unknown", reason: `no ${metric} summary for ${d.name}` };
        if (timeout) {
          const bound = bounded(cost, timeout, stated.length > 0);
          cost = bound.cost;
          upper ||= bound.upper;
        }
      }
      for (const a of stated)
        assumptions.add(
          `${d.id}: ${metric} ${a.quality} ${metric === "time" ? show(size(a.expr), formatDuration) : show(size(a.expr))}`,
        );
      if (timeout)
        assumptions.add(
          `${d.id}: time is at most its timeout ${show(timeout, formatDuration)}`,
        );
      upper ||= stated.some((a) => a.quality === "upper");
    } else {
      const p = d.body
        ? walk(d.body)
        : {
            next: d.expr ? expression(d.expr) : zero,
            returned: null,
            upper: false,
          };
      cost = add(
        join(p.next, p.returned) ?? zero,
        ...annotations.map((c) => size(c.expr)),
      );
      upper ||= p.upper || annotations.some((c) => c.quality === "upper");
      if (d.cancel) {
        const c = walk(d.cancel);
        cost = add(cost, join(c.next, c.returned) ?? zero);
        upper = true;
        assumptions.add(
          "Cancellation may follow any prefix; sum with cleanup is a conservative bound",
        );
      }
    }
    const r = {
      cost,
      upper,
      assumptions: [...assumptions],
      path: [...new Set(path)],
    };
    active.delete(key);
    memo.set(key, r);
    return r;
  }
  for (const d of ir.declarations)
    if (callable(d))
      for (const metric of metrics) {
        // The time metric counts milliseconds and is shown as durations.
        const display = (c: Cost) =>
          metric === "time" ? show(c, formatDuration) : show(c);
        const bounds = inputBounds(d),
          s = infer(d, metric),
          unknown = containsUnknown(s.cost),
          maximumValue = evaluate(s.cost, bounds),
          diagnostics: Finding[] = [],
          pendingBudgets: string[] = [],
          budgetChecks: {
            expression: string;
            status: string;
            reason: string;
            inputs?: Record<string, string>;
          }[] = [];
        for (const b of costClauses(d.meta).filter(
          (c) => c.kind === "budget" && c.metric === metric,
        )) {
          const constraint = size(b.expr);
          const comparison = compareBudget(
            s.cost,
            constraint,
            bounds,
            budgetWork,
          );
          budgetChecks.push({ expression: display(constraint), ...comparison });
          if (comparison.status === "unresolved") {
            const reason = `${d.name}: ${metric} budget ${display(constraint)} remains unresolved: ${comparison.reason}`;
            pendingBudgets.push(reason);
            const unbounded = namesIn(s.cost).filter(
                (name) => !Object.hasOwn(bounds, name),
              ),
              byType = unbounded.flatMap((name) => {
                const most = mostOfType(ir, d, name);
                return most === undefined ? [] : { name, most };
              });
            diagnostics.push({
              ...finding("K006", reason, b.span, "warning", [], [d.name], {
                kind: "not-compared",
                name: d.name,
                metric,
                allowed: display(constraint),
                ...(!unknown && { work: display(s.cost) }),
                open: unbounded.filter(
                  (name) => !byType.some((one) => one.name === name),
                ),
                ...(byType.length && { byType }),
              }),
              ...(restsOnWrong(s.cost) && { follows: true as const }),
            });
          }
          if (comparison.status === "exceeded")
            diagnostics.push(
              finding(
                "K002",
                `${d.name}: ${display(s.cost)} ${metric} may exceed budget ${display(constraint)}. ${comparison.reason}${
                  Object.keys(comparison.inputs).length
                    ? "; inputs: " +
                      Object.entries(comparison.inputs)
                        .map(([k, v]) => `${k}=${v}`)
                        .join(", ")
                    : ""
                }. This compares abstract work bounds; validate path feasibility.`,
                b.span,
                "error",
                [],
                [d.name],
                {
                  kind: "over-budget",
                  name: d.name,
                  metric,
                  allowed: display(constraint),
                  work: display(s.cost),
                },
              ),
            );
        }
        if (metric === "time" && d.kind === "op") {
          const over = statedOverTimeout(d);
          if (over) diagnostics.push(over);
        }
        const unvalidatedBudget =
          s.upper && diagnostics.some((d) => d.code === "K002");
        results.push(
          result(ir, d.id + "/cost/" + metric, "cost", {
            outcome:
              diagnostics.some((d) => d.severity === "error") &&
              !unvalidatedBudget
                ? "counterexample"
                : unknown || pendingBudgets.length || unvalidatedBudget
                  ? "inconclusive"
                  : "established",
            completion:
              unknown || pendingBudgets.length
                ? "incomplete"
                : unvalidatedBudget
                  ? "unsupported"
                  : "complete",
            ...(unvalidatedBudget
              ? { witnessValidation: "unvalidated" as const }
              : {}),
            ...(budgetChecks.length
              ? { method: "abstract_interpretation" as const }
              : {}),
            assumptions: s.assumptions,
            outstandingObligations: [
              ...(unknown ? [display(s.cost)] : []),
              ...pendingBudgets,
              ...(unvalidatedBudget
                ? [
                    "The upper work bound exceeds a budget, but source-path feasibility has not been validated. This is not a confirmed executable counterexample.",
                  ]
                : []),
            ],
            diagnostics,
            witnessOrDerivation: {
              metric,
              expression: display(s.cost),
              classification: unknown ? "unknown" : s.upper ? "upper" : "exact",
              maximum: maximumValue === null ? null : String(maximumValue),
              bounds,
              contributors: s.path,
              algebra: s.cost,
              budgetChecks,
            },
          }),
        );
      }
  ir.measurements.costOperations = operations;
  ir.measurements.costSummaries = memo.size;
  ir.measurements.budgetAlgebraOperations = budgetWork.operations;
  return results;
}
/**
 * Time a retry spends waiting: before each attempt after the first it waits
 * `base`, doubling each time, at most `cap`. A literal count gives the exact
 * sum; otherwise `count * cap` bounds it (count - 1 waits, each at most cap).
 */
function backoffWaits(
  count: Cost,
  backoff: NonNullable<Extract<Stmt, { kind: "retry" }>["backoff"]>,
): Cost {
  const base = size(backoff.base),
    cap = backoff.cap ? size(backoff.cap) : null;
  if (base.kind !== "constant" || (cap && cap.kind !== "constant"))
    return { kind: "unknown", reason: "backoff durations are not fixed" };
  if (count.kind === "constant") {
    const waits = count.value > 1n ? count.value - 1n : 0n,
      limit = 1n << 62n,
      tooLarge: Cost = {
        kind: "unknown",
        reason: "backoff exceeds the exact range",
      };
    if (base.value === 0n || waits === 0n) return constant(0n);
    // Doubling phase: the wait doubles from at least 1, so this runs fewer
    // than 64 times before it reaches the cap or the total passes the limit.
    let total = 0n,
      wait = base.value,
      done = 0n;
    while (done < waits && !(cap && wait >= cap.value)) {
      total += wait;
      done++;
      if (total > limit) return tooLarge;
      wait *= 2n;
    }
    // Capped phase: every remaining wait is the cap.
    if (cap) total += cap.value * (waits - done);
    return total > limit ? tooLarge : constant(total, true);
  }
  return cap
    ? multiply(count, cap)
    : {
        kind: "unknown",
        reason: "uncapped backoff with a count that is not fixed",
      };
}
/**
 * Time of a retry with `within x`: no attempt starts after x has passed, so
 * it takes at most x plus one attempt. That bound replaces the count-based
 * one when it is fixed and smaller, or when the count-based one is not fixed.
 */
function withinLimit(attempts: Cost, within: Cost, attempt: Cost): Cost {
  const limit = add(within, attempt);
  if (limit.kind !== "constant") return attempts;
  return attempts.kind === "constant" && attempts.value <= limit.value
    ? attempts
    : limit;
}
/** An operation's `timeout d` as a time cost, or null. */
function timeoutOf(d: Callable): Cost | null {
  return d.meta.timeout ? size(d.meta.timeout.expr) : null;
}
/** The stated time of an operation bounded by its timeout: the smaller when
 * both are fixed, else the fixed one (a call never outlasts its timeout). */
function bounded(
  cost: Cost,
  timeout: Cost,
  statedAny: boolean,
): { cost: Cost; upper: boolean } {
  if (!statedAny) return { cost: timeout, upper: true };
  if (cost.kind === "constant" && timeout.kind === "constant")
    return cost.value <= timeout.value
      ? { cost, upper: false }
      : { cost: timeout, upper: false };
  return timeout.kind === "constant"
    ? { cost: timeout, upper: true }
    : { cost, upper: true };
}
/** A warning when an operation states more fixed time than its timeout. */
function statedOverTimeout(d: Callable): Finding | null {
  const timeout = timeoutOf(d);
  const stated = d.meta.costs.filter((c) => c.metric === "time");
  if (!timeout || timeout.kind !== "constant" || !stated.length) return null;
  const total = add(...stated.map((c) => size(c.expr)));
  if (total.kind !== "constant" || total.value <= timeout.value) return null;
  const exact = stated.every((c) => c.quality === "exact");
  return finding(
    "K007",
    `${d.name} states ${show(total, formatDuration)} of time but times out after ${show(timeout, formatDuration)}; ${exact ? "every call times out" : "the timeout bounds it"}`,
    d.meta.timeout!.span,
    "warning",
    [],
    [d.name],
  );
}
/** The most that the type of an input, or of a field of one, lets it be. */
function mostOfType(
  ir: ProjectIR,
  d: Callable,
  name: string,
): string | undefined {
  const [input, ...fields] = name.split("."),
    param = d.params.find((p) => p.name === input);
  const type =
    param && fieldPathType(ir, ir.types.get(nodeKey(param.type.span)), fields);
  if (type?.kind !== "primitive" || !type.range) return undefined;
  return type.range.max.toString();
}
/** The largest value of each input a budget may assume: `bound p <= N`, and
 * `requires p <= N` (or `p < N`, or the mirrored form, also inside `&&`) on a
 * Nat or Duration parameter, a precondition every caller must establish. */
function inputBounds(d: Callable): Record<string, bigint> {
  const bounds = { ...d.meta.bounds };
  const sized = new Set(
    d.params
      .filter((p) => p.type.name === "Nat" || p.type.name === "Duration")
      .map((p) => p.name),
  );
  const limit = (e: Expr): void => {
    if (e.kind !== "binary") return;
    if (e.op === "&&") {
      limit(e.left);
      limit(e.right);
      return;
    }
    const [name, value, op] =
      e.left.kind === "name" && e.right.kind === "literal"
        ? [e.left.name, e.right.value, e.op]
        : e.right.kind === "name" && e.left.kind === "literal"
          ? [
              e.right.name,
              e.left.value,
              ({ ">=": "<=", ">": "<" } as Record<string, string>)[e.op] ?? "",
            ]
          : [null, null, ""];
    if (name === null || !sized.has(name) || typeof value !== "bigint") return;
    const most = op === "<=" ? value : op === "<" ? value - 1n : null;
    if (most === null || most < 0n) return;
    if (bounds[name] === undefined || most < bounds[name]) bounds[name] = most;
  };
  d.meta.requires.forEach(limit);
  return bounds;
}
