// SPDX-License-Identifier: MIT
// Composition of machines: a machine that reads or assigns `M.s` is checked
// together with M (and everything M reaches). The parts are merged into one
// machine whose events interleave; another machine's members are renamed
// `M.s`, `M.e`, `M.rule`. Expansion (machine-expand.ts) then runs once.
import { mapScalarCall } from "../shared/scalar-expression.js";
import {
  nodeKey,
  type Expr,
  type Machine,
  type MachineIndex,
} from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import { stateEnds } from "../semantic/core-types.js";
import { formatDuration } from "../language/lexer.js";
/** The machines `entry` composes with, entry first, in reach order. */
export function composedParts(ir: ProjectIR, entry: Machine): Machine[] {
  const parts: Machine[] = [entry];
  for (let i = 0; i < parts.length; i++)
    for (const e of ir.edges) {
      if (e.from !== parts[i]!.id || e.kind !== "assumption") continue;
      const d = ir.symbols.get(e.to);
      if (d?.kind === "machine" && !parts.includes(d)) parts.push(d);
    }
  return parts;
}
/** Each part's prefix, keyed by declaration: `M.` for a part named M, and
 * `M#1.`, `M#2.` (in reach order) when distinct parts share the name M. */
function partPrefixes(entry: Machine, parts: Machine[]): Map<string, string> {
  const named = new Map<string, Machine[]>();
  for (const m of parts)
    if (m !== entry) named.set(m.name, [...(named.get(m.name) ?? []), m]);
  const prefixes = new Map([[entry.id, ""]]);
  for (const [name, same] of named)
    same.forEach((m, i) =>
      prefixes.set(m.id, same.length > 1 ? `${name}#${i + 1}.` : `${name}.`),
    );
  return prefixes;
}
/** Names before expansion, qualified exactly as in the composed machine. */
export function declaredEvents(ir: ProjectIR, entry: Machine) {
  const parts = composedParts(ir, entry);
  const prefixes = partPrefixes(entry, parts);
  return parts.flatMap((part) =>
    part.events.map(({ name, span }) => ({
      name: prefixes.get(part.id)! + name,
      span,
    })),
  );
}
/** The prefixes `m` sees: each machine it names, by the declaration that
 * name resolves to in `m`'s own scope. */
function visiblePrefixes(
  ir: ProjectIR,
  m: Machine,
  prefixes: Map<string, string>,
): Map<string, string> {
  const visible = new Map<string, string>();
  for (const e of ir.edges) {
    if (e.from !== m.id || e.kind !== "assumption") continue;
    const d = ir.symbols.get(e.to),
      prefix = prefixes.get(e.to);
    if (d?.kind === "machine" && prefix !== undefined)
      visible.set(d.name, prefix);
  }
  return visible;
}
export function composeMachine(ir: ProjectIR, entry: Machine): Machine {
  const parts = composedParts(ir, entry);
  const prefixes = partPrefixes(entry, parts);
  const renamed = parts.map((m) =>
    rename(m, prefixes.get(m.id)!, visiblePrefixes(ir, m, prefixes)),
  );
  return {
    ...entry,
    ...(renamed.some((m) => m.params?.length)
      ? { params: renamed.flatMap((m) => m.params ?? []) }
      : {}),
    states: renamed.flatMap((m) =>
      m.states.map((s) => stateEnds(ir.types.get(nodeKey(s.type.span)), s)),
    ),
    events: renamed.flatMap((m) => m.events),
    invariants: renamed.flatMap((m) => m.invariants),
    ...composedClock(renamed),
    ...(renamed.some((m) => m.liveness?.length)
      ? { liveness: renamed.flatMap((m) => m.liveness ?? []) }
      : {}),
  };
}
/** Machine `m` with its own members prefixed and `X.s` resolved to `X`'s
 * prefixed name. Binders are never renamed (they cannot shadow members). */
function rename(
  m: Machine,
  prefix: string,
  prefixes: Map<string, string>,
): Machine {
  const own = new Set([
    ...m.states.map((s) => s.name),
    ...(m.params ?? []).map((p) => p.name),
  ]);
  const local = (name: string): string =>
    own.has(name) ? prefix + name : name;
  const qualified = (name: string): string => {
    const dot = name.indexOf(".");
    if (dot < 0) return local(name);
    // `r.a`: a field of this machine's own record state.
    if (own.has(name.slice(0, dot))) return prefix + name;
    const other = prefixes.get(name.slice(0, dot));
    return other === undefined ? name : other + name.slice(dot + 1);
  };
  const expr = (e: Expr): Expr => {
    switch (e.kind) {
      case "name":
        return { ...e, name: local(e.name) };
      case "field":
        return e.base.kind === "name" && prefixes.has(e.base.name)
          ? {
              kind: "name",
              name: qualified(`${e.base.name}.${e.name}`),
              span: e.span,
            }
          : { ...e, base: expr(e.base) };
      case "index":
        return { ...e, base: expr(e.base), index: expr(e.index) };
      case "quantifier":
        return { ...e, binder: binder(e.binder), body: expr(e.body) };
      case "record":
        return {
          ...e,
          fields: e.fields.map((f) => ({ ...f, value: expr(f.value) })),
        };
      case "call":
        return mapScalarCall(e, expr);
      case "unary":
        return { ...e, expr: expr(e.expr) };
      case "binary":
        return { ...e, left: expr(e.left), right: expr(e.right) };
      case "if":
        return { ...e, test: expr(e.test), yes: expr(e.yes), no: expr(e.no) };
      // List state's operations: `w[1..]` and `w + [x]`.
      case "slice":
        return {
          ...e,
          base: expr(e.base),
          from: e.from && expr(e.from),
          to: e.to && expr(e.to),
        };
      case "list":
        return { ...e, items: e.items.map(expr) };
      default:
        return e;
    }
  };
  const binder = (b: MachineIndex): MachineIndex => ({
    ...b,
    size: expr(b.size),
  });
  return {
    ...m,
    ...(m.params
      ? { params: m.params.map((p) => ({ ...p, name: prefix + p.name })) }
      : {}),
    states: m.states.map((s) => ({
      ...s,
      name: prefix + s.name,
      ...(s.size ? { size: expr(s.size) } : {}),
    })),
    events: m.events.map((e) => ({
      ...e,
      name: prefix + e.name,
      ...(e.params ? { params: e.params.map(binder) } : {}),
      guard: expr(e.guard),
      updates: e.updates.map((u) => ({
        ...u,
        name: qualified(u.name),
        ...(u.index ? { index: expr(u.index) } : {}),
        expr: expr(u.expr),
      })),
    })),
    invariants: m.invariants.map((i) => ({
      ...i,
      name: prefix + i.name,
      ...(i.params ? { params: i.params.map(binder) } : {}),
      expr: expr(i.expr),
    })),
    ...(m.clock
      ? {
          clock: {
            ...m.clock,
            ...(m.clock.guard ? { guard: expr(m.clock.guard) } : {}),
          },
        }
      : {}),
    ...(m.liveness
      ? {
          liveness: m.liveness.map((l) => ({
            ...l,
            name: prefix + l.name,
            ...(l.params ? { params: l.params.map(binder) } : {}),
            ...(l.after ? { after: expr(l.after) } : {}),
            expr: expr(l.expr),
          })),
        }
      : {}),
  };
}
/** Composed parts share one clock, so parts with different clock steps are
 * refused: the reason, or undefined when the steps agree. */
export function clockStepRefusal(
  ir: ProjectIR,
  entry: Machine,
): string | undefined {
  const steps = new Set(
    composedParts(ir, entry).flatMap((m) =>
      m.clock ? [formatDuration(m.clock.step)] : [],
    ),
  );
  return steps.size > 1
    ? `${entry.name} composes machines with different clock steps (${[...steps].join(", ")}); give them one clock step`
    : undefined;
}
/** One clock for the composed machine: time passes for every part at once,
 * so it may pass only while every part's clock guard holds. Parts with
 * different steps are refused before composition. */
function composedClock(parts: Machine[]): Pick<Machine, "clock"> {
  const clocks = parts.flatMap((m) => (m.clock ? [m.clock] : []));
  const first = clocks[0];
  if (!first) return {};
  const guards = clocks.flatMap((c) => (c.guard ? [c.guard] : []));
  const guard = guards.reduce<Expr | undefined>(
    (all, g) =>
      all ? { kind: "binary", op: "&&", left: all, right: g, span: g.span } : g,
    undefined,
  );
  const { guard: _guard, ...rest } = first;
  void _guard;
  return { clock: { ...rest, ...(guard ? { guard } : {}) } };
}
