// SPDX-License-Identifier: MIT
import type { ValueShape } from "../../src/studio/shapes";
import type { SymbolView } from "../../src/studio/protocol";
import { object } from "./app-helpers";

type Source = "automatic" | "supplied" | "missing";

function combined(parts: Source[]): Source {
  if (parts.includes("missing")) return "missing";
  return parts.includes("supplied") ? "supplied" : "automatic";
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
    return Array.isArray(values) && values.length ? "supplied" : "missing";
  }
  switch (shape.kind) {
    case "bool":
    case "unit":
    case "resource":
      return "automatic";
    case "nat":
    case "list":
      // The engine can construct one list of fresh resources per length.
      if (shape.kind === "list" && shape.item.kind !== "resource")
        return "missing";
      return bound !== undefined && BigInt(bound) <= 1000n
        ? "automatic"
        : "missing";
    case "tagged":
      return combined(
        shape.variants.map((v) =>
          v.payload
            ? domainSource(
                domains,
                path + "." + v.tag,
                v.payload,
                v.inheritsBound ? bound : undefined,
                fieldBounds,
              )
            : "automatic",
        ),
      );
    case "record":
      return combined(
        shape.fields.map((f) => {
          const field = path + "." + f.name;
          return domainSource(
            domains,
            field,
            f.shape,
            fieldBounds?.[field],
            fieldBounds,
          );
        }),
      );
    default:
      return "missing";
  }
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
  raw: string,
): string[] {
  let scope: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(raw);
    if (!object(value)) return ["Scope must be an object."];
    scope = value;
  } catch {
    return ["Scope is not valid JSON."];
  }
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
    const domains = scope[group];
    const values = object(domains) ? domains[name] : undefined;
    if (Array.isArray(values) && values.length === 0)
      problems.push(`Choose at least one example for ${name}.`);
    else if (
      domainSource(
        domains,
        name,
        shape,
        bound,
        group === "inputs" ? entry.callable?.fieldBounds : undefined,
      ) === "missing"
    )
      problems.push(
        `Choose examples for ${name}; ${shape.label} needs an explicit finite set.`,
      );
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
