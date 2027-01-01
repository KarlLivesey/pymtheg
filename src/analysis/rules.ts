// SPDX-License-Identifier: MIT
import type { Expr } from "../language/ast.js";
import { nodeKey, receiverOf } from "../language/ast.js";
import { type ProjectIR, blockedSymbols, typeKey } from "../semantic/core.js";
import { result, type AnalysisResult } from "../reporting/report.js";
import { finding } from "../shared/finding.js";
import { hash, json } from "../shared/identity.js";
export function compareRules(ir: ProjectIR): AnalysisResult[] {
  const buckets = new Map<
      string,
      { id: string; name: string; canonical: string; span: Expr["span"] }[]
    >(),
    blocked = blockedSymbols(ir);
  let nodes = 0,
    rules = 0;
  for (const d of ir.declarations) {
    if (d.kind !== "rule" || !d.expr || blocked.has(d.id)) continue;
    rules++;
    const params = new Map(d.params.map((p, i) => [p.name, i]));
    function canon(e: Expr): unknown {
      nodes++;
      switch (e.kind) {
        case "literal":
          return ["literal", typeof e.value, String(e.value)];
        case "name":
          return ["param", params.get(e.name) ?? `unresolved:${e.name}`];
        case "field":
          return ["field", canon(e.base), e.name];
        case "index":
          return ["index", canon(e.base), canon(e.index)];
        case "slice":
          return [
            "slice",
            canon(e.base),
            e.from ? canon(e.from) : null,
            e.to ? canon(e.to) : null,
          ];
        case "call":
          return [
            "call",
            ir.info.get(nodeKey(e.span))?.target ?? e.name,
            canon(
              receiverOf(e) ?? { kind: "literal", value: null, span: e.span },
            ),
            e.args.map((a) => [a.mode, canon(a.expr)]),
          ];
        case "record":
          return [
            "record",
            ir.info.get(nodeKey(e.span))?.type,
            e.fields.map((f) => [f.name, canon(f.value)]),
            e.base ? canon(e.base) : null,
          ];
        case "list":
          return ["list", e.items.map(canon)];
        case "binary":
          return [e.op, canon(e.left), canon(e.right)];
        case "unary":
          return [e.op, canon(e.expr)];
        case "unknown":
          return ["unknown", d.id, e.span.start];
        case "if":
          return ["if", canon(e.test), canon(e.yes), canon(e.no)];
        case "match":
          return [
            "match",
            canon(e.expr),
            e.arms.map((a) => {
              if (!a.binding) return [a.tag, canon(a.value)];
              // An arm binding is canonical by position, so renaming it alone
              // still makes an alpha copy.
              const outer = params.get(a.binding);
              params.set(a.binding, -1);
              const value = canon(a.value);
              if (outer === undefined) params.delete(a.binding);
              else params.set(a.binding, outer);
              return [a.tag, "bound", value];
            }),
          ];
      }
    }
    const canonical = json([
        d.params.map((p) => [
          p.mode,
          typeKey(ir.types.get(nodeKey(p.type.span))!),
        ]),
        typeKey(ir.types.get(nodeKey(d.result.span))!),
        canon(d.expr),
      ]),
      key = hash(canonical),
      bucket = buckets.get(key) ?? [];
    bucket.push({ id: d.id, name: d.name, canonical, span: d.span });
    buckets.set(key, bucket);
  }
  const results: AnalysisResult[] = [];
  for (const [key, bucket] of buckets) {
    if (bucket.length < 2) continue;
    const first = bucket[0]!,
      copies = bucket.filter((d) => d.canonical === first.canonical);
    if (copies.length > 1)
      results.push(
        result(ir, "rules/" + key, "rule-copies", {
          outcome: "established",
          method: "structural",
          takes: [],
          diagnostics: [
            finding(
              "D001",
              `Independent alpha-equivalent rules: ${
                copies
                  .slice(0, 8)
                  .map((d) => d.name)
                  .join(", ") +
                (copies.length > 8 ? ` and ${copies.length - 8} more` : "")
              }`,
              first.span,
              "warning",
              copies.slice(1).map((d) => d.span),
            ),
          ],
          witnessOrDerivation: {
            definitions: copies.map((d) => d.id),
            normalisation:
              "parameter renaming only; resolved types/callees; evaluation order retained",
          },
        }),
      );
  }
  ir.measurements.ruleNodes = nodes;
  ir.measurements.ruleDefinitions = rules;
  ir.measurements.ruleHashBuckets = buckets.size;
  ir.measurements.rulePairComparisons = 0;
  return results;
}
