// SPDX-License-Identifier: MIT
// What a machine must satisfy before the engines check it: composed parts
// share one clock step, composition and time lowering succeed, and the
// checked machine uses only the scalar language the engines evaluate
// exactly. Lowering refuses a machine for any of these; `check` reports the
// same refusals as located findings.
import type { Expr, Machine } from "../language/ast.js";
import { exprChildren, nodeKey } from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import type { Span } from "../shared/identity.js";
import { isScalarCall } from "../shared/scalar-expression.js";
import { scalarBinaryOperators } from "../shared/operators.js";
import { clockStepRefusal } from "./machine-compose.js";
import { checkedMachine } from "./machine-data.js";
import { ExpansionError } from "./machine-expand.js";

export interface MachineRefusal {
  /** The refusal without its source offset, for a located finding. */
  reason: string;
  span: Span;
  ruleSpan?: Span;
  /** The refusal as lowering states it. */
  message: string;
}
export type MachinePreflight =
  | { kind: "checked"; machine: Machine }
  | { kind: "refused"; refusals: MachineRefusal[] };

const exact = 9007199254740991n;

/** The checked machine for `source`, or every reason it is refused. An
 * error other than a refusal (an internal fault) is thrown. */
export function machinePreflight(
  ir: ProjectIR,
  source: Machine,
): MachinePreflight {
  const clockSteps = clockStepRefusal(ir, source);
  if (clockSteps)
    return {
      kind: "refused",
      refusals: [
        { reason: clockSteps, span: source.span, message: clockSteps },
      ],
    };
  let d: Machine;
  try {
    d = checkedMachine(ir, source);
  } catch (error) {
    if (!(error instanceof ExpansionError)) throw error;
    return {
      kind: "refused",
      refusals: [
        { reason: error.reason, span: error.span, message: error.message },
      ],
    };
  }
  const refusals: MachineRefusal[] = [];
  const located = (reason: string, span: Span) =>
    refusals.push({ reason, span, message: `${reason} at ${span.start}` });
  const unlocated = (reason: string, span: Span) =>
    refusals.push({ reason, span, message: reason });
  // Every event of the composed model has its own name: a repeated name
  // would merge two events in checking and replay.
  const eventNames = new Set<string>();
  for (const e of d.events) {
    if (eventNames.has(e.name))
      located(
        `Event ${e.name} is declared twice in the composed model`,
        e.span,
      );
    eventNames.add(e.name);
  }
  // Likewise a repeated state name would merge two states into one.
  const stateNames = new Set<string>();
  for (const s of d.states) {
    if (stateNames.has(s.name))
      located(
        `State ${s.name} is declared twice in the composed model`,
        s.span,
      );
    stateNames.add(s.name);
  }
  const enumValues = new Set(d.states.flatMap((s) => s.values ?? []));
  function supported(e: Expr): void {
    if (e.kind === "name" && !stateNames.has(e.name))
      located(`Unknown state ${e.name}`, e.span);
    if (e.kind === "unary" && e.op !== "!" && e.op !== "-")
      located(`Unsupported operator ${e.op}`, e.span);
    if (e.kind === "binary" && !scalarBinaryOperators.has(e.op))
      located(`Unsupported operator ${e.op}`, e.span);
    if (
      e.kind === "literal" &&
      typeof e.value !== "bigint" &&
      typeof e.value !== "boolean" &&
      !(typeof e.value === "string" && enumValues.has(e.value))
    )
      unlocated(
        "Behavioural literals support Bool, Int/Nat and enum variants only",
        e.span,
      );
    if (e.kind === "call" && !isScalarCall(e)) {
      const target = ir.info.get(nodeKey(e.span))?.target;
      const rule = target && ir.symbols.get(target);
      if (rule && rule.kind === "rule") {
        const problem = `Machine expressions cannot call rule ${rule.name}`;
        const hint =
          "Write the expression directly using machine state and operators.";
        refusals.push({
          reason: `${problem}. ${hint}`,
          message: `${problem} at ${e.span.start}. ${hint}`,
          span: e.span,
          ruleSpan: rule.span,
        });
        // Rule arguments still use source names and binders. Checking them
        // against expanded state names would report valid names as unknown.
        return;
      }
      located(`Unsupported call ${e.name}`, e.span);
    }
    if (!["literal", "name", "unary", "binary", "call"].includes(e.kind))
      located(`Unsupported expression ${e.kind}`, e.span);
    if (
      e.kind === "literal" &&
      typeof e.value === "bigint" &&
      (e.value > exact || e.value < -exact)
    )
      unlocated(
        "Behavioural integer literal exceeds the supported exact range",
        e.span,
      );
    for (const c of exprChildren(e)) supported(c);
  }
  for (const s of d.states) {
    supported(s.init);
    if (s.min !== null && (s.min < -exact || s.max! > exact))
      unlocated(
        `Behavioural domain ${s.name} exceeds the supported exact range`,
        s.span,
      );
  }
  for (const e of d.events) {
    supported(e.guard);
    for (const u of e.updates) supported(u.expr);
  }
  for (const p of d.invariants) supported(p.expr);
  for (const l of d.liveness ?? []) {
    if (l.after) supported(l.after);
    supported(l.expr);
  }
  return refusals.length
    ? { kind: "refused", refusals }
    : { kind: "checked", machine: d };
}
