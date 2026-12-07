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
import { pathKey } from "./facts-core.js";
import { scalarFields } from "./facts.js";
import { result, type AnalysisResult } from "../reporting/report.js";
import { finding } from "../shared/identity.js";
interface Interval {
  lo: bigint | null;
  hi: bigint | null;
}
/** A scalar value a constraint can name: a parameter or a field path on one. */
interface Variable {
  path: string;
  type: TypeRef;
}
/** Exact only for conjunctive scalar constraints; unsupported expressions never prove feasibility. */
export function scalarFeasibility(
  variables: Variable[],
  bounds: Record<string, bigint>,
  constraints: Expr[],
): {
  supported: boolean;
  impossible: boolean;
  witness: Record<string, bigint | boolean>;
} {
  const ranges = new Map<string, Interval>(),
    booleans = new Map<string, boolean>();
  let supported = true,
    impossible = false;
  for (const v of variables) {
    // A Duration is a signed whole number of milliseconds.
    if (["Int", "Nat", "Duration"].includes(v.type.name))
      ranges.set(v.path, {
        lo: v.type.name === "Nat" ? 0n : null,
        hi: bounds[v.path] ?? null,
      });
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
      if (
        name &&
        n !== null &&
        ranges.has(name) &&
        ["<", "<=", ">", ">=", "=="].includes(op)
      ) {
        const r = ranges.get(name)!;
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
  const witness = Object.fromEntries(
    [...ranges].map(([name, r]) => [
      name,
      r.lo ?? (r.hi !== null && r.hi < 0n ? r.hi : 0n),
    ]),
  );
  Object.assign(witness, Object.fromEntries(booleans));
  return { supported, impossible, witness };
}

const scalars = (params: Param[]): Variable[] =>
  params.map((p) => ({ path: p.name, type: p.type }));
/** The scalars a value of type `t` named `path` offers to a constraint:
 * itself when scalar, a list's `count` (never negative), and the scalar
 * fields of a record. */
function valueVariables(
  ir: ProjectIR,
  path: string,
  t: Type | undefined,
  ref: TypeRef,
): Variable[] {
  if (t?.kind === "primitive")
    return [{ path, type: { ...ref, name: t.name } }];
  if (t?.kind === "list")
    return [{ path: path + ".count", type: { ...ref, name: "Nat", args: [] } }];
  return scalarFields(ir, path, t);
}
/** Scalar parameters and the result, with the scalar fields of record ones. */
function contractVariables(ir: ProjectIR, d: Callable): Variable[] {
  const values = [
    ...d.params,
    { name: "result", type: d.result, span: d.span, mode: "value" as const },
  ];
  return [
    ...scalars(values),
    ...values.flatMap((p) => {
      const t = ir.types.get(nodeKey(p.type.span));
      return t?.kind === "list"
        ? valueVariables(ir, p.name, t, p.type)
        : scalarFields(ir, p.name, t);
    }),
  ];
}
/** An ensures of the form `match result { Tag(x) => ..., _ => ... }`. */
const resultMatch = (e: Expr): e is Extract<Expr, { kind: "match" }> =>
  e.kind === "match" && e.expr.kind === "name" && e.expr.name === "result";
/** Whether one arm of a `match result` postcondition can hold, together with
 * the operation's other contract conditions. The arm's binding offers its
 * payload's scalars (a list payload its count). */
export function armFeasibility(ir: ProjectIR, d: Callable, arm: ExprArm) {
  const resultType = ir.types.get(nodeKey(d.result.span));
  const payload =
    arm.binding && resultType
      ? (variants(ir, resultType).get(arm.tag) ?? undefined)
      : undefined;
  return scalarFeasibility(
    [
      ...contractVariables(ir, d),
      ...(arm.binding && payload
        ? valueVariables(ir, arm.binding, payload, d.result)
        : []),
    ],
    d.meta.bounds,
    [
      ...d.meta.requires,
      ...d.meta.ensures.filter((e) => !resultMatch(e)),
      arm.value,
    ],
  );
}
export function guaranteeFeasibility(ir: ProjectIR, d: Callable) {
  const plain = scalarFeasibility(contractVariables(ir, d), d.meta.bounds, [
    ...d.meta.requires,
    ...d.meta.ensures.filter((e) => !resultMatch(e)),
  ]);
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
export function feasibility(
  ir: ProjectIR,
  d: Callable,
  blocked: boolean,
): AnalysisResult[] {
  const results: AnalysisResult[] = [];
  if (d.meta.requires.length) {
    // Record parameters contribute their scalar fields (`cfg.headerLen`),
    // list ones their count (`xs.count`).
    const variables = [
      ...scalars(d.params),
      ...d.params.flatMap((p) => {
        const t = ir.types.get(nodeKey(p.type.span));
        return t?.kind === "list"
          ? valueVariables(ir, p.name, t, p.type)
          : scalarFields(ir, p.name, t);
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
