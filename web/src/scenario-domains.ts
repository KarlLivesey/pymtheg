// SPDX-License-Identifier: MIT
import type { ValueShape } from "../../src/studio/shapes";
import type { SymbolView } from "../../src/studio/protocol";
import { integerDomain } from "../../src/behaviour/integer-domain";
import { parseFlowScope } from "../../src/behaviour/flow-scope";
import { machineScope } from "../../src/shared/config";
import { parseIntegerJson } from "../../src/shared/integer-json";
import { object } from "./app-helpers";

export function scopeDraft(text: string): Record<string, unknown> | string {
  try {
    const scope = parseIntegerJson(text);
    return object(scope) ? scope : "Scope must be an object.";
  } catch (error) {
    return error instanceof Error && !(error instanceof SyntaxError)
      ? error.message
      : "Scope is not valid JSON.";
  }
}

export function readScope(
  scope: ReturnType<typeof scopeDraft>,
  entry: SymbolView | undefined,
) {
  if (typeof scope === "string") throw Error(scope);
  if (entry?.kind === "machine" && entry.machineDomains)
    machineScope(scope, entry.machineDomains);
  if (entry?.kind === "flow") {
    const parsed = parseFlowScope(scope);
    if (typeof parsed === "string") throw Error(parsed);
  }
  return scope;
}

type Source = "automatic" | "supplied" | { problem: string };

function combined(parts: Source[]): Source {
  for (const part of parts) if (typeof part === "object") return part;
  return parts.includes("supplied") ? "supplied" : "automatic";
}

/** Only records and tagged payloads have independently selectable domains. */
export function nestedDomains(
  path: string,
  shape: ValueShape,
  bound?: string,
  fieldBounds?: Record<string, string>,
) {
  if (shape.kind === "record")
    return shape.fields.map((field) => {
      const name = path + "." + field.name;
      return { name, shape: field.shape, bound: fieldBounds?.[name] };
    });
  if (shape.kind === "tagged")
    return shape.variants.flatMap((variant) =>
      variant.payload
        ? [
            {
              name: path + "." + variant.tag,
              shape: variant.payload,
              bound: variant.inheritsBound ? bound : undefined,
            },
          ]
        : [],
    );
  return [];
}

// Check availability only. The engine checks values and reports unused paths.
// A whole example set takes precedence over individual fields or payloads.
export function domainSource(
  domains: unknown,
  path: string,
  shape: ValueShape,
  bound?: string,
  fieldBounds?: Record<string, string>,
): Source {
  if (object(domains) && Object.hasOwn(domains, path)) {
    const values = domains[path];
    if (!Array.isArray(values))
      return { problem: `Use an array of examples for ${path}.` };
    return values.length
      ? "supplied"
      : { problem: `Choose at least one example for ${path}.` };
  }
  switch (shape.kind) {
    case "bool":
    case "unit":
    case "resource":
      return "automatic";
    case "nat":
    case "int":
      if (
        integerDomain(shape.kind === "nat" ? "Nat" : "Int", shape.range, bound)
      )
        return "automatic";
      break;
    case "list":
      // The engine can construct one list of fresh resources per length.
      if (shape.item.kind !== "resource") break;
      if (bound !== undefined && BigInt(bound) <= 1000n) return "automatic";
      break;
    case "tagged":
    case "record":
      return combined(
        nestedDomains(path, shape, bound, fieldBounds).map((part) =>
          domainSource(domains, part.name, part.shape, part.bound, fieldBounds),
        ),
      );
  }
  return { problem: `Choose examples for ${path} (${shape.label}).` };
}

function overlappingExamples(domains: unknown) {
  if (!object(domains)) return;
  // Sort with the separator so a whole path sits immediately before its
  // descendants, even if another name starts with the same letters.
  const paths = Object.keys(domains)
    .map((key) => key + ".")
    .sort();
  for (let i = 1; i < paths.length; i++) {
    const parent = paths[i - 1]!,
      child = paths[i]!;
    if (child.startsWith(parent))
      return { whole: parent.slice(0, -1), nested: child.slice(0, -1) };
  }
}

export function scopeProblems(
  entry: SymbolView | undefined,
  operations: SymbolView[],
  scope: Record<string, unknown>,
): string[] {
  if (!entry?.callable) return [];
  const problems: string[] = [];
  for (const group of ["inputs", "results"]) {
    const conflict = overlappingExamples(scope[group]);
    if (conflict)
      problems.push(
        `In ${group}, choose either whole examples for ${conflict.whole} or nested examples such as ${conflict.nested}. Remove one set in Advanced scope JSON.`,
      );
  }
  const check = (
    group: "inputs" | "results",
    name: string,
    shape: ValueShape,
    bound?: string,
  ) => {
    const source = domainSource(
      scope[group],
      name,
      shape,
      bound,
      group === "inputs" ? entry.callable?.fieldBounds : undefined,
    );
    if (typeof source === "object") problems.push(source.problem);
  };
  entry.callable.parameters.forEach((p) =>
    check("inputs", p.name, p.shape, p.bound),
  );
  operations.forEach((op) => {
    if (op.callable && !op.callable.protocol)
      check("results", op.name, op.callable.result, op.callable.resultBound);
  });
  return problems;
}
