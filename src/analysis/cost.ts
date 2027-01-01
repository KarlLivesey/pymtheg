// SPDX-License-Identifier: MIT
import {
  askedAbout,
  boundCondition,
  condition,
  inRounds,
} from "../reporting/promises.js";
import {
  asResult,
  noteWork,
  type WorkNote,
  type WorkNotes,
} from "./cost-notes.js";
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
import { samePlace, type Place } from "../semantic/core-types.js";
import { result, type AnalysisResult } from "../reporting/report.js";
import { finding, type Finding } from "../shared/finding.js";
import {
  openCauses,
  throughImplementations,
} from "../reporting/open-causes.js";
import type { Taken } from "../shared/taken.js";
import type { Span } from "../shared/identity.js";
import { compareBudget, budgetLimits } from "./budget.js";
import {
  add,
  constant,
  containsUnknown,
  evaluate,
  maximum,
  multiply,
  restsOnWrong,
  show,
  shownSize,
  sizesIn,
  unknownsIn,
  zero,
  type Cost,
} from "./cost-terms.js";
import {
  held,
  inputsOf,
  isNumber,
  nothing,
  pathOf,
  sized,
  sizeOf,
  typeOf,
  valueOf,
  withSizes,
  type Known,
  type Scope,
} from "./sizes.js";
import { guaranteeCheck } from "./feasibility.js";
import {
  allowedInputs,
  inputBounds,
  mostOfType,
  shownInputs,
} from "./input-ends.js";
import { sendsTo, sentChannels } from "./cost-channels.js";
/** The binding that counts every value sent on `channel` so far. */
const sentSoFar = (channel: string) => `\0sent ${channel}`;
/** What a branch or loop body reassigns is no longer known after it. */
function forgetReassigned(s: Stmt, scope: Scope): void {
  for (const b of blocks(s))
    for (const name of assignedNames(b))
      scope.set(name, nothing(`${name} is reassigned in a branch or loop`));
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
  ir: ProjectIR,
  body: Stmt[],
  name: string,
  scope: Scope,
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
      step = sizeOf(valueOf(ir, other, scope));
    } else if (s.kind === "if" || s.kind === "match") {
      const sides = blocks(s).map((b) =>
        joinGrowth(ir, b, name, scope, changed),
      );
      if (sides.some((x) => x === null)) return null;
      step = maximum(...(sides as Cost[]));
    } else if (s.kind === "for" || s.kind === "retry" || s.kind === "while") {
      const inner = joinGrowth(ir, s.body, name, scope, changed),
        bound = s.kind === "while" ? s.bound : s.count;
      if (inner === null || (bound && !fixed(bound))) return null;
      const count: Cost =
        s.kind === "while"
          ? s.bound
            ? sizeOf(valueOf(ir, s.bound, scope))
            : { kind: "unknown", reason: "while loop without a bound" }
          : sizeOf(valueOf(ir, s.count, scope));
      step = multiply(count, inner);
    } else if (blocks(s).some((b) => assignedNames(b).has(name))) return null;
    total = add(total, step);
  }
  return total;
}
/** The sizes a loop of `count` runs leaves on the locals it only adds onto:
 * each one's size before the loop plus `count` runs' growth. */
function grownSizes(
  ir: ProjectIR,
  body: Stmt[],
  count: Cost,
  scope: Scope,
): Scope {
  const grown: Scope = new Map(),
    changed = assignedNames(body);
  for (const name of changed) {
    const before = scope.get(name);
    const growth = before && joinGrowth(ir, body, name, scope, changed);
    if (before && growth)
      grown.set(name, sized(add(sizeOf(before), multiply(count, growth))));
  }
  return grown;
}
interface Summary {
  cost: Cost;
  upper: boolean;
  assumptions: string[];
  notes: WorkNotes;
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
    causes = openCauses(ir, throughImplementations(ir)),
    undecided = new Set(
      ir.diagnostics.flatMap(({ about }) =>
        about?.kind === "undecided" ? [about.what] : [],
      ),
    ),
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
        notes: new Map(),
        path: [d.name],
      };
    if (active.has(key))
      return {
        cost: { kind: "unknown", reason: `recursive call ${d.name}` },
        upper: true,
        assumptions: [],
        notes: new Map(),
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
        notes: new Map(),
        path: [d.name],
      };
    active.add(key);
    let upper = false;
    const assumptions = new Set<string>(),
      notes = new Map<string, WorkNote>(),
      note = (one: WorkNote) => noteWork(notes, one),
      path = [d.name],
      bounds = inputBounds(ir, d);
    /** How much `e` is at most, in terms of the inputs. */
    const size = (e: Expr, scope: Scope = inputsOf(d)) =>
      sizeOf(valueOf(ir, e, scope));
    /** What its callers are asked about these sizes. */
    const asked = (...costs: Cost[]) =>
      askedAbout(
        ir,
        d,
        costs.flatMap((cost) =>
          [...sizesIn(cost)].map(([, { of }]) => of.name),
        ),
      );
    /** Whether nothing goes round, by itself or by what callers are asked. */
    const isNone = (count: Cost) => {
      if (evaluate(count, bounds) !== 0n) return false;
      for (const one of asked(count)) note({ taken: one });
      return true;
    };
    const isBudgetFixed = costClauses(d.meta).some(
      (c) =>
        c.kind === "budget" &&
        c.metric === metric &&
        size(c.expr).kind === "constant",
    );
    /** Within a branch, all that its block sends is counted already. */
    let branchDepth = 0;
    function expression(e: Expr, scope: Scope = inputsOf(d)): Cost {
      if (e.kind === "unknown") return { kind: "unknown", reason: e.reason };
      if (e.kind === "call") {
        const target = ir.info.get(nodeKey(e.span))?.target,
          callee = target ? ir.symbols.get(target) : undefined;
        const argumentCost = add(
          ...e.args.map((a) => expression(a.expr, scope)),
        );
        return callee && callable(callee)
          ? add(
              argumentCost,
              call(
                callee,
                e.args.map((a) => a.expr),
                scope,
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
        return expression(e.left, scope);
      if (e.kind === "quantifier") {
        // The body runs at most once per element.
        upper = true;
        return add(
          expression(e.binder.size, scope),
          multiply(
            size(e.binder.size, scope),
            expression(
              e.body,
              new Map(scope).set(e.binder.name, held(e.binder)),
            ),
          ),
        );
      }
      if (e.kind === "if" || e.kind === "match") {
        const test = expression(e.kind === "if" ? e.test : e.expr, scope);
        if (
          e.kind === "if" &&
          e.test.kind === "literal" &&
          typeof e.test.value === "boolean"
        )
          return add(test, expression(e.test.value ? e.yes : e.no, scope));
        upper = true;
        const branches =
          e.kind === "if"
            ? [e.yes, e.no].map((one) => expression(one, scope))
            : e.arms.map((arm) =>
                expression(arm.value, inArm(e.expr, arm, scope)),
              );
        return add(test, branches.reduce<Cost | null>(join, null) ?? zero);
      }
      if (e.kind === "binary" && ["&&", "||"].includes(e.op)) {
        upper = true;
        return add(expression(e.left, scope), expression(e.right, scope));
      }
      return add(...exprChildren(e).map((child) => expression(child, scope)));
    }
    /** The names in an arm of a match: the size known of a Result is that of
     * what it holds when it is Ok. */
    function inArm(
      subject: Expr,
      arm: { tag: string; binding: string | null; span: Span },
      scope: Scope,
    ): Scope {
      const inner = new Map(scope);
      if (!arm.binding) return inner;
      const isOk = arm.tag === "Ok" && typeOf(ir, subject)?.kind === "result";
      const own = held({ name: arm.binding, span: arm.span }),
        value = isOk ? valueOf(ir, subject, scope) : own;
      return inner.set(arm.binding, value.kind === "nothing" ? own : value);
    }
    /** A cost or a size of `callee` as its caller counts it: that of an input is
     * that of what is handed over. Anything else there is something of its own,
     * which the caller cannot know. */
    function asCalled(
      c: Cost,
      callee: Callable,
      given: readonly Known[],
    ): Cost {
      const of = (terms: Cost[]) =>
        terms.map((t) => asCalled(t, callee, given));
      switch (c.kind) {
        case "variable": {
          const input = callee.params.findIndex((p) => samePlace(p, c.size.of));
          return input < 0
            ? {
                kind: "unknown",
                reason: `size of ${shownSize(c.size)} in ${callee.name}`,
              }
            : sizeOf(pathOf(given[input]!, c.size.path));
        }
        case "add":
          return add(...of(c.terms));
        case "multiply":
          return multiply(...of(c.terms));
        case "maximum":
          return maximum(...of(c.terms));
        default:
          return c;
      }
    }
    const handedOver = (callee: Callable, args: Expr[], scope: Scope) =>
      callee.params.map((_, i) =>
        args[i] ? valueOf(ir, args[i], scope) : nothing("missing argument"),
      );
    function call(
      callee: Callable,
      args: Expr[],
      scope: Scope = inputsOf(d),
    ): Cost {
      const summary = infer(callee, metric);
      if (callee.meta.requires.length)
        assumptions.add(
          `Cost contract for ${callee.id} assumes its declared preconditions`,
        );
      for (const pre of callee.meta.requires)
        note({ taken: condition(ir, "callers", callee.id, pre.span) });
      upper ||= summary.upper;
      for (const a of summary.assumptions) assumptions.add(a);
      for (const one of summary.notes.values()) note(one);
      path.push(...summary.path);
      return asCalled(summary.cost, callee, handedOver(callee, args, scope));
    }
    /** What comes back of a call, as `binding`: with the sizes that the callee
     * says it has (`ensures result.f.count <= E`, with `<`, `==` or the
     * mirrored form, or `bound result <= N`). */
    function cameBack(
      callee: Callable,
      args: Expr[],
      scope: Scope,
      binding: Place,
    ): Known {
      const sizes: { path: readonly string[]; cost: Cost }[] = [],
        given = handedOver(callee, args, scope);
      // In a postcondition `result` is what comes back, also where an input
      // is called so.
      const back = { name: "result", span: callee.result.span },
        own = inputsOf(callee).set("result", held(back));
      const type = ir.types.get(nodeKey(callee.result.span)),
        isCounted = !isNumber(type?.kind === "result" ? type.ok : type);
      /** Where two hold for one size, the smaller one counts, whichever is
       * written first. For a budget that is a number that is what they are at
       * most; else one that depends on an input may be what it is held by. */
      const isTighter = (next: Cost, known: Cost, isWhole: boolean) => {
        const [a, b] = [next, known].map((cost) =>
          evaluate(cost, isBudgetFixed ? bounds : undefined),
        );
        if (a == null) return false;
        return b == null ? isBudgetFixed || (isWhole && !isCounted) : a < b;
      };
      const learn = (
        path: readonly string[],
        cost: Cost,
        from: string,
        taken: Taken,
      ) => {
        const known = sizes.find((x) => x.path.join(".") === path.join("."));
        if (!known) sizes.push({ path, cost });
        else if (isTighter(cost, known.cost, !path.length)) known.cost = cost;
        else return;
        assumptions.add(
          `Result size of ${callee.id} assumes its declared ${from}`,
        );
        note({ taken });
      };
      // Comparisons, also inside `&&`.
      const clauses = (e: Expr, names: Scope): void => {
        if (e.kind !== "binary") return;
        if (e.op === "&&") {
          clauses(e.left, names);
          clauses(e.right, names);
          return;
        }
        const [small, large] = ["<=", "<", "=="].includes(e.op)
          ? [e.left, e.right]
          : [e.right, e.left];
        for (const [part, limit] of e.op === "=="
          ? [
              [small, large],
              [large, small],
            ]
          : [">=", ">", "<=", "<"].includes(e.op)
            ? [[small, large]]
            : []) {
          const what = size(part!, names);
          if (what.kind !== "variable" || !samePlace(what.size.of, back))
            continue;
          if (e.op !== "==" && !isNumber(typeOf(ir, part!))) continue;
          const cost = asCalled(size(limit!, names), callee, given);
          if (!containsUnknown(cost))
            learn(
              what.size.path,
              cost,
              "postcondition",
              condition(ir, "answers", callee.id, e.span),
            );
        }
      };
      // An impossible contract sizes nothing: no result satisfies it.
      const possible = guaranteesPossible(callee);
      for (const e of possible ? callee.meta.ensures : []) {
        clauses(e, own);
        // `match result { Ok(items) => items.count <= E, _ => true }`.
        if (
          e.kind === "match" &&
          e.expr.kind === "name" &&
          e.expr.name === "result"
        )
          for (const arm of e.arms)
            if (
              arm.tag === "Ok" &&
              arm.binding &&
              guaranteesPossible(callee, arm)
            )
              clauses(arm.value, inArm(e.expr, arm, own));
      }
      const stated = declaredResultBound(callee);
      if (stated !== undefined)
        learn(
          [],
          constant(stated),
          "bound",
          boundCondition(ir, callee, "result"),
        );
      return withSizes(sizes, held(binding));
    }
    /** How much was sent on each channel once these statements have run. A
     * branch may send on what it receives, so a channel is counted after those
     * it waits for, in whichever order they are written; in a ring nobody can
     * tell. */
    function countSent(
      body: Stmt[],
      scope: Scope,
      channels: string[] = [...sentChannels(body)],
    ): void {
      const sent = (channel: string) => {
        const before = scope.get(sentSoFar(channel));
        return add(
          before ? sizeOf(before) : zero,
          sendsTo(channel, body, (e) => size(e, scope)),
        );
      };
      const learn = (channel: string, cost: Cost) =>
        scope.set(sentSoFar(channel), sized(cost)).set(channel, sized(cost));
      let open = channels;
      for (const channel of open)
        scope.set(channel, nothing(`${channel} is sent on by another branch`));
      for (let left = Infinity; open.length < left; ) {
        left = open.length;
        open = open.filter((channel) => {
          const cost = sent(channel);
          if (containsUnknown(cost)) return true;
          learn(channel, cost);
          return false;
        });
      }
      for (const channel of open) learn(channel, sent(channel));
    }
    function walk(body: Stmt[], scope: Scope = inputsOf(d)): Paths {
      let next: Cost | null = zero,
        returned: Cost | null = null,
        up = false;
      for (const s of body) {
        operations++;
        if (next === null) break;
        let item: Paths = { next: zero, returned: null, upper: false };
        // Locals a loop only adds onto keep a size after it.
        let grown: Scope | undefined;
        switch (s.kind) {
          case "invoke": {
            const id = ir.info.get(nodeKey(s.span))?.target,
              callee = id ? ir.symbols.get(id) : undefined;
            item.next = add(
              ...s.args.map((a) => expression(a.expr, scope)),
              callee && callable(callee)
                ? call(
                    callee,
                    s.args.map((a) => a.expr),
                    scope,
                  )
                : { kind: "unknown", reason: `unknown callee ${s.name}` },
            );
            if (s.binding && callee && callable(callee))
              scope.set(
                s.binding,
                cameBack(
                  callee,
                  s.args.map((a) => a.expr),
                  scope,
                  { name: s.binding, span: s.span },
                ),
              );
            break;
          }
          case "parallel": {
            // Branches run at once: elapsed time is the longest branch, and
            // work in every other metric adds up.
            if (s.each) {
              // One call per element, all at once: time is one call's,
              // other work is per element.
              const count = size(s.each.count, scope);
              // A provably empty fan-out makes no call, as a loop.
              if (isNone(count)) {
                item.next = zero;
                break;
              }
              const element = held({ name: s.each.name, span: s.span }),
                one =
                  walk(s.body, new Map(scope).set(s.each.name, element)).next ??
                  zero;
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
            if (shared) countSent(s.body, scope);
            if (shared) branchDepth++;
            const branches = s.body.map((b) =>
              b.kind === "branch"
                ? walk(b.body, new Map(scope))
                : walk([b], scope),
            );
            if (shared) branchDepth--;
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
          case "recv":
            scope.set(s.name, held({ name: s.name, span: s.span }));
            break;
          case "send":
            item.next = expression(s.value, scope);
            break;
          case "select": {
            // One arm runs: its send's value, then its statements.
            const parts = s.arms.map((arm) => {
              const inner = new Map(scope);
              if (arm.op === "recv")
                inner.set(arm.name, held({ name: arm.name, span: arm.span }));
              const body = walk(arm.body, inner);
              const value =
                arm.op === "send" ? expression(arm.value, scope) : zero;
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
            item.next = expression(s.expr, scope);
            scope.set(s.name, valueOf(ir, s.expr, scope));
            break;
          }
          case "assert":
            item.next = expression(s.expr, scope);
            break;
          case "try": {
            // The error leaves here; the Ok payload continues, bound to the
            // name with the size known for the Result, as a match's Ok arm.
            const work = expression(s.expr, scope),
              arm = { tag: "Ok", binding: s.name, span: s.span };
            scope.set(s.name, inArm(s.expr, arm, scope).get(s.name)!);
            item = { next: work, returned: work, upper: true };
            break;
          }
          case "return":
          case "propagate":
            item = {
              next: null,
              returned: expression(s.expr, scope),
              upper: false,
            };
            break;
          case "if": {
            const test = expression(s.test, scope);
            if (
              s.test.kind === "literal" &&
              typeof s.test.value === "boolean"
            ) {
              item = walk(s.test.value ? s.yes : s.no, new Map(scope));
              item.next = item.next === null ? null : add(test, item.next);
              item.returned =
                item.returned === null ? null : add(test, item.returned);
            } else {
              const a = walk(s.yes, new Map(scope)),
                b = walk(s.no, new Map(scope));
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
            const test = expression(s.expr, scope),
              parts = s.arms.map((arm) =>
                walk(arm.body, inArm(s.expr, arm, scope)),
              );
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
            const count = size(s.count, scope);
            grown = grownSizes(ir, s.body, count, scope);
            // Every iteration may see any value the body assigns.
            forgetReassigned(s, scope);
            if (isNone(count)) {
              item.next = zero;
              break;
            }
            const round = new Map(scope);
            if (s.kind === "for")
              round.set(s.name, held({ name: s.name, span: s.span }));
            const a = walk(s.body, round),
              n = evaluate(count);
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
                    ? withinLimit(attempts, size(s.within.expr, scope), all)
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
              ? grownSizes(ir, s.body, size(s.bound, scope), scope)
              : undefined;
            forgetReassigned(s, scope);
            const count: Cost = s.bound
                ? size(s.bound, scope)
                : { kind: "unknown", reason: "while loop without a bound" },
              test = expression(s.test, scope),
              a = walk(s.body, new Map(scope)),
              round = add(test, join(a.next, a.returned) ?? zero),
              work = add(test, multiply(count, round));
            if (s.bound && (evaluate(round) !== 0n || grown?.size))
              note({ taken: inRounds(ir, d, s.bound) });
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
        forgetReassigned(s, scope);
        if (!branchDepth && s.kind !== "parallel") {
          const thereAfter = [...sentChannels([s])].filter((c) => scope.has(c));
          countSent([s], scope, thereAfter);
        }
        for (const [name, value] of grown ?? []) scope.set(name, value);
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
    const amountOf = (e: Expr) =>
      metric === "time" ? show(size(e), formatDuration) : show(size(e));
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
          // Each has the inputs of this one, in names of its own.
          cost = maximum(
            ...each.map((s, i) =>
              asCalled(
                s.cost,
                impls[i]!,
                impls[i]!.params.map((_, at) =>
                  d.params[at]
                    ? held(d.params[at])
                    : nothing("missing argument"),
                ),
              ),
            ),
          );
          upper ||= impls.length > 1 || each.some((s) => s.upper);
          for (const s of each) {
            for (const a of s.assumptions) assumptions.add(a);
            for (const one of s.notes.values()) note(one);
            path.push(...s.path);
          }
          note({
            counted: {
              way: "implementations",
              of: d.id,
              number: impls.length,
            },
          });
          assumptions.add(
            `${d.id}: ${metric} is the maximum over its ${impls.length} implementation(s) in this project`,
          );
        }
      } else if (!annotations.length && declaresCosts) {
        assumptions.add(`${d.id}: ${metric} exact 0 (not declared)`);
        note({ part: { of: d.id, span: d.span, says: "nothing" } });
      }
      // A timeout bounds the stated time; it is not more time.
      const timeout = metric === "time" ? timeoutOf(ir, d) : null,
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
      for (const a of stated) {
        const amount = amountOf(a.expr);
        assumptions.add(`${d.id}: ${metric} ${a.quality} ${amount}`);
        note({
          part: { of: d.id, span: a.span, says: a.quality, amount },
        });
      }
      if (timeout) {
        const amount = show(timeout, formatDuration);
        assumptions.add(`${d.id}: time is at most its timeout ${amount}`);
        note({
          part: {
            of: d.id,
            span: d.meta.timeout?.span ?? d.span,
            says: "timeout",
            amount,
          },
        });
      }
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
      for (const { span, quality, expr } of annotations)
        note({
          part: {
            of: d.id,
            overhead: true,
            span,
            says: quality,
            amount: amountOf(expr),
          },
        });
      if (d.cancel) {
        const c = walk(d.cancel);
        cost = add(cost, join(c.next, c.returned) ?? zero);
        upper = true;
        assumptions.add(
          "Cancellation may follow any prefix; sum with cleanup is a conservative bound",
        );
        note({ counted: { way: "cancel", of: d.id } });
      }
    }
    const r = {
      cost,
      upper,
      assumptions: [...assumptions],
      notes,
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
        const bounds = inputBounds(ir, d),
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
        const { takes, ...workNotes } = asResult(s.notes, metric),
          sizes = new Map(sizesIn(s.cost));
        for (const b of costClauses(d.meta).filter(
          (c) => c.kind === "budget" && c.metric === metric,
        )) {
          const constraint = sizeOf(valueOf(ir, b.expr, inputsOf(d)));
          for (const [key, size] of sizesIn(constraint)) sizes.set(key, size);
          const comparison = compareBudget(
            s.cost,
            constraint,
            bounds,
            budgetWork,
            allowedInputs(ir, d, bounds, [s.cost, constraint]),
          );
          budgetChecks.push({
            expression: display(constraint),
            status: comparison.status,
            reason: comparison.reason,
            ...("inputs" in comparison && { inputs: comparison.inputs }),
          });
          if (comparison.status === "unresolved") {
            const reason = `${d.name}: ${metric} budget ${display(constraint)} remains unresolved: ${comparison.reason}`;
            pendingBudgets.push(reason);
            const unbounded = [...sizesIn(s.cost)].flatMap(([key, size]) =>
                bounds.get(key)?.most === undefined ? size : [],
              ),
              byType = unbounded.flatMap((size) => {
                const most = mostOfType(ir, d, size);
                return most === undefined
                  ? []
                  : { name: shownSize(size), most };
              }),
              said = new Set(byType.map(({ name }) => name));
            diagnostics.push({
              ...finding("K006", reason, b.span, "warning", [], [d.name], {
                kind: "not-compared",
                name: d.name,
                metric,
                allowed: display(constraint),
                ...(!unknown && { work: display(s.cost) }),
                open: unbounded
                  .map(shownSize)
                  .filter((name) => !said.has(name)),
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
                  ...(Object.keys(comparison.inputs).length && {
                    example: {
                      inputs: shownInputs(ir, d, comparison.given, [
                        s.cost,
                        constraint,
                      ]),
                      work: display(constant(comparison.actual)),
                      allowed: display(constant(comparison.limit)),
                    },
                  }),
                },
              ),
            );
        }
        if (metric === "time" && d.kind === "op") {
          const over = statedOverTimeout(ir, d);
          if (over) diagnostics.push(over);
        }
        // What is wrong or undecided is the reason, and no name of a term.
        const stopped = unknown ? causes(d.id) : [],
          isStop = ({ reason, isWrong }: { reason: string; isWrong?: true }) =>
            isWrong || undecided.has(reason),
          isStopped = unknownsIn(s.cost).some(isStop);
        const unvalidatedBudget =
          s.upper && diagnostics.some((d) => d.code === "K002");
        const outstandingObligations = [
          ...(unknown ? [display(s.cost)] : []),
          ...pendingBudgets,
          ...(unvalidatedBudget
            ? [
                "The upper work bound exceeds a budget, but source-path feasibility has not been validated. This is not a confirmed executable counterexample.",
              ]
            : []),
        ];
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
            takes: [
              ...takes,
              ...askedAbout(
                ir,
                d,
                [...sizes.values()].map(({ of }) => of.name),
              ),
            ],
            outstandingObligations,
            // One is enough to stop it: the rest of the sum says nothing yet.
            open: isStopped ? stopped : [],
            diagnostics,
            witnessOrDerivation: {
              metric,
              expression: display(s.cost),
              classification: unknown ? "unknown" : s.upper ? "upper" : "exact",
              maximum: maximumValue === null ? null : String(maximumValue),
              bounds: {
                ...d.meta.bounds,
                ...Object.fromEntries(
                  [...bounds.values()].flatMap(({ size, most }) =>
                    most === undefined ? [] : [[shownSize(size), most]],
                  ),
                ),
              },
              contributors: s.path,
              ...workNotes,
              algebra: named(s.cost),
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
  const base = duration(backoff.base),
    cap = backoff.cap ? duration(backoff.cap) : null;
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
function timeoutOf(ir: ProjectIR, d: Callable): Cost | null {
  return d.meta.timeout
    ? sizeOf(valueOf(ir, d.meta.timeout.expr, inputsOf(d)))
    : null;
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
function statedOverTimeout(ir: ProjectIR, d: Callable): Finding | null {
  const timeout = timeoutOf(ir, d);
  const stated = d.meta.costs.filter((c) => c.metric === "time");
  if (!timeout || timeout.kind !== "constant" || !stated.length) return null;
  const total = add(
    ...stated.map((c) => sizeOf(valueOf(ir, c.expr, inputsOf(d)))),
  );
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
/** A cost as the report has it, with the names that are shown. */
function named(c: Cost): unknown {
  return c.kind === "variable"
    ? { kind: c.kind, name: shownSize(c.size) }
    : "terms" in c
      ? { kind: c.kind, terms: c.terms.map(named) }
      : c;
}
/** A time that a design writes with its unit. */
const duration = (e: Expr): Cost =>
  e.kind === "literal" && typeof e.value === "bigint" && e.value >= 0n
    ? constant(e.value, e.duration)
    : { kind: "unknown", reason: "a time that is not fixed" };
