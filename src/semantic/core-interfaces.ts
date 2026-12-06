// SPDX-License-Identifier: MIT
// Interfaces and their implementations. A call `Sink.build(s, ...)` is an
// ordinary call of the interface member, so every analysis applies that
// member's contract to the call whatever implementation `s` holds. These
// checks make each implementation keep that contract: same signature, no
// added precondition, the interface's postconditions and cost bounds, and
// effects within the interface's.
import type {
  Callable,
  Expr,
  ImplDecl,
  InterfaceDecl,
} from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import { effectCovered } from "../shared/judgements.js";
import { add, resolve, type CheckContext } from "./core-context.js";
import { callable, typeKey, type Type } from "./core-types.js";

const members = (ctx: CheckContext, owner: InterfaceDecl | ImplDecl) =>
  new Map(
    ctx.ir.declarations
      .filter(
        (d): d is Callable =>
          callable(d) &&
          d.member === owner.name &&
          d.span.file === owner.span.file,
      )
      .map((d) => [d.name.slice(d.name.lastIndexOf(".") + 1), d]),
  );
const text = (ctx: CheckContext, e: Expr) =>
  ctx.sourcesByFile
    .get(e.span.file)
    ?.text.slice(e.span.start, e.span.end)
    .replace(/\s+/g, " ")
    .trim() ?? "";
function receiver(ctx: CheckContext, m: Callable, self: Type): boolean {
  const first = m.params[0];
  if (
    first?.name === "self" &&
    typeKey(ctx.ir.types.get(nodeKey(first.type.span)) ?? self) ===
      typeKey(self)
  )
    return true;
  add(
    ctx,
    "T010",
    `${m.name} must take self as its first parameter`,
    m.paramsSpan ?? m.span,
  );
  return false;
}

/** Resolves implementations, records which types implement each interface,
 * and checks member signatures. Runs after signatures are resolved. */
export function checkInterfaces(ctx: CheckContext): void {
  const { ir } = ctx;
  for (const d of ir.declarations)
    if (d.kind === "interface")
      for (const m of members(ctx, d).values())
        receiver(ctx, m, { kind: "nominal", id: d.id });
  for (const d of ir.declarations) {
    if (d.kind !== "impl") continue;
    const iface = resolve(ctx, d.interface, d),
      target = resolve(ctx, d.target, d);
    const declared =
      iface.kind === "nominal" ? ir.symbols.get(iface.id) : undefined;
    if (iface.kind !== "error" && declared?.kind !== "interface") {
      add(
        ctx,
        "T001",
        `${d.interface.name} is not an interface`,
        d.interface.span,
      );
      continue;
    }
    const kind =
      target.kind === "nominal" ? ir.symbols.get(target.id)?.kind : undefined;
    if (target.kind !== "error" && kind !== "type" && kind !== "resource") {
      add(
        ctx,
        "T001",
        `Only declared record, union and resource types implement interfaces; ${d.target.name} is not one`,
        d.target.span,
      );
      continue;
    }
    if (!declared || target.kind === "error") continue;
    ir.edges.push({ from: d.id, to: declared.id, kind: "implements" });
    const types = ir.implementations.get(declared.id) ?? [];
    if (types.includes(typeKey(target)))
      add(ctx, "N001", `Duplicate implementation ${d.name}`, d.span);
    types.push(typeKey(target));
    ir.implementations.set(declared.id, types);
    const required = members(ctx, declared as InterfaceDecl),
      provided = members(ctx, d);
    for (const [name, m] of provided) {
      const im = required.get(name);
      if (!im) {
        add(
          ctx,
          "T011",
          `${declared.name} has no member ${name}`,
          m.nameSpan ?? m.span,
          [declared.span],
        );
        continue;
      }
      if (im.kind !== "op") {
        // A call through the interface runs this body, so replacing it in
        // one implementation would make that call's analysis wrong.
        add(
          ctx,
          "T011",
          `${im.name} has a body in the interface, so implementations use it and cannot replace it`,
          m.nameSpan ?? m.span,
          [im.span],
        );
        continue;
      }
      ir.edges.push({ from: m.id, to: im.id, kind: "implements" });
      if (!receiver(ctx, m, target)) continue;
      conform(ctx, m, im);
    }
    for (const [name, im] of required)
      if (im.kind === "op" && !provided.has(name))
        add(
          ctx,
          "T011",
          `${d.target.name} does not provide ${declared.name}.${name}`,
          d.nameSpan ?? d.span,
          [im.span],
        );
  }
}
function conform(ctx: CheckContext, m: Callable, im: Callable): void {
  const type = (t: { span: import("../shared/identity.js").Span }) =>
    typeKey(ctx.ir.types.get(nodeKey(t.span)) ?? { kind: "error" });
  const problems: string[] = [];
  if (m.params.length !== im.params.length)
    problems.push(`${im.params.length} parameters, got ${m.params.length}`);
  else
    m.params.slice(1).forEach((p, i) => {
      const q = im.params[i + 1]!;
      if (
        p.name !== q.name ||
        p.mode !== q.mode ||
        type(p.type) !== type(q.type)
      )
        problems.push(
          `parameter ${i + 2} is ${q.mode === "value" ? "" : q.mode + " "}${q.name}: ${q.type.name}`,
        );
    });
  if (type(m.result) !== type(im.result))
    problems.push(`result ${im.result.name}`);
  if (problems.length)
    add(
      ctx,
      "T012",
      `${m.name} does not match ${im.name}: ${problems.join("; ")}`,
      m.paramsSpan ?? m.span,
      [im.span],
    );
  if (m.meta.requires.length)
    add(
      ctx,
      "T013",
      `${m.name} cannot add a precondition; callers through ${im.name} only know its requires`,
      m.meta.requires[0]!.span,
      [im.span],
    );
  const ensures = new Set(m.meta.ensures.map((e) => text(ctx, e)));
  for (const e of im.meta.ensures)
    if (!ensures.has(text(ctx, e)))
      add(
        ctx,
        "T013",
        `${m.name} must also state ensures ${text(ctx, e)} from ${im.name}, so its body is checked against it`,
        m.nameSpan ?? m.span,
        [e.span],
      );
  // Cost: the interface member's cost bounds every implementation. An
  // operation states the same cost; a flow states it as a budget, which the
  // cost analysis then checks against its body.
  for (const c of im.meta.costs.filter((c) => c.kind === "cost")) {
    const bound = text(ctx, c.expr);
    const same = m.meta.costs.some(
      (k) =>
        k.metric === c.metric &&
        (m.kind === "op"
          ? k.kind === "cost" &&
            (k.quality === c.quality || c.quality === "upper") &&
            text(ctx, k.expr) === bound
          : k.kind === "budget" && text(ctx, k.expr) === bound),
    );
    if (!same)
      add(
        ctx,
        "T013",
        m.kind === "op"
          ? `${m.name} must state cost ${c.metric} ${c.quality} ${bound} from ${im.name}`
          : `${m.name} must state budget ${c.metric} <= ${bound} from ${im.name}, so its body is checked against it`,
        m.nameSpan ?? m.span,
        [c.span],
      );
  }
}
/** Each implementation member's effects stay within its interface member's
 * declared effects. Runs after effect inference. */
export function checkInterfaceEffects(ctx: CheckContext): void {
  for (const e of ctx.ir.edges) {
    if (e.kind !== "implements") continue;
    const m = ctx.ir.symbols.get(e.from),
      im = ctx.ir.symbols.get(e.to);
    if (!m || !im || !callable(m) || !callable(im)) continue;
    for (const effect of ctx.ir.effects.get(m.id) ?? [])
      if (!effectCovered(im.meta.effects, effect, im.kind === "rule"))
        add(
          ctx,
          "E002",
          `${m.name} has effect ${effect}, which ${im.name} does not declare; every implementation must stay within the interface's effects`,
          m.span,
          [im.span],
        );
  }
}
