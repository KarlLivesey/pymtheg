// SPDX-License-Identifier: MIT
import { setImmediate as yieldToCoordinator } from "node:timers/promises";
import {
  callable,
  typeKey,
  type Type,
  type ProjectIR,
} from "../semantic/core.js";
import { declaredResultBound, nodeKey, type Machine } from "../language/ast.js";
import { checkedMachine } from "../behaviour/machine-data.js";
import { stateDomain } from "../behaviour/model.js";
import { json } from "../shared/identity.js";
import type { SymbolView } from "./protocol.js";
import { valueShape, guidedShapeLimits } from "./shapes.js";

// Field bounds belong to an entry and input path, not the shared type shape.
function inputFields(bounds: Record<string, bigint>) {
  const fields = Object.entries(bounds).filter(([path]) => path.includes("."));
  return fields.length
    ? {
        fieldBounds: Object.fromEntries(
          fields.map(([path, limit]) => [path, String(limit)]),
        ),
      }
    : {};
}

/** The guided symbol views a finished run shows for its typed model. */
export async function describeRunSymbols(
  ir: ProjectIR,
  signal: AbortSignal,
): Promise<SymbolView[]> {
  await yieldToCoordinator();
  signal.throwIfAborted();
  let visits = 0;
  const typeText = (t: import("../language/ast.js").TypeRef): string =>
    t.name + (t.args.length ? "<" + t.args.map(typeText).join(", ") + ">" : "");
  const references = new Map<string, import("../shared/identity.js").Span[]>();
  function* targets() {
    for (const [key, info] of ir.info)
      if (ir.types.get(key)?.kind !== "nominal")
        yield [key, info.target] as const;
    for (const [key, type] of ir.types)
      if (type.kind === "nominal") yield [key, type.id] as const;
  }
  for (const [key, target] of targets()) {
    if (++visits % 256 === 0) {
      await yieldToCoordinator();
      signal.throwIfAborted();
    }
    if (target) {
      const endAt = key.lastIndexOf(":"),
        startAt = key.lastIndexOf(":", endAt - 1);
      const span = {
        file: key.slice(0, startAt),
        start: Number(key.slice(startAt + 1, endAt)),
        end: Number(key.slice(endAt + 1)),
      };
      const list = references.get(target) ?? [];
      list.push(span);
      references.set(target, list);
    }
  }

  const visibleFrom = new Map<string, string[]>();
  for (const [file, names] of ir.visibleSymbols)
    for (const ids of names.values()) {
      if (++visits % 256 === 0) {
        await yieldToCoordinator();
        signal.throwIfAborted();
      }
      if (ids.length !== 1) continue;
      const files = visibleFrom.get(ids[0]!) ?? [];
      files.push(file);
      visibleFrom.set(ids[0]!, files);
    }
  const budget = { remaining: Number(guidedShapeLimits.perRun) };
  const shapeCache = new Map<string, ReturnType<typeof valueShape>>();
  const shape = (type: Type | undefined) => {
    // typeKey erases ranges, including those inside generic arguments.
    const key = type ? json(type) : "unresolved";
    let known = shapeCache.get(key);
    if (!known) {
      known = valueShape(ir, type, budget);
      shapeCache.set(key, known);
    }
    return known;
  };
  const output: SymbolView[] = [];
  for (let i = 0; i < ir.declarations.length; i++) {
    if (i % guidedShapeLimits.metadataChunk === 0) {
      await yieldToCoordinator();
      signal.throwIfAborted();
    }
    const d = ir.declarations[i]!;
    const resultBound = d.kind === "op" ? declaredResultBound(d) : undefined;
    output.push({
      visibleFrom: visibleFrom.get(d.id) ?? [],
      id: d.id,
      name: d.name,
      kind: d.kind,
      span: d.span,
      references: references.get(d.id) ?? [],
      signature: callable(d)
        ? `${d.name}(${d.params.map((p) => `${p.mode === "value" ? "" : p.mode + " "}${p.name}: ${typeText(p.type)}`).join(", ")}) → ${typeText(d.result)}`
        : d.name,
      ...(callable(d)
        ? {
            headerEnd: d.result.span.end,
            callable: {
              ...inputFields(d.meta.bounds),
              parameters: d.params.map((p) => ({
                name: p.name,
                mode: p.mode,
                shape: shape(ir.types.get(nodeKey(p.type.span))),
                ...(ir.types.get(nodeKey(p.type.span))?.kind !== "error" &&
                ir.types.has(nodeKey(p.type.span))
                  ? { typeKey: typeKey(ir.types.get(nodeKey(p.type.span))!) }
                  : {}),
                ...(d.meta.bounds[p.name] !== undefined
                  ? { bound: String(d.meta.bounds[p.name]) }
                  : {}),
              })),
              result: shape(ir.types.get(nodeKey(d.result.span))),
              ...(resultBound !== undefined
                ? { resultBound: String(resultBound) }
                : {}),
              abstract: d.kind === "op",
              protocol: !!d.meta.protocol,
            },
          }
        : {}),
      ...(d.kind === "machine"
        ? {
            machineDomains: Object.fromEntries(
              expandedStates(ir, d).map((s) => [s.name, stateDomain(s)]),
            ),
          }
        : {}),
      ...(d.kind === "resource"
        ? {
            states: d.states,
            terminal: d.terminal,
            initial: d.initial,
            transitions: d.transitions,
          }
        : {}),
    });
  }
  return output;
}
/** Scope domains name the checked state: composed and expanded. */
function expandedStates(ir: ProjectIR, d: Machine): Machine["states"] {
  try {
    return checkedMachine(ir, d).states;
  } catch {
    return d.states;
  }
}
