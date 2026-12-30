// SPDX-License-Identifier: MIT
// Enum and record machine state, lowered to the scalar machine the engines
// check: an enum state holds its variant name (a string, with `values` as
// its domain); a record state becomes one scalar per field, `r.a`. Runs after
// composition and index expansion, so names are already resolved.
import { mapScalarCall } from "../shared/scalar-expression.js";
import type { Expr, Machine } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import {
  machineValue,
  stateEnds,
  type MachineValue,
  type ProjectIR,
} from "../semantic/core-types.js";
import { ExpansionError, expandMachine } from "./machine-expand.js";
import { composeMachine } from "./machine-compose.js";
import { timeMachine } from "./machine-time.js";
import { listMachine } from "./machine-lists.js";
type State = Machine["states"][number];
/** The scalar machine the engines check for a source machine: composed
 * with the machines it reaches, lists lowered to slots, indices expanded,
 * data lowered, then time counted in clock steps. */
export function checkedMachine(ir: ProjectIR, source: Machine): Machine {
  return timeMachine(
    lowerMachineData(
      ir,
      expandMachine(listMachine(ir, composeMachine(ir, source))),
    ),
  );
}
export function lowerMachineData(ir: ProjectIR, m: Machine): Machine {
  const shapes = new Map<string, MachineValue>();
  for (const s of m.states) {
    const t = ir.types.get(nodeKey(s.type.span));
    const shape = t ? machineValue(ir, t) : null;
    if (shape) shapes.set(s.name, shape);
  }
  const plain = [...shapes.values()].every(
    (v) => v.kind === "bool" || v.kind === "number",
  );
  if (plain) return m;
  const records = new Map(
    [...shapes].filter(
      (e): e is [string, Extract<MachineValue, { kind: "record" }>] =>
        e[1].kind === "record",
    ),
  );
  const stateNames = new Set(m.states.map((s) => s.name));
  const scalarOf = (
    s: State,
    value: Exclude<MachineValue, { kind: "record" }>,
  ): State => (value.kind === "enum" ? { ...s, values: value.values } : s);
  const states: State[] = [];
  for (const s of m.states) {
    const shape = shapes.get(s.name);
    if (shape?.kind !== "record") {
      states.push(
        shape?.kind === "enum"
          ? scalarOf({ ...s, init: expr(s.init) }, shape)
          : s,
      );
      continue;
    }
    const init = fieldValues(s.init, s.name);
    for (const f of shape.fields)
      states.push(
        scalarOf(
          {
            ...s,
            name: `${s.name}.${f.name}`,
            type: {
              name: f.type.kind === "primitive" ? f.type.name : "Enum",
              args: [],
              span: s.type.span,
            },
            ...(f.value.kind === "number"
              ? stateEnds(f.type, { min: s.min, max: s.max })
              : { min: null, max: null }),
            init: expr(init.get(f.name)!),
          },
          f.value,
        ),
      );
  }
  function fieldValues(e: Expr, name: string): Map<string, Expr> {
    if (e.kind !== "record")
      throw new ExpansionError(
        `Record state ${name} is assigned a whole record value only as a literal, for example R { a: 0 }`,
        e.span,
      );
    return new Map(e.fields.map((f) => [f.name, f.value]));
  }
  function expr(e: Expr): Expr {
    switch (e.kind) {
      case "name": {
        // A name that is no state is an enum variant (checking resolved it).
        const info = ir.info.get(nodeKey(e.span));
        return !stateNames.has(e.name) &&
          info?.local === null &&
          info.type.kind === "nominal"
          ? { kind: "literal", value: e.name, span: e.span }
          : e;
      }
      case "field":
        if (e.base.kind === "name" && records.has(e.base.name))
          return {
            kind: "name",
            name: `${e.base.name}.${e.name}`,
            span: e.span,
          };
        throw new ExpansionError(
          "Only a field of record state is read in a machine",
          e.span,
        );
      case "call":
        return mapScalarCall(e, expr);
      case "unary":
        return { ...e, expr: expr(e.expr) };
      case "binary":
        if (
          (e.left.kind === "name" && records.has(e.left.name)) ||
          (e.right.kind === "name" && records.has(e.right.name))
        )
          throw new ExpansionError(
            "Compare record state field by field",
            e.span,
          );
        return { ...e, left: expr(e.left), right: expr(e.right) };
      default:
        return e;
    }
  }
  const events = m.events.map((ev) => ({
    ...ev,
    guard: expr(ev.guard),
    updates: ev.updates.flatMap((u) => {
      const record = records.get(u.name);
      if (!record) return [{ ...u, expr: expr(u.expr) }];
      const values = fieldValues(u.expr, u.name);
      return record.fields.map((f) => ({
        ...u,
        name: `${u.name}.${f.name}`,
        expr: expr(values.get(f.name)!),
      }));
    }),
  }));
  // Before index expansion (scaffolds) an update keeps its index, so the
  // element is part of the identity: `s[0].a` and `s[1].a` are different
  // targets. The same index written twice is still a duplicate.
  const target = (u: Machine["events"][number]["updates"][number]) =>
    u.index
      ? `${u.name}[${JSON.stringify(u.index, (key, value: unknown) =>
          key === "span"
            ? undefined
            : typeof value === "bigint"
              ? String(value)
              : value,
        )}]`
      : u.name;
  for (const ev of events) {
    const seen = new Set<string>();
    for (const u of ev.updates) {
      if (seen.has(target(u)))
        throw new ExpansionError(
          `Event ${ev.name} assigns ${u.name} twice`,
          u.span,
        );
      seen.add(target(u));
    }
  }
  return {
    ...m,
    states,
    events,
    invariants: m.invariants.map((i) => ({ ...i, expr: expr(i.expr) })),
    ...(m.clock?.guard
      ? { clock: { ...m.clock, guard: expr(m.clock.guard) } }
      : {}),
    ...(m.liveness
      ? {
          liveness: m.liveness.map((l) => ({
            ...l,
            ...(l.after ? { after: expr(l.after) } : {}),
            expr: expr(l.expr),
          })),
        }
      : {}),
  };
}
