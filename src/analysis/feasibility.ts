// SPDX-License-Identifier: MIT
import type {
  Callable,
  Expr,
  ExprArm,
  Param,
  TypeRef,
} from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { ProjectIR, Type } from "../semantic/core.js";
import { variants } from "../semantic/core-types.js";
import { fieldPathsAsNames, pathKey } from "./facts-core.js";
import { affine } from "./facts-affine.js";
import { unitDifference } from "./facts-relations.js";
import { scalarFields, type ScalarField } from "./facts.js";
import { result, type AnalysisResult } from "../reporting/report.js";
import { finding } from "../shared/identity.js";
interface Interval {
  lo: bigint | null;
  hi: bigint | null;
}
/** Exact only for conjunctive scalar constraints; unsupported expressions never prove feasibility. */
export function scalarFeasibility(
  variables: ScalarField[],
  bounds: Record<string, bigint>,
  constraints: Expr[],
): {
  supported: boolean;
  impossible: boolean;
  witness: Record<string, bigint | boolean>;
} {
  const ranges = new Map<string, Interval>(),
    sizes = new Map<string, Interval>(),
    booleans = new Map<string, boolean>();
  let supported = true,
    impossible = false;
  for (const v of variables) {
    // A Duration is a signed whole number of milliseconds.
    if (v.collection?.distinct)
      sizes.set(v.path, { lo: 0n, hi: bounds[v.collection.path] ?? null });
    else if (["Int", "Nat", "Duration"].includes(v.type.name))
      ranges.set(v.path, {
        lo: v.type.name === "Nat" ? 0n : null,
        hi: bounds[v.collection?.path ?? v.path] ?? null,
      });
  }
  // A size contradiction is decisive. A numeric solution cannot witness
  // that enough distinct values exist. Only include sizes actually used.
  function range(path: string): Interval | undefined {
    const size = sizes.get(path);
    if (size) {
      supported = false;
      ranges.set(path, size);
    }
    return ranges.get(path);
  }
  const setBool = (name: string, value: boolean): void => {
    const old = booleans.get(name);
    if (old !== undefined && old !== value) impossible = true;
    booleans.set(name, value);
  };
  const int = (e: Expr): bigint | null =>
    e.kind === "literal" && typeof e.value === "bigint"
      ? e.value
      : e.kind === "unary" &&
          e.op === "-" &&
          e.expr.kind === "literal" &&
          typeof e.expr.value === "bigint"
        ? -e.expr.value
        : null;
  const boolParams = new Set(
    variables.filter((v) => v.type.name === "Bool").map((v) => v.path),
  );
  // A name or field path the constraints may bound.
  const path = (e: Expr): string | null => pathKey(e) ?? null;
  // `x - y <= w` for each comparison of two values (`n <= c.max`).
  const differences: { x: string; y: string; w: bigint }[] = [];
  /** `left op right` read as `x - y op k`; false when it is not that form. */
  function relate(left: Expr, op: string, right: Expr): boolean {
    const a = affine(fieldPathsAsNames(left)),
      b = affine(fieldPathsAsNames(right));
    if (!a || !b) return false;
    const terms = new Map(a.terms);
    for (const [k, v] of b.terms) terms.set(k, (terms.get(k) ?? 0n) - v);
    const pair = unitDifference(terms);
    if (!pair || !range(pair[0]) || !range(pair[1])) return false;
    const [x, y] = pair,
      k = b.constant - a.constant;
    if (op === "<=" || op === "==") differences.push({ x, y, w: k });
    if (op === "<") differences.push({ x, y, w: k - 1n });
    if (op === ">=" || op === "==") differences.push({ x: y, y: x, w: -k });
    if (op === ">") differences.push({ x: y, y: x, w: -k - 1n });
    return ["<", "<=", ">", ">=", "=="].includes(op);
  }
  function constrain(e: Expr): void {
    if (e.kind === "literal" && typeof e.value === "boolean") {
      if (!e.value) impossible = true;
      return;
    }
    if (e.kind === "binary" && e.op === "&&") {
      constrain(e.left);
      constrain(e.right);
      return;
    }
    const flag = path(e);
    if (flag !== null && boolParams.has(flag)) {
      setBool(flag, true);
      return;
    }
    const negated = e.kind === "unary" && e.op === "!" ? path(e.expr) : null;
    if (negated !== null && boolParams.has(negated)) {
      setBool(negated, false);
      return;
    }
    if (e.kind === "binary") {
      if (e.op === "==" || e.op === "!=") {
        const name = path(e.left) ?? path(e.right);
        const literal =
          e.left.kind === "literal"
            ? e.left
            : e.right.kind === "literal"
              ? e.right
              : null;
        if (
          name !== null &&
          literal &&
          boolParams.has(name) &&
          typeof literal.value === "boolean"
        ) {
          setBool(name, e.op === "==" ? literal.value : !literal.value);
          return;
        }
      }
      if (relate(e.left, e.op, e.right)) return;
      let name: string | null = null,
        n: bigint | null = null,
        op = e.op;
      if (path(e.left) !== null) {
        name = path(e.left);
        n = int(e.right);
      } else if (path(e.right) !== null) {
        name = path(e.right);
        n = int(e.left);
        op =
          (
            { "<": ">", ">": "<", "<=": ">=", ">=": "<=" } as Record<
              string,
              string
            >
          )[op] ?? op;
      }
      const r = name && range(name);
      if (r && n !== null && ["<", "<=", ">", ">=", "=="].includes(op)) {
        const low = op === ">" ? n + 1n : op === ">=" || op === "==" ? n : null,
          high = op === "<" ? n - 1n : op === "<=" || op === "==" ? n : null;
        if (low !== null && (r.lo === null || low > r.lo)) r.lo = low;
        if (high !== null && (r.hi === null || high < r.hi)) r.hi = high;
        if (r.lo !== null && r.hi !== null && r.lo > r.hi) impossible = true;
        return;
      }
    }
    supported = false;
  }
  for (const e of constraints) constrain(e);
  if (differences.length && !impossible) {
    const solved = solveDifferences(ranges, differences);
    if (!solved) impossible = true;
    else {
      Object.assign(solved, Object.fromEntries(booleans));
      return { supported, impossible, witness: solved };
    }
  }
  const witness = Object.fromEntries(
    [...ranges].map(([name, r]) => [
      name,
      r.lo ?? (r.hi !== null && r.hi < 0n ? r.hi : 0n),
    ]),
  );
  Object.assign(witness, Object.fromEntries(booleans));
  return { supported, impossible, witness };
}

/**
 * Values within `ranges` satisfying every `x - y <= w`, or null when there
 * are none: the difference constraints and the ranges (as constraints
 * against a zero) are feasible exactly when their graph has no negative
 * cycle (Bellman–Ford); the shortest distances, taken from the zero's, are
 * a solution.
 */
function solveDifferences(
  ranges: ReadonlyMap<string, Interval>,
  differences: readonly { x: string; y: string; w: bigint }[],
): Record<string, bigint> | null {
  const zero = "\0zero";
  // An edge y → x of weight w for each x - y <= w.
  const edges = [...differences];
  for (const [name, r] of ranges) {
    if (r.lo !== null) edges.push({ x: zero, y: name, w: -r.lo });
    if (r.hi !== null) edges.push({ x: name, y: zero, w: r.hi });
  }
  const distance = new Map<string, bigint>([[zero, 0n]]);
  for (const name of ranges.keys()) distance.set(name, 0n);
  for (let round = 0; round <= distance.size; round++) {
    let changed = false;
    for (const { x, y, w } of edges) {
      const through = distance.get(y)! + w;
      if (through < distance.get(x)!) {
        distance.set(x, through);
        changed = true;
      }
    }
    if (!changed)
      return Object.fromEntries(
        [...ranges.keys()].map((name) => [
          name,
          distance.get(name)! - distance.get(zero)!,
        ]),
      );
  }
  return null;
}
const scalars = (params: Param[]): ScalarField[] =>
  params.map((p) => ({ path: p.name, type: p.type }));
/** The scalars a value of type `t` named `path` offers to a constraint:
 * itself when scalar, a collection's count or size, or a record's scalar fields. */
function valueVariables(
  ir: ProjectIR,
  path: string,
  t: Type | undefined,
  ref: TypeRef,
): ScalarField[] {
  if (t?.kind === "primitive")
    return [{ path, type: { ...ref, name: t.name } }];
  return scalarFields(ir, path, t, ref);
}
/** Scalar parameters and the result, with the scalar fields of record ones. */
function contractVariables(
  ir: ProjectIR,
  d: Callable,
  returnName: string,
): ScalarField[] {
  const values = [
    ...d.params,
    { name: returnName, type: d.result, span: d.span, mode: "value" as const },
  ];
  return [
    ...scalars(values),
    ...values.flatMap((p) => {
      const t = ir.types.get(nodeKey(p.type.span));
      return t?.kind === "primitive"
        ? []
        : valueVariables(ir, p.name, t, p.type);
    }),
  ];
}
/** An ensures of the form `match result { Tag(x) => ..., _ => ... }`. */
const resultMatch = (e: Expr): e is Extract<Expr, { kind: "match" }> =>
  e.kind === "match" && e.expr.kind === "name" && e.expr.name === "result";
/** In ensures, the return value shadows any parameter named result.
 * Keep the parameter's bounds and requires under its original name. */
function contractFeasibility(ir: ProjectIR, d: Callable, arm?: ExprArm) {
  const shadows = d.params.some((p) => p.name === "result");
  const returnName = shadows ? "\0return" : "result";
  const variables = contractVariables(ir, d, returnName);
  const guarantees: Expr[] = d.meta.ensures.filter((e) => !resultMatch(e));
  if (arm) {
    guarantees.push(arm.value);
    const resultType = ir.types.get(nodeKey(d.result.span));
    if (arm.binding && resultType) {
      const payload = variants(ir, resultType).get(arm.tag);
      if (payload)
        variables.push(...valueVariables(ir, arm.binding, payload, d.result));
    }
  }
  const resolve = (path: string) =>
    path === "result" || path.startsWith("result.")
      ? returnName + path.slice("result".length)
      : path;
  return scalarFeasibility(variables, d.meta.bounds, [
    ...d.meta.requires,
    ...(shadows
      ? guarantees.map((e) => fieldPathsAsNames(e, resolve))
      : guarantees),
  ]);
}
/** Whether one arm of a `match result` postcondition can hold, together with
 * the operation's other contract conditions. The arm's binding offers its
 * payload's scalars (a list payload its count). */
export function armFeasibility(ir: ProjectIR, d: Callable, arm: ExprArm) {
  return contractFeasibility(ir, d, arm);
}
export function guaranteeFeasibility(ir: ProjectIR, d: Callable) {
  const plain = contractFeasibility(ir, d);
  if (plain.impossible) return plain;
  // Each `match result` postcondition holds when one of its arms can: the
  // contract is impossible when every arm of one of them is.
  let supported = plain.supported;
  for (const m of d.meta.ensures.filter(resultMatch)) {
    const arms = m.arms.map((arm) => armFeasibility(ir, d, arm));
    if (arms.every((a) => a.impossible))
      return { supported: true, impossible: true, witness: {} };
    if (!arms.some((a) => a.supported && !a.impossible)) supported = false;
  }
  return { ...plain, supported };
}
/** One analysis pass over this IR. Only the declaration is shared:
 * substituting a call's actual arguments can still reveal a contradiction. */
export function guaranteeCheck(ir: ProjectIR) {
  const possible = new Map<Callable, boolean>();
  return (callee: Callable): boolean => {
    const known = possible.get(callee);
    if (known !== undefined) return known;
    const allowed = !guaranteeFeasibility(ir, callee).impossible;
    possible.set(callee, allowed);
    return allowed;
  };
}
export function feasibility(
  ir: ProjectIR,
  d: Callable,
  blocked: boolean,
): AnalysisResult[] {
  const results: AnalysisResult[] = [];
  if (d.meta.requires.length) {
    // Record parameters contribute their scalar fields (`cfg.headerLen`),
    // collections their count or size, and String parameters and fields
    // their length.
    const length = (path: string, type: TypeRef) => ({
      path: `${path}.length`,
      type: { ...type, name: "Nat", args: [] },
    });
    const variables = [
      ...scalars(d.params),
      ...d.params.flatMap((p) => {
        const t = ir.types.get(nodeKey(p.type.span));
        if (t?.kind === "primitive")
          return t.name === "String" ? [length(p.name, p.type)] : [];
        return valueVariables(ir, p.name, t, p.type).flatMap((f) =>
          f.type.name === "String" ? [f, length(f.path, f.type)] : [f],
        );
      }),
    ];
    const { supported, impossible, witness } = scalarFeasibility(
      variables,
      d.meta.bounds,
      d.meta.requires,
    );
    results.push(
      result(ir, d.id + "/feasibility", "feasibility", {
        outcome: impossible
          ? "counterexample"
          : blocked || !supported
            ? "inconclusive"
            : "established",
        completion: blocked
          ? "incomplete"
          : supported || impossible
            ? "complete"
            : "unsupported",
        outstandingObligations: blocked
          ? ["Entry has semantic holes/errors"]
          : supported || impossible
            ? []
            : ["Unsupported entry satisfiability reasoning"],
        diagnostics: impossible
          ? [
              finding(
                "V001",
                "Contradictory entry conditions: vacuous model",
                d.span,
              ),
            ]
          : [],
        witnessOrDerivation: impossible
          ? { contradiction: true }
          : supported
            ? {
                entryWitness: witness,
                scope:
                  "literal/conjunctive integer intervals and Bool parameters or record fields only",
              }
            : null,
      }),
    );
  }
  if (d.meta.ensures.length && d.kind === "op") {
    const guarantees = guaranteeFeasibility(ir, d);
    results.push(
      result(ir, d.id + "/postconditions", "contracts", {
        outcome: guarantees.impossible ? "counterexample" : "not_run",
        completion: blocked ? "incomplete" : "complete",
        assumptions: [`Trusted abstract postconditions of ${d.id}`],
        diagnostics: guarantees.impossible
          ? [
              finding(
                "V002",
                "Contradictory operation guarantees: no result can satisfy this contract",
                d.meta.ensures[0]!.span,
                "error",
                d.meta.ensures.slice(1).map((e) => e.span),
              ),
            ]
          : [],
        outstandingObligations: [],
      }),
    );
  }
  return results;
}
