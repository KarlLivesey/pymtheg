// SPDX-License-Identifier: MIT
/** What a call leaves open of the conditions of what it calls, in the words of
 * whoever calls: what would have to hold there, and whether a guard that says
 * just that would settle it. */
import {
  assignedNames,
  exprChildren,
  type Arg,
  type Callable,
  type Expr,
} from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import { lex } from "../language/lexer.js";
import { asWritten } from "../reporting/as-written.js";
import type { Span } from "../shared/identity.js";
import type { Open } from "../shared/open.js";
import {
  argumentFacts,
  fact,
  feasible,
  initialFacts,
  refineResolved,
  truth,
  type Facts,
} from "./facts.js";
import { mapFactChildren } from "./facts-core.js";

const comparing = new Set(["<", "<=", ">", ">=", "==", "!=", "&&", "||"]);
const rootOf = (name: string) => name.split(".")[0]!;

/** Where a guard for a call would have to stand, if that is not at the call. */
export interface GuardPlace {
  /** A `parallel` has room for calls and for branches alone: a guard stands
   * before it. */
  isParallel: boolean;
  /** What is another by the time that the call comes, each time again: no guard
   * before all of it can speak of these. */
  another: ReadonlySet<string>;
}
/** What is written there. */
const plainly = (ir: ProjectIR, span: Span) =>
  withoutBrackets(asWritten(ir, span));
/** An expression without brackets round all of it. */
function withoutBrackets(text: string): string {
  const tokens = lex("", text).tokens.filter(({ kind }) => kind !== "eof");
  let depth = 0;
  const end = tokens.findIndex(({ kind, text }) => {
    if (kind === "punct") depth += text === "(" ? 1 : text === ")" ? -1 : 0;
    return depth === 0;
  });
  return tokens[0]?.text === "(" && end === tokens.length - 1
    ? withoutBrackets(text.slice(1, -1).trim())
    : text;
}

/** `e` with what is given in the place of each input, as an expression and as
 * the design would write it; undefined where that cannot be put so, as for a
 * name that `e` gives to something itself. */
function given(
  ir: ProjectIR,
  e: Expr,
  inputs: ReadonlyMap<string, Expr>,
): { expr: Expr; text: string } | undefined {
  const places: { start: number; end: number; text: string }[] = [];
  let isWhole = true;
  /** `within`: the operator that it is given to. */
  const put = (at: number, root: string, within: string | undefined) => {
    const arg = inputs.get(root);
    if (!arg) return undefined;
    const text = plainly(ir, arg.span),
      isSimple =
        ["name", "literal", "field", "call", "index"].includes(arg.kind) ||
        (arg.kind === "unary" && within !== "!" && within !== "-") ||
        (isArithmetic(arg) && (within === undefined || comparing.has(within)));
    places.push({
      start: at,
      end: at + root.length,
      text: isSimple ? text : `(${text})`,
    });
    return arg;
  };
  const visit = (one: Expr, within?: string): Expr => {
    if (one.kind === "match" || one.kind === "quantifier") {
      isWhole = false;
      return one;
    }
    if (one.kind === "name") {
      const root = rootOf(one.name),
        rest = one.name.slice(root.length),
        // In brackets its place takes those in.
        { start } = one.nameSpan ?? one.span,
        arg = put(start, root, rest ? "." : within);
      if (!arg) return one;
      if (!rest) return arg;
      if (arg.kind !== "name") isWhole = false;
      else return { ...one, name: arg.name + rest };
    }
    // `s.contains(x)`, where s is an input.
    if (one.kind === "call" && !one.receiver && inputs.has(rootOf(one.name)))
      isWhole = false;
    const op =
      one.kind === "binary" || one.kind === "unary" ? one.op : undefined;
    return mapFactChildren(one, (child) => visit(child, op));
  };
  const expr = visit(e);
  if (!isWhole) return undefined;
  let text = "",
    from = e.span.start;
  for (const { start, end, text: put } of places.sort(
    (a, b) => a.start - b.start,
  )) {
    text += asWritten(ir, { ...e.span, start: from, end: start }) + put;
    from = end;
  }
  return {
    expr,
    text: withoutBrackets(text + asWritten(ir, { ...e.span, start: from })),
  };
}
const isArithmetic = (e: Expr) =>
  e.kind === "binary" && ["+", "-", "*", "/", "%"].includes(e.op);
function namesIn(e: Expr, found = new Set<string>()): Set<string> {
  if (e.kind === "name") found.add(rootOf(e.name));
  for (const child of exprChildren(e)) namesIn(child, found);
  return found;
}

/** A condition, as an expression and as the design would write it. */
export interface Asked {
  expr: Expr;
  text: string;
}
/** What would settle that it holds: a guard that says so, and where that would
 * stand, or the callers. Undefined where the check does not see it even with
 * the guard; null where it can never hold. */
function settledBy(
  ir: ProjectIR,
  owner: Callable,
  { expr, text }: Asked,
  env: Facts,
  place: GuardPlace | undefined,
  /** Whether what is asked holds by what is known then. */
  holds: (known: Facts) => boolean,
): Pick<Open, "kind" | "write"> | null | undefined {
  const guarded = (known: Facts): boolean | null => {
    if (truth(ir, expr, known) === false) return null;
    const after = new Map(known);
    refineResolved(ir, after, expr, true);
    return feasible(after) ? holds(after) : null;
  };
  const isSettled = guarded(env);
  if (!isSettled) return isSettled === null ? null : undefined;
  // Of inputs alone, that keep their value, it can be asked of the callers, if
  // it says enough from the start: of `a || b` a guard further in can know more.
  const own = new Set(owner.params.map(({ name }) => name)),
    changed = new Set(
      [owner.body ?? [], owner.cancel ?? []].flatMap((body) => [
        ...assignedNames(body),
      ]),
    ),
    names = [...namesIn(expr)],
    isAsked =
      names.every((name) => own.has(name) && !changed.has(name)) &&
      guarded(initialFacts(owner, ir)) === true;
  return {
    kind: names.some((name) => place?.another.has(name))
      ? "condition-each-time"
      : place?.isParallel
        ? "condition-of-parallel"
        : "condition",
    ...(isAsked && { write: `requires ${text}` }),
  };
}

/** What one condition of `callee` leaves open at a call with these. */
export function openCondition(
  ir: ProjectIR,
  owner: Callable,
  callee: Callable,
  pre: Expr,
  args: readonly Arg[],
  env: Facts,
  span: Span,
  /** That it is known not to hold, if it ever comes there. */
  isBroken: boolean,
  place: GuardPlace | undefined,
): Open {
  const inputs = new Map(
      callee.params.flatMap((p, i) =>
        args[i] ? [[p.name, args[i].expr] as const] : [],
      ),
    ),
    here = given(ir, pre, inputs),
    asked = plainly(ir, pre.span),
    at = { of: callee.id, span, what: here?.text ?? asked };
  const settled =
    !isBroken &&
    here &&
    settledBy(ir, owner, here, env, place, (known) => {
      const values = argumentFacts(
        callee.params,
        args.map((a) => a.expr),
        known,
        (arg) => fact(ir, arg, known),
      );
      return truth(ir, pre, values) === true;
    });
  if (isBroken || settled === null) return { kind: "broken-if-reached", ...at };
  return settled
    ? { ...at, ...settled }
    : { kind: "not-followed", ...at, what: asked };
}

/** What an operation leaves open that is defined only for some operands. */
export function openOperands(
  ir: ProjectIR,
  owner: Callable,
  /** What they have to fulfil; `text` names them as the design does. */
  condition: Expr,
  text: string,
  guard: Expr | undefined,
  env: Facts,
  span: Span,
  isBroken: boolean,
  place: GuardPlace | undefined,
): Open {
  const at = { span, what: text };
  const settled =
    !isBroken &&
    guard &&
    settledBy(
      ir,
      owner,
      { expr: guard, text },
      env,
      place,
      (known) => truth(ir, condition, known) === true,
    );
  if (isBroken || settled === null) return { kind: "broken-if-reached", ...at };
  return settled ? { ...at, ...settled } : { kind: "not-followed", ...at };
}
/** An operand as it is written, in brackets where `within` binds tighter. */
export const operand = (ir: ProjectIR, e: Expr, isWithinAnother = false) => {
  const text = plainly(ir, e.span);
  return ["name", "literal", "field", "call", "index"].includes(e.kind) ||
    (!isWithinAnother && (isArithmetic(e) || e.kind === "unary"))
    ? text
    : `(${text})`;
};
/** Whether it has a value wherever it stands, so that a guard can name it. */
export const isPlain = (e: Expr): boolean =>
  ["name", "literal", "field", "unary", "binary"].includes(e.kind) &&
  !(e.kind === "binary" && !["+", "-", "*"].includes(e.op)) &&
  exprChildren(e).every(isPlain);
