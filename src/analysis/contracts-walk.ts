// SPDX-License-Identifier: MIT
import {
  assignedNames,
  blocks,
  nodeKey,
  expressions,
  exprChildren,
  type Expr,
  type Stmt,
} from "../language/ast.js";
import {
  rememberPredicate,
  fact,
  truth,
  refineResolved,
  feasible,
  joinFacts,
  unknown,
  typeFact,
  pathFact,
  conditionalPath,
  expressionAssumptions,
  type Fact,
  type Facts,
  withinType,
} from "./facts.js";
import {
  bindFact,
  fieldPathsAsNames,
  forgetPaths,
  mapFactChildren,
} from "./facts-core.js";
import { relateBelow } from "./facts-relations.js";
import { relateDefinition } from "./facts-affine.js";
import type { ProjectIR } from "../semantic/core.js";
import { result, type AnalysisResult } from "../reporting/report.js";
import { finding, type Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import {
  checkCall,
  countStep,
  hasCall,
  type ContractScope,
} from "./contracts-call.js";
import {
  checkDefined,
  narrowing,
  rangedArithmetic,
  requirement,
} from "./contracts-defined.js";
import type { GuardPlace } from "./open-conditions.js";
import { sizeFact } from "./facts-sizes.js";
import { eachOnce } from "../shared/open.js";

/** Checks what has no room for a guard of its own, which stands elsewhere. */
function guardedAt<T>(
  scope: ContractScope,
  place: GuardPlace | undefined,
  check: () => T,
): T {
  const before = scope.guardPlace;
  scope.guardPlace = place;
  const checked = check();
  scope.guardPlace = before;
  return checked;
}
/** The guard of a loop is asked again after each pass. */
const inHead = (
  scope: ContractScope,
  { test, body }: Extract<Stmt, { kind: "while" }>,
  env: Facts,
) =>
  guardedAt(scope, { isParallel: false, another: assignedNames(body) }, () =>
    checkExpression(scope, test, env),
  );

/** Check calls inside an expression, following short-circuit evaluation. */
export function checkExpression(
  scope: ContractScope,
  e: Expr,
  env: Facts,
): void {
  const { ir } = scope;
  countStep(scope, env);
  if (e.kind === "binary" && ["&&", "||"].includes(e.op)) {
    checkExpression(scope, e.left, env);
    const left = truth(ir, e.left, env);
    const needed = e.op === "&&";
    if (left === !needed) return;
    const right = new Map(env);
    if (left === null) right.set(conditionalPath, unknown);
    refineResolved(ir, right, e.left, needed);
    if (feasible(right)) checkExpression(scope, e.right, right);
    return;
  }
  if (e.kind === "if") {
    // Each branch is checked only where it can run, under its own condition.
    checkExpression(scope, e.test, env);
    const test = truth(ir, e.test, env);
    for (const [branch, taken] of [
      [e.yes, true],
      [e.no, false],
    ] as const) {
      if (test === !taken) continue;
      const path = new Map(env);
      if (test === null) path.set(conditionalPath, unknown);
      refineResolved(ir, path, e.test, taken);
      if (feasible(path)) checkExpression(scope, branch, path);
    }
    return;
  }
  if (e.kind === "match") {
    checkExpression(scope, e.expr, env);
    for (const arm of e.arms) {
      const path = new Map(env);
      path.set(conditionalPath, unknown);
      if (arm.binding) bindFact(path, arm.binding, arm.span);
      checkExpression(scope, arm.value, path);
    }
    return;
  }
  if (e.kind === "quantifier") {
    checkExpression(scope, e.binder.size, env);
    const { name, size, span } = e.binder;
    const each = roundOf(ir, env, name, size, { body: [], span });
    if (!each) return;
    if (!surelyRuns(roundsOf(ir, size, env)))
      each.set(conditionalPath, unknown);
    checkExpression(scope, e.body, each);
    return;
  }
  if (e.kind === "call") checkCall(scope, e.span, e.args, env);
  const need = requirement(scope.ir, e);
  if (need) checkDefined(scope, need, e.span, env);
  // Replayed at the operation, named by its right operand: nested
  // operations share their start.
  const ranged = rangedArithmetic(scope.ir, e);
  if (ranged && e.kind === "binary")
    checkDefined(scope, ranged, e.span, env, e.right.span.start);
  for (const child of exprChildren(e)) checkExpression(scope, child, env);
}
/**
 * What a loop's body assigns may hold any value on any iteration. Each such
 * value is a new binding of this loop, so a relation recorded on an earlier
 * binding of it (before this loop, or in an earlier loop) no longer applies.
 * A local at least 0 before the loop, that the body only ever assigns a Nat,
 * stays at least 0.
 */
function forget(
  ir: ProjectIR,
  env: Facts,
  loop: Stmt & { body: Stmt[] },
): void {
  const binding = `${nodeKey(loop.span)}/loop`;
  const natural = naturalAssignments(ir, loop.body);
  for (const name of assignedNames(loop.body)) {
    const before = env.get(name);
    forgetPaths(env, name);
    const stays =
      natural.get(name) === true &&
      before?.kind === "integer" &&
      before.min !== null &&
      before.min >= 0n;
    env.set(
      name,
      stays
        ? { kind: "integer", min: 0n, max: null, bindingId: binding }
        : { ...unknown, bindingId: binding },
    );
  }
}
const worstFirst: AnalysisResult["outcome"][] = [
  "counterexample",
  "inconclusive",
  "not_run",
  "no_counterexample",
  "established",
];
/** One result for each property, however often it was asked: the worst of its
 * outcomes, with all that any of them rests on, found or left open. */
function together(results: AnalysisResult[]): AnalysisResult[] {
  const asked = new Map<string, AnalysisResult[]>();
  for (const one of results) {
    const same = asked.get(one.propertyId);
    if (same) same.push(one);
    else asked.set(one.propertyId, [one]);
  }
  return [...asked.values()].map((all) => {
    const [worst, ...rest] = all.toSorted(
      (a, b) => worstFirst.indexOf(a.outcome) - worstFirst.indexOf(b.outcome),
    );
    if (!rest.length) return worst!;
    const every = [worst!, ...rest],
      found = new Map<string, Finding>();
    for (const one of every.flatMap(({ diagnostics }) => diagnostics)) {
      const key = `${one.code} ${nodeKey(one.span)}`;
      if (!found.has(key)) found.set(key, one);
    }
    return {
      ...worst!,
      assumptions: [...new Set(every.flatMap((one) => one.assumptions))],
      outstandingObligations: [
        ...new Set(every.flatMap((one) => one.outstandingObligations)),
      ],
      open: eachOnce(every.flatMap((one) => one.open ?? [])),
      diagnostics: [...found.values()],
    };
  });
}
/** Per local the body assigns: whether every assignment gives it a Nat. */
function naturalAssignments(ir: ProjectIR, body: Stmt[]): Map<string, boolean> {
  const natural = new Map<string, boolean>();
  const visit = (statements: Stmt[]): void => {
    for (const s of statements) {
      if (s.kind === "assign") {
        const type = ir.info.get(nodeKey(s.expr.span))?.type;
        natural.set(
          s.name,
          (natural.get(s.name) ?? true) &&
            type?.kind === "primitive" &&
            type.name === "Nat",
        );
      }
      for (const b of blocks(s)) visit(b);
    }
  };
  visit(body);
  return natural;
}
/** Check the postconditions at one return or fall-through exit. */
export function checkReturn(
  scope: ContractScope,
  env: Facts,
  e: Expr | null,
): void {
  const { ir, owner } = scope;
  scope.exits++;
  if (!owner.meta.ensures.length) return;
  countStep(scope, env, owner.meta.ensures.length);
  const returned = e ? fact(ir, e, env) : unknown;
  const values = new Map(env);
  values.set(returnKey, returned);
  for (const assumed of returned.assumptions ??
    env.get(pathFact)?.assumptions ??
    [])
    scope.postAssumptions.add(assumed);
  for (const condition of owner.meta.ensures) {
    const substituted = replaceResult(condition, e);
    const valid = truth(ir, substituted, values);
    if (valid === false && env.has(conditionalPath)) {
      scope.conditionalReturns.push(
        finding(
          "C009",
          "Return violates its postcondition if reached. Source-path reachability has not been validated.",
          e?.span ?? owner.span,
          "warning",
          [condition.span],
        ),
      );
      scope.postPending.push(
        "Validate source-path reachability for this return.",
      );
    } else if (valid === false)
      scope.postFailures.push(
        finding(
          "C005",
          "Return violates its postcondition",
          e?.span ?? owner.span,
          "error",
          [condition.span],
        ),
      );
    else if (valid === null)
      scope.postPending.push(
        "Postcondition is outside supported scalar reasoning",
      );
  }
}
/** How many rounds there are over `count`: its value, or how much it holds. */
function roundsOf(ir: ProjectIR, count: Expr, env: Facts): Fact {
  const type = ir.info.get(nodeKey(count.span))?.type;
  return type?.kind === "primitive" && type.name === "Nat"
    ? fact(ir, count, env)
    : (sizeFact(ir, count, env)?.fact ?? unknown);
}
const surelyRuns = (
  rounds: Fact,
): rounds is Fact & { kind: "integer"; min: bigint } =>
  rounds.kind === "integer" && rounds.min !== null && rounds.min > 0n;
/** What is known in a round over `count`, which is held as `name`; null where
 * there is none. */
function roundOf(
  ir: ProjectIR,
  env: Facts,
  name: string,
  count: Expr,
  { body, span }: { body: Stmt[]; span: Span },
): Facts | null {
  const child = new Map(env),
    type = ir.info.get(nodeKey(count.span))?.type;
  const rounds = roundsOf(ir, count, env),
    max = rounds.kind === "integer" ? rounds.max : null;
  if (max !== null && max <= 0n) return null;
  let value: Fact = unknown;
  if (type?.kind === "list" && type.element.kind === "primitive")
    value = typeFact({ name: type.element.name, args: [], span: count.span });
  else if (type?.kind === "primitive" && type.name === "Nat")
    value = {
      kind: "integer",
      min: 0n,
      max: max !== null ? max - 1n : null,
      ...(rounds.assumptions ? { assumptions: rounds.assumptions } : {}),
    };
  bindFact(child, name, span, value);
  // Of a name or a field path more is known: `for i in n` has i < n, and what
  // `for x in xs` goes through is not empty. A body that gives it another
  // value (`xs = []`) leaves nothing of that for what it names later.
  const counted = fieldPathsAsNames(count);
  if (
    counted.kind === "name" &&
    !assignedNames(body).has(counted.name.split(".")[0]!)
  ) {
    if (type?.kind === "primitive") relateBelow(child, name, counted.name);
    else if (type?.kind === "list") {
      const held = `${counted.name}.count`;
      const min = surelyRuns(rounds) ? rounds.min : 1n;
      child.set(held, { ...env.get(held), kind: "integer", min, max });
    }
  }
  return child;
}
/** A `parallel` block: each call and each branch begins with what is known
 * before it. No branch can give another value to a local from outside, nor
 * leave the flow (C015), so all of that holds after it as well. */
function atOnce(
  scope: ContractScope,
  s: Extract<Stmt, { kind: "parallel" }>,
  env: Facts,
  cancel: boolean,
): void {
  const before = new Map(env);
  if (s.each) {
    before.set(conditionalPath, unknown);
    const round = roundOf(scope.ir, before, s.each.name, s.each.count, s);
    const another = new Set([s.each.name]);
    if (round)
      guardedAt(scope, { isParallel: true, another }, () =>
        walk(scope, s.body, round, cancel),
      );
  }
  for (const b of s.body) {
    const after = s.each
      ? null
      : guardedAt(
          scope,
          b.kind === "branch"
            ? undefined
            : { isParallel: true, another: new Set() },
          () => walk(scope, b.kind === "branch" ? b.body : [b], before, cancel),
        );
    if (b.kind === "invoke" && b.binding)
      bindFact(env, b.binding, b.span, after?.get(b.binding));
    // Not all of them surely come to their end.
    if (!after || after.has(conditionalPath)) env.set(conditionalPath, unknown);
  }
}
/** Walk a statement list; returns the surviving facts, or null if no path continues. */
export function walk(
  scope: ContractScope,
  body: Stmt[],
  input: Facts,
  cancel = false,
): Facts | null {
  const { ir, owner, results } = scope;
  let env = new Map(input);
  if (!feasible(env)) return null;
  for (const s of body) {
    countStep(scope, env);
    const returned =
      s.kind === "invoke" ? checkCall(scope, s.span, s.args, env) : unknown;
    const earlier = results.length;
    for (const e of expressions(s))
      if (s.kind === "while" && e === s.test) inHead(scope, s, env);
      else checkExpression(scope, e, env);
    const head = s.kind === "while" ? results.splice(earlier) : [];
    // Abstract operations return under their explicitly retained assumptions.
    // A concrete source call may instead terminate before this continuation.
    if (
      (s.kind === "invoke" &&
        ir.symbols.get(ir.info.get(nodeKey(s.span))?.target ?? "")?.kind !==
          "op") ||
      expressions(s).some(hasCall)
    )
      env.set(conditionalPath, unknown);
    if (s.kind === "assert") {
      const fails = truth(ir, s.expr, env) === false;
      refineResolved(ir, env, s.expr, true);
      if (fails || !feasible(env)) {
        results.push(
          result(
            ir,
            owner.id + "/assert-feasibility/" + s.span.start,
            "feasibility",
            {
              outcome: "inconclusive",
              completion: "unsupported",
              assumptions: expressionAssumptions(s.expr, env),
              diagnostics: [
                finding(
                  "C008",
                  "Assertion has no feasible continuation under the inferred path conditions. Review this assertion and the preceding constraints.",
                  s.expr.span,
                  "warning",
                  [],
                  [owner.name],
                ),
              ],
              outstandingObligations: [
                "An assertion blocks every continuation in the supported path analysis; no executable counterexample is claimed.",
              ],
            },
          ),
        );
        return null;
      }
      env.set(conditionalPath, unknown);
    }
    if (s.kind === "try") {
      // The error leaves the flow here; the Ok payload is an unknown value.
      env.set(conditionalPath, unknown);
      if (!cancel) checkReturn(scope, env, s.expr);
      bindFact(env, s.name, s.span);
    }
    if (s.kind === "own" || s.kind === "recv") bindFact(env, s.name, s.span);
    // It may wait there for ever, for another branch.
    if (s.kind === "send" || s.kind === "recv")
      env.set(conditionalPath, unknown);
    if (s.kind === "parallel") atOnce(scope, s, env, cancel);
    // A typed let's conversion to a ranged type fits it; past here it does.
    const converted =
      s.kind === "let" && s.type ? narrowing(ir, s.expr, s.type.span) : null;
    if (converted) checkDefined(scope, converted, s.span, env);
    if (s.kind === "assign" || s.kind === "let") {
      const size = sizeFact(ir, s.expr, env);
      const value = rememberPredicate(fact(ir, s.expr, env), s.expr, env);
      bindFact(env, s.name, s.span, value);
      relateDefinition(env, s.name, s.expr);
      if (size) env.set(`${s.name}.${size.field}`, size.fact);
      if (s.kind === "let" && s.type)
        withinType(env, s.name, ir.types.get(nodeKey(s.type.span)));
    }
    if (s.kind === "invoke" && s.binding)
      bindFact(env, s.binding, s.span, returned);
    if (s.kind === "if") {
      const valid = truth(ir, s.test, env),
        yes = new Map(env),
        no = new Map(env);
      yes.set(conditionalPath, unknown);
      no.set(conditionalPath, unknown);
      const pathAssumptions = expressionAssumptions(s.test, env);
      if (pathAssumptions.length) {
        yes.set(pathFact, { ...unknown, assumptions: pathAssumptions });
        no.set(pathFact, { ...unknown, assumptions: pathAssumptions });
      }
      refineResolved(ir, yes, s.test, true);
      refineResolved(ir, no, s.test, false);
      const a = valid !== false ? walk(scope, s.yes, yes, cancel) : null,
        b = valid !== true ? walk(scope, s.no, no, cancel) : null;
      const surviving = [a, b].filter(
        (facts): facts is Facts => facts !== null,
      );
      if (!surviving.length) return null;
      env = joinFacts(surviving, s.span);
    } else if (s.kind === "match" || s.kind === "select") {
      env.set(conditionalPath, unknown);
      const arms =
        s.kind === "match"
          ? s.arms.map(({ binding, body, span }) => ({ binding, body, span }))
          : s.arms.map((a) => ({
              binding: a.op === "recv" ? a.name : null,
              body: a.body,
              span: a.span,
            }));
      const all = arms.map((a) => {
        const inner = new Map(env);
        if (a.binding) bindFact(inner, a.binding, a.span);
        return walk(scope, a.body, inner, cancel);
      });
      const surviving = all.filter((facts): facts is Facts => facts !== null);
      if (all.length && !surviving.length) return null;
      if (surviving.length) env = joinFacts(surviving, s.span);
    } else if (s.kind === "while") {
      // Any iteration sees unknown values for what the body assigns; the
      // loop continues only where its test is false.
      env.set(conditionalPath, unknown);
      forget(ir, env, s);
      const valid = truth(ir, s.test, env),
        body = new Map(env);
      refineResolved(ir, body, s.test, true);
      const after =
        valid !== false && feasible(body)
          ? walk(scope, s.body, body, cancel)
          : null;
      const inside = results.length;
      // The guard is asked again after each pass, with what the body leaves:
      // it began with no more than holds in every pass.
      if (after) {
        after.set(conditionalPath, unknown);
        inHead(scope, s, after);
      }
      results.push(...together([...head, ...results.splice(inside)]));
      if (valid === true) return null;
      refineResolved(ir, env, s.test, false);
      if (!feasible(env)) return null;
    } else if (s.kind === "for" || s.kind === "retry") {
      env.set(conditionalPath, unknown);
      // A local the body assigns may hold any value on any iteration.
      forget(ir, env, s);
      const child =
        s.kind === "for" ? roundOf(ir, env, s.name, s.count, s) : new Map(env);
      if (!child) continue;
      walk(scope, s.body, child, cancel);
    } else if (s.kind === "return" || s.kind === "propagate") {
      if (!cancel) checkReturn(scope, env, s.expr);
      return null;
    }
  }
  return env;
}

const returnKey = "\0return";
/** Substitute in the original scope so a return expression can still read an
 * input named result. Under a match, use the computed fact instead, since an
 * arm binding could capture a local used by the return expression. */
function replaceResult(expression: Expr, value: Expr | null): Expr {
  if (expression.kind === "name" && expression.name === "result")
    return value ?? { ...expression, name: returnKey };
  return mapFactChildren(expression, (child) =>
    replaceResult(child, expression.kind === "match" ? null : value),
  );
}
