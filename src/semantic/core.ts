// SPDX-License-Identifier: MIT
// Typechecking of one source snapshot into the project IR. The phases live
// beside this file: core-context (names, types and diagnostics),
// core-expressions, core-statements, core-declarations and core-effects.
import type { Callable, Decl, Expr, Machine } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { Snapshot } from "../language/project.js";
import type { Finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import {
  add,
  containsResource,
  resolve,
  rangeProblem,
  resolveAlias,
  type CheckContext,
} from "./core-context.js";
import {
  checkCallable,
  checkMachine,
  checkMachineHasRules,
} from "./core-declarations.js";
import { checkEffects } from "./core-effects.js";
import { checkInterfaces } from "./core-interfaces.js";
import {
  callable,
  errorType,
  resourceCollection,
  resourceResult,
  type ProjectIR,
  type Type,
} from "./core-types.js";
export {
  callable,
  compatible,
  errorType,
  memberType,
  ownedResource,
  primitive,
  resourceCollection,
  resourceResult,
  typeKey,
  variants,
} from "./core-types.js";
export type { Edge, ExprInfo, ProjectIR, Type } from "./core-types.js";
import { preludeDeclarations, preludeFile } from "./prelude.js";
import { builtinTypeNames } from "./builtin-names.js";
export { builtinTypeNames, primitiveTypeNames } from "./builtin-names.js";
/**
 * The behaviour entry a simulate or verify run selects: the one flow or
 * machine with `entry` as its declaration ID or name. Declarations of other
 * kinds (an imported rule of the same name) are not entries. Undefined when
 * none or several match.
 */
export function entryDeclaration(
  ir: ProjectIR,
  entry: string,
): Machine | Callable | undefined {
  const matches = ir.declarations.filter(
    (d): d is Machine | Callable =>
      (d.kind === "flow" || d.kind === "machine") &&
      (d.id === entry || d.name === entry),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

/** An explicit event or deadlock check may supply the selected machine's rule. */
export interface MachineCheck {
  entry: string;
  preferredId?: string | undefined;
}

export function typecheck(
  snapshot: Snapshot,
  machineCheck?: MachineCheck,
): ProjectIR {
  const ir: ProjectIR = {
    schemaVersion: "1",
    snapshot,
    declarations: [
      ...snapshot.sources.flatMap((s) => s.parsed.declarations),
      ...preludeDeclarations(snapshot),
    ],
    symbols: new Map(),
    visibleSymbols: new Map(),
    info: new Map(),
    onlyErrors: new Set(),
    typeArguments: new Map(),
    localWords: new Map(),
    blockResources: new Map(),
    types: new Map(),
    edges: [],
    diagnostics: [...snapshot.diagnostics],
    holes: new Set(),
    effects: new Map(),
    measurements: {},
  };
  const ctx: CheckContext = {
    ir,
    sourcesByFile: new Map(snapshot.sources.map((s) => [s.file, s])),
    visible: new Map(),
    visibleSyntax: new Map(),
    outcomes: new Map(),
    covering: new Set(),
    nameHintBudget: 2048,
    resourceTypes: new Set(),
    subtractions: new WeakMap(),
    aliasesInProgress: new Set(),
    floors: new Map(),
    seenBefore: new Map(),
    unsaid: new Set(),
    lapsed: new Set(),
    branchDepth: 0,
  };
  declareSymbols(ctx, snapshot);
  if (machineCheck) {
    const { entry, preferredId } = machineCheck;
    const selected =
      (preferredId ? entryDeclaration(ir, preferredId) : undefined) ??
      entryDeclaration(ir, entry);
    if (selected?.kind === "machine") ir.machineCheckEntry = selected.id;
  }
  checkSignatures(ctx);
  checkInterfaces(ctx);
  for (const d of ir.declarations) {
    if (callable(d)) checkCallable(ctx, d);
    else if (d.kind === "machine") checkMachine(ctx, d);
  }
  for (const d of ir.declarations)
    if (d.kind === "machine") checkMachineHasRules(ctx, d);
  checkEffects(ctx);
  // Unresolved syntax affects the module; holes/errors propagate over resolved dependencies.
  for (const s of snapshot.sources)
    if (s.recovered) for (const d of s.parsed.declarations) ir.holes.add(d.id);
  ir.measurements.symbols = ir.symbols.size;
  ir.measurements.edges = ir.edges.length;
  ir.measurements.typedExpressions = ir.info.size;
  return ir;
}

// Declares each file's symbols, then the names visible from each file
// through its imports.
function declareSymbols(ctx: CheckContext, snapshot: Snapshot): void {
  const { ir, sourcesByFile, visible, visibleSyntax } = ctx;
  const byFile = new Map<string, Map<string, Decl>>();
  const syntaxByFile = new Map<string, Span[]>();
  for (const diagnostic of snapshot.diagnostics)
    if (diagnostic.code === "P001" || diagnostic.code === "P002") {
      const spans = syntaxByFile.get(diagnostic.span.file) ?? [];
      spans.push(diagnostic.span);
      syntaxByFile.set(diagnostic.span.file, spans);
    }
  for (const d of ir.declarations) {
    const m = byFile.get(d.span.file) ?? new Map<string, Decl>();
    const old = m.get(d.name);
    if (old)
      add(ctx, "N001", `Duplicate declaration ${d.name}`, d.span, [old.span]);
    else {
      m.set(d.name, d);
      ir.symbols.set(d.id, d);
    }
    byFile.set(d.span.file, m);
  }
  for (const source of snapshot.sources) {
    const seen = new Set<string>(),
      v = new Map<string, Decl[]>();
    function collect(f: string): void {
      if (seen.has(f)) return;
      seen.add(f);
      for (const d of byFile.get(f)?.values() ?? []) {
        const a = v.get(d.name) ?? [];
        a.push(d);
        v.set(d.name, a);
      }
      for (const i of sourcesByFile.get(f)?.imports ?? []) collect(i);
    }
    collect(source.file);
    // Built-in declarations a file does not shadow with its own.
    for (const d of byFile.get(preludeFile)?.values() ?? [])
      if (!v.has(d.name)) v.set(d.name, [d]);
    visibleSyntax.set(
      source.file,
      [...seen].flatMap((file) => syntaxByFile.get(file) ?? []),
    );
    visible.set(source.file, v);
    ir.visibleSymbols.set(
      source.file,
      new Map([...v].map(([name, ds]) => [name, ds.map((d) => d.id)])),
    );
  }
}
// Resolves declared types and checks members, resource lifecycles and
// ownership modes of signatures.
function checkSignatures(ctx: CheckContext): void {
  const { ir } = ctx;
  for (const d of ir.declarations) {
    if (callable(d)) {
      for (const p of d.params) resolve(ctx, p.type, d);
      resolve(ctx, d.result, d);
    } else if (d.kind === "type") {
      if (d.alias) {
        resolveAlias(ctx, d, d.alias);
        // The range narrows the alias's own target, not the ranged type.
        const problem =
          d.range && rangeProblem(resolve(ctx, d.alias, d), d.range);
        if (problem) add(ctx, "T001", problem, d.range!.span);
      }
      for (const f of d.fields ?? []) resolve(ctx, f.type, d);
      for (const v of d.variants) if (v.payload) resolve(ctx, v.payload, d);
    } else if (d.kind === "machine")
      for (const s of d.states) resolve(ctx, s.type, d);
  }
  for (const d of ir.declarations) {
    if (d.kind === "type" && d.fields === null && d.variants.length === 1) {
      // `type A = B;` with a declared type B reads as an alias but declares a
      // one-variant union whose variant happens to be named B.
      const only = d.variants[0]!;
      const named = ctx.visible.get(d.span.file)?.get(only.name);
      if (
        !only.payload &&
        named?.some(
          (n) => n !== d && (n.kind === "type" || n.kind === "resource"),
        )
      )
        add(
          ctx,
          "T001",
          `type ${d.name} = ${only.name}; declares a one-variant union whose variant is named ${only.name}; it is not an alias of type ${only.name}. Use ${only.name} directly, or rename the variant`,
          only.span,
          named.map((n) => n.span),
          "warning",
        );
    }
    if ("typeParams" in d && d.typeParams) {
      const params = new Set<string>();
      for (const p of d.typeParams) {
        if (params.has(p) || builtinTypeNames.includes(p))
          add(
            ctx,
            "N001",
            params.has(p)
              ? `Duplicate type parameter ${p}`
              : `Type parameter ${p} shadows a built-in type`,
            d.nameSpan ?? d.span,
          );
        params.add(p);
      }
    }
    if (d.kind === "type") {
      const seen = new Set<string>();
      for (const f of d.fields ?? d.variants) {
        if (seen.has(f.name))
          add(ctx, "N001", `Duplicate member ${f.name}`, f.span);
        seen.add(f.name);
      }
    }
    if (d.kind === "resource") {
      if (new Set(d.states).size !== d.states.length)
        add(ctx, "R001", "Duplicate resource state", d.span);
      for (const s of [
        d.initial,
        ...d.terminal,
        ...d.transitions.flatMap((t) => [t.from, t.to]),
      ])
        if (!d.states.includes(s))
          add(ctx, "R001", `Unknown resource state ${s}`, d.span);
    }
  }
  // Container ownership is deliberately excluded, rather than losing obligations.
  const resourceTypes = ctx.resourceTypes;
  for (const d of ir.declarations)
    if (d.kind === "resource") resourceTypes.add(d.id);
  const reverseTypes = new Map<string, Set<string>>();
  for (const edge of ir.edges)
    if (edge.kind === "type" && ir.symbols.get(edge.from)?.kind === "type") {
      const users = reverseTypes.get(edge.to) ?? new Set<string>();
      users.add(edge.from);
      reverseTypes.set(edge.to, users);
    }
  const queue = [...resourceTypes];
  for (let i = 0; i < queue.length; i++)
    for (const user of reverseTypes.get(queue[i]!) ?? [])
      if (!resourceTypes.has(user)) {
        resourceTypes.add(user);
        queue.push(user);
      }
  for (const d of ir.declarations) {
    if (builtinTypeNames.includes(d.name))
      add(ctx, "N001", "Declaration shadows a built-in type", d.span);
    if (d.kind === "type" && !d.alias && resourceTypes.has(d.id))
      add(
        ctx,
        "O007",
        "Resources inside records/unions are unsupported until owned-container semantics exist",
        d.span,
      );
    if (callable(d)) {
      for (const p of d.params) {
        const t = ir.types.get(nodeKey(p.type.span))!;
        const direct =
          (t.kind === "nominal" && ir.symbols.get(t.id)?.kind === "resource") ||
          resourceCollection(ir, t) !== null;
        if (direct && p.mode === "value")
          add(
            ctx,
            "O001",
            "Resource parameters require take or borrow",
            p.span,
          );
        if (!direct && p.mode !== "value")
          add(
            ctx,
            "O007",
            "Take/borrow modes currently require a resource type",
            p.span,
          );
        if (!direct && containsResource(ctx, t))
          add(
            ctx,
            "O007",
            "Nested resource containers are unsupported; use List<Resource>",
            p.span,
          );
        if (d.kind === "rule" && direct)
          add(
            ctx,
            "O007",
            "Resource parameters in pure rules are unsupported",
            p.span,
          );
      }
      const t = ir.types.get(nodeKey(d.result.span))!;
      if (containsResource(ctx, t) && !resourceResult(ir, t))
        add(
          ctx,
          "O007",
          "Owned resources inside operation result containers are unsupported",
          d.result.span,
        );
    }
  }
}
export function diagnosticsBySymbol(ir: ProjectIR): Map<string, Finding[]> {
  const groups = new Map<string, Decl[]>(),
    out = new Map<string, Finding[]>();
  for (const d of ir.declarations) {
    const a = groups.get(d.span.file) ?? [];
    a.push(d);
    groups.set(d.span.file, a);
  }
  for (const a of groups.values())
    a.sort((x, y) => x.span.start - y.span.start);
  for (const f of ir.diagnostics) {
    const ds = groups.get(f.span.file) ?? [];
    let lo = 0,
      hi = ds.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ds[mid]!.span.start <= f.span.start) lo = mid + 1;
      else hi = mid;
    }
    const d = ds[lo - 1];
    if (d && f.span.start < d.span.end) {
      const fs = out.get(d.id) ?? [];
      fs.push(f);
      out.set(d.id, fs);
    }
  }
  return out;
}
/** What is wrong by itself, or undecided: all that uses it is blocked. */
export function causesOfBlocked(
  ir: ProjectIR,
  includeHoles = true,
): Set<string> {
  const causes = new Set(includeHoles ? ir.holes : []);
  for (const source of ir.snapshot.sources)
    if (source.recovered)
      for (const d of source.parsed.declarations) causes.add(d.id);
  for (const [id, findings] of diagnosticsBySymbol(ir))
    if (findings.some((f) => f.severity === "error")) causes.add(id);
  return causes;
}
export function blockedSymbols(
  ir: ProjectIR,
  includeHoles = true,
): Set<string> {
  const blocked = causesOfBlocked(ir, includeHoles);
  const reverse = new Map<string, string[]>();
  for (const e of ir.edges) {
    const a = reverse.get(e.to) ?? [];
    a.push(e.from);
    reverse.set(e.to, a);
  }
  const queue = [...blocked];
  for (let i = 0; i < queue.length; i++)
    for (const user of reverse.get(queue[i]!) ?? [])
      if (!blocked.has(user)) {
        blocked.add(user);
        queue.push(user);
      }
  return blocked;
}
export function expressionType(ir: ProjectIR, e: Expr): Type {
  return ir.info.get(nodeKey(e.span))?.type ?? errorType;
}
