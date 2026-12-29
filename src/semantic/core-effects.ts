// SPDX-License-Identifier: MIT
// Effect inference to a fixed point, effect coverage with call paths, and
// rejection of recursive pure rules.
import { effectCovered } from "../shared/judgements.js";
import type { Stmt } from "../language/ast.js";
import { nodeKey, blocks } from "../language/ast.js";
import { finding } from "../shared/finding.js";
import { add, type CheckContext } from "./core-context.js";
import { callable, resourceResult, type Edge } from "./core-types.js";
export function checkEffects(ctx: CheckContext): void {
  // Fixed point effects with explicit target identities, and path reconstruction.
  const outgoing = new Map<string, Edge[]>();
  for (const e of ctx.ir.edges)
    if (["call", "rule"].includes(e.kind)) {
      const a = outgoing.get(e.from) ?? [];
      a.push(e);
      outgoing.set(e.from, a);
    }
  // `creates result` declares the state effect of the resource it returns.
  const implied = new Map<string, string>();
  for (const d of ctx.ir.declarations)
    if (callable(d)) {
      const direct = new Set(d.kind === "op" ? d.meta.effects : []);
      const states = new Map(d.params.map((p) => [p.name, p.type.name]));
      const localEffects = (body: Stmt[]): void => {
        for (const s of body) {
          if (s.kind === "own") {
            states.set(s.name, s.resource);
            direct.add("state." + s.resource);
          }
          if (s.kind === "transition" && states.has(s.name))
            direct.add("state." + states.get(s.name));
          for (const b of blocks(s)) localEffects(b);
        }
      };
      if (d.body) localEffects(d.body);
      if (d.cancel) localEffects(d.cancel);
      for (const summary of d.meta.settles) {
        const p = d.params.find((p) => p.name === summary.param);
        if (p) direct.add("state." + p.type.name);
      }
      if (d.kind === "op") {
        const returned = resourceResult(
          ctx.ir,
          ctx.ir.types.get(nodeKey(d.result.span)),
        );
        if (returned) {
          direct.add("state." + returned.resource.name);
          if (d.meta.creates)
            implied.set(d.id, "state." + returned.resource.name);
        }
      }
      ctx.ir.effects.set(d.id, direct);
    }
  const callers = new Map<string, Set<string>>();
  for (const [from, edges] of outgoing)
    for (const edge of edges) {
      const users = callers.get(edge.to) ?? new Set<string>();
      users.add(from);
      callers.set(edge.to, users);
    }
  const effectQueue = [...ctx.ir.effects.keys()];
  let effectPropagations = 0;
  for (let i = 0; i < effectQueue.length; i++) {
    const target = effectQueue[i]!;
    for (const caller of callers.get(target) ?? []) {
      const current = ctx.ir.effects.get(caller) ?? new Set<string>();
      let changed = false;
      for (const effect of ctx.ir.effects.get(target) ?? []) {
        effectPropagations++;
        if (!current.has(effect)) {
          current.add(effect);
          changed = true;
        }
      }
      ctx.ir.effects.set(caller, current);
      if (changed) effectQueue.push(caller);
    }
  }
  ctx.ir.measurements.effectPropagations = effectPropagations;
  for (const d of ctx.ir.declarations)
    if (callable(d))
      for (const effect of ctx.ir.effects.get(d.id) ?? [])
        if (
          implied.get(d.id) !== effect &&
          !effectCovered(d.meta.effects, effect, d.kind === "rule")
        ) {
          const queue: [string, string[]][] = [[d.id, [d.name]]],
            seen = new Set<string>();
          let path = [d.name];
          for (let q = 0; q < queue.length; q++) {
            const [id, p] = queue[q]!;
            if (seen.has(id)) continue;
            seen.add(id);
            const target = ctx.ir.symbols.get(id);
            if (
              target &&
              callable(target) &&
              target.kind === "op" &&
              (target.meta.effects.includes(effect) ||
                implied.get(target.id) === effect)
            ) {
              path = p;
              break;
            }
            for (const e of outgoing.get(id) ?? [])
              queue.push([
                e.to,
                [...p, ctx.ir.symbols.get(e.to)?.name ?? e.to],
              ]);
          }
          ctx.ir.diagnostics.push({
            ...finding(
              "E002",
              `${d.kind === "rule" ? "Pure rule" : "Effect declaration"} does not cover ${effect}`,
              d.span,
              "error",
              [],
              path,
              {
                kind: "effect-not-named",
                name: d.name,
                isRule: d.kind === "rule",
                effect,
                ...(path.length > 1 && { from: path.at(-1)! }),
              },
            ),
            // Where a rule calls something that is none, that is what is wrong.
            ...(d.kind === "rule" &&
              path.length > 1 && { follows: true as const }),
          });
        }
  // Cyclic pure-rule definitions are outside the total expression subset.
  const ruleEdges = new Map<string, string[]>();
  for (const d of ctx.ir.declarations)
    if (d.kind === "rule")
      ruleEdges.set(
        d.id,
        (outgoing.get(d.id) ?? [])
          .filter((e) => ctx.ir.symbols.get(e.to)?.kind === "rule")
          .map((e) => e.to),
      );
  const colour = new Map<string, number>();
  for (const root of ruleEdges.keys()) {
    if (colour.has(root)) continue;
    const stack: { id: string; index: number }[] = [{ id: root, index: 0 }];
    colour.set(root, 1);
    while (stack.length) {
      const top = stack.at(-1)!,
        edges = ruleEdges.get(top.id) ?? [];
      if (top.index >= edges.length) {
        colour.set(top.id, 2);
        stack.pop();
        continue;
      }
      const child = edges[top.index++]!;
      if (colour.get(child) === 1) {
        const d = ctx.ir.symbols.get(child)!;
        add(ctx, "T007", "Recursive pure rules are unsupported", d.span);
      } else if (!colour.has(child)) {
        colour.set(child, 1);
        stack.push({ id: child, index: 0 });
      }
    }
  }
}
