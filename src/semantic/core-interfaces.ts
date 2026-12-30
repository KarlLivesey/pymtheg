// SPDX-License-Identifier: MIT
// Interfaces and implementations: which types implement which interface, and
// whether each implementation's operations conform to the interface contract.
import type { Callable, CostAnnotation, Decl, Impl } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import {
  add,
  elementsOutside,
  lookup,
  resolve,
  type CheckContext,
} from "./core-context.js";
import {
  rangedName,
  substitute,
  typeKey,
  type ProjectIR,
  type Type,
} from "./core-types.js";

/** Records every implementation, then checks each one's members. */
export function checkInterfaces(ctx: CheckContext): void {
  const implementations = new Map<string, Map<string, string>>();
  ctx.ir.implementations = implementations;
  const conforming: [Impl, Decl & { kind: "interface" }][] = [];
  for (const d of ctx.ir.declarations) {
    if (d.kind !== "impl") continue;
    const iface = lookup(ctx, d.interface, d.interfaceSpan, d, "type", {
      isWanted: ({ kind }) => kind === "interface",
    });
    const target = lookup(ctx, d.target, d.targetSpan, d);
    if (iface && iface.kind !== "interface")
      add(ctx, "T001", `${d.interface} is not an interface`, d.interfaceSpan, [
        iface.span,
      ]);
    if (target && target.kind !== "type")
      add(
        ctx,
        "T001",
        "Implementations are for declared record or union types",
        d.targetSpan,
        [target.span],
      );
    if (iface?.kind !== "interface" || target?.kind !== "type") continue;
    ctx.ir.types.set(nodeKey(d.interfaceSpan), {
      kind: "nominal",
      id: iface.id,
    });
    ctx.ir.types.set(nodeKey(d.targetSpan), { kind: "nominal", id: target.id });
    const byType = implementations.get(iface.id) ?? new Map<string, string>();
    byType.set(target.id, d.id);
    implementations.set(iface.id, byType);
    conforming.push([d, iface]);
  }
  for (const [impl, iface] of conforming) checkImpl(ctx, impl, iface);
}

function checkImpl(
  ctx: CheckContext,
  impl: Impl,
  iface: Decl & { kind: "interface" },
): void {
  const provided = new Map(impl.members.map((m) => [m.member!.name, m]));
  for (const required of iface.members) {
    const name = required.member!.name,
      m = provided.get(name);
    if (required.kind === "flow") {
      // A shared default runs its own body for every implementation, which
      // is what calls through the interface analyse; it cannot be replaced.
      if (m)
        add(
          ctx,
          "T008",
          `${iface.name}.${name} is shared by every implementation and cannot be replaced`,
          m.span,
          [required.span],
        );
      continue;
    }
    if (!m)
      add(
        ctx,
        "T008",
        `${impl.target} does not provide ${iface.name}.${name}`,
        impl.span,
        [required.span],
      );
    else conform(ctx, m, required);
  }
  for (const [name, m] of provided)
    if (!iface.members.some((r) => r.member!.name === name))
      add(ctx, "T008", `${iface.name} has no operation ${name}`, m.span, [
        iface.span,
      ]);
}

/** An implementation may narrow effects and cost; everything else in the
 * signature and contract is the interface's. */
function conform(ctx: CheckContext, m: Callable, required: Callable): void {
  const problems: string[] = [];
  // The implementation's own type parameters stand for the interface's, by
  // position, so `op apply<U>(v: U) -> U` conforms to `op apply<T>(v: T) -> T`.
  const own = m.typeParams ?? [],
    theirs = required.typeParams ?? [];
  if (own.length !== theirs.length)
    problems.push(`takes ${theirs.length} type parameters`);
  const renamed = theirs.map(
    (name): Type => ({ kind: "param", name, owner: required.id }),
  );
  const type = (t: Callable["result"], owner: Callable): Type =>
    owner === m
      ? substitute(resolve(ctx, t, owner), m.id, own, renamed)
      : resolve(ctx, t, owner);
  /** The same type, and what goes from one to the other is in its range. */
  const fits = (from: Type, to: Type) =>
    typeKey(from) === typeKey(to) && !elementsOutside(from, to);
  if (m.params.length !== required.params.length)
    problems.push(`takes ${required.params.length} inputs`);
  else
    required.params.forEach((p, i) => {
      const q = m.params[i]!;
      if (q.mode !== p.mode || !fits(type(p.type, required), type(q.type, m)))
        problems.push(
          `input ${i + 1} must be ${p.mode === "value" ? "" : p.mode + " "}${rangedName(type(p.type, required))}`,
        );
    });
  if (!fits(type(m.result, m), type(required.result, required)))
    problems.push(`must return ${rangedName(type(required.result, required))}`);
  for (const effect of m.meta.effects)
    if (!required.meta.effects.includes(effect))
      problems.push(`effect ${effect} is not declared by the interface`);
  for (const cost of required.meta.costs)
    if (cost.kind === "cost" && !costWithin(ctx, m, cost))
      problems.push(
        `cost ${cost.metric} must stay within the interface's ${cost.quality} ${source(ctx, cost)}`,
      );
  if (
    m.meta.requires.length ||
    m.meta.ensures.length ||
    m.meta.settles.length ||
    m.meta.protocol ||
    Object.keys(m.meta.bounds).length
  )
    problems.push(
      "requires, ensures, settles, bound and protocol come from the interface; remove them here",
    );
  for (const flag of ["stable", "atomic", "creates"] as const)
    if (m.meta[flag] && !required.meta[flag])
      problems.push(`${flag} is not declared by the interface`);
  if (problems.length)
    add(
      ctx,
      "T009",
      `${m.name} does not conform to ${required.name}: ${problems.join("; ")}`,
      m.span,
      [required.span],
    );
}

const source = (ctx: CheckContext, c: CostAnnotation): string =>
  ctx.sourcesByFile
    .get(c.expr.span.file)
    ?.text.slice(c.expr.span.start, c.expr.span.end) ?? "?";

/** A literal interface cost bounds the implementation's literal cost (exact
 * stays exact); any other cost expression must be stated identically. */
function costWithin(
  ctx: CheckContext,
  m: Callable,
  bound: CostAnnotation,
): boolean {
  const own = m.meta.costs.find(
    (c) => c.kind === "cost" && c.metric === bound.metric,
  );
  if (!own) return false;
  if (bound.quality === "exact" && own.quality !== "exact") return false;
  const a = own.expr,
    b = bound.expr;
  if (
    a.kind === "literal" &&
    b.kind === "literal" &&
    typeof a.value === "bigint" &&
    typeof b.value === "bigint"
  )
    return bound.quality === "exact" ? a.value === b.value : a.value <= b.value;
  return source(ctx, own) === source(ctx, bound);
}

export const interfaceMember = (
  d: Decl | undefined,
  name: string,
): Callable | undefined =>
  d?.kind === "interface"
    ? d.members.find((m) => m.member!.name === name)
    : undefined;

/** For an interface member, the same-named member of every implementation
 * in the project; null when some implementation does not provide it. */
export function implementationsOf(
  ir: ProjectIR,
  member: Callable,
): Callable[] | null {
  if (!member.member || member.kind !== "op") return [];
  const found: Callable[] = [];
  for (const implId of ir.implementations?.get(member.member.of)?.values() ??
    []) {
    const impl = ir.symbols.get(implId);
    const m =
      impl?.kind === "impl"
        ? impl.members.find((x) => x.member!.name === member.member!.name)
        : undefined;
    if (!m) return null;
    found.push(m);
  }
  return found;
}

/** True when `t` is an interface or holds one in a field, variant, list
 * element or result. */
export function holdsInterface(
  ir: ProjectIR,
  t: Type,
  seen = new Set<string>(),
): boolean {
  switch (t.kind) {
    case "list":
      return holdsInterface(ir, t.element, seen);
    case "result":
      return (
        holdsInterface(ir, t.ok, seen) || holdsInterface(ir, t.error, seen)
      );
    case "nominal": {
      if (seen.has(t.id)) return false;
      seen.add(t.id);
      const d = ir.symbols.get(t.id);
      if (d?.kind === "interface") return true;
      if ((t.args ?? []).some((a) => holdsInterface(ir, a, seen))) return true;
      if (d?.kind !== "type") return false;
      const held = d.fields
        ? d.fields.map((f) => f.type)
        : d.variants.flatMap((v) => (v.payload ? [v.payload] : []));
      return held.some((r) => {
        const resolved = ir.types.get(nodeKey(r.span));
        return !!resolved && holdsInterface(ir, resolved, seen);
      });
    }
    default:
      return false;
  }
}
