// SPDX-License-Identifier: MIT
import { object } from "../shared/guards.js";
import { identity } from "../shared/identity-values.js";
import { relativeSource } from "../editing/interface-search.js";
import type { AgentWorkspace } from "./workspace.js";
import type { AnalysisResult } from "../reporting/report.js";
import type { ProjectIR } from "../semantic/core.js";
import * as studio from "../studio/service.js";
export function agentSource(root: string, value: string): string {
  return value === root ? "." : relativeSource(root, value);
}

/** Accept a reported ID only when it belongs to the current analysis. */
export function trialEntry(root: string, ir: ProjectIR, entry: string): string {
  if (!entry.includes("#")) return entry;
  return (
    ir.declarations.find(
      (d) => d.kind === "flow" && agentSource(root, d.id) === entry,
    )?.id ?? entry
  );
}

export function sourceExamples(witness: unknown): readonly unknown[] {
  return witness &&
    typeof witness === "object" &&
    "kind" in witness &&
    typeof witness.kind === "string" &&
    /^source-.*-counterexamples$/.test(witness.kind) &&
    "examples" in witness &&
    Array.isArray(witness.examples)
    ? witness.examples
    : [];
}

export function replayOutput(root: string, example: unknown) {
  if (!example || typeof example !== "object") return example;
  const value = example as Record<string, unknown>;
  return {
    ...value,
    entry:
      typeof value.entry === "string"
        ? agentSource(root, value.entry)
        : value.entry,
    call: interfaceOutput(root, { span: value.call }).span,
    condition: interfaceOutput(root, { span: value.condition }).span,
  };
}

/** Translate one location without descending into arguments or event values. */
export function withLocation(
  root: string,
  item: unknown,
  key: "span" | "precondition",
) {
  if (!item || typeof item !== "object" || !(key in item)) return item;
  const location = (item as Record<string, unknown>)[key];
  return { ...item, [key]: interfaceOutput(root, { span: location }).span };
}

/** What is said of a declaration: its ID and its place. */
function named(root: string, item: unknown) {
  const one = withLocation(root, item, "span");
  return object(one) && typeof one.of === "string"
    ? { ...one, of: agentSource(root, one.of) }
    : one;
}

/** Translate provenance only. Modelled values and authored text stay exact. */
export function propertyOutput(root: string, result: AnalysisResult) {
  const witness = result.witnessOrDerivation;
  let translated = witness;
  let diagnostics = result.diagnostics;
  if (witness && typeof witness === "object" && !Array.isArray(witness)) {
    const data = witness as Record<string, unknown>;
    if (
      result.analysisKind === "rule-copies" &&
      Array.isArray(data.definitions)
    )
      translated = {
        ...data,
        definitions: data.definitions.map((id: unknown) =>
          typeof id === "string" ? agentSource(root, id) : id,
        ),
      };
    if (result.analysisKind === "cost")
      translated = {
        ...data,
        ...Object.fromEntries(
          ["parts", "counted"].flatMap((key) =>
            Array.isArray(data[key])
              ? [[key, data[key].map((one: unknown) => named(root, one))]]
              : [],
          ),
        ),
      };
    const examples = sourceExamples(data);
    if (examples.length)
      translated = {
        ...data,
        examples: examples.map((example) => replayOutput(root, example)),
      };
    if (
      data.kind === "candidate-call-arguments" &&
      Array.isArray(data.candidates)
    )
      translated = {
        ...data,
        candidates: data.candidates.map((candidate: unknown) =>
          withLocation(root, candidate, "precondition"),
        ),
      };
    // read_run pages event lists and findings, translating spans as it goes.
    if (
      result.analysisKind === "behaviour" &&
      Array.isArray(data.eventCoverage)
    ) {
      const { eventCoverage, ...rest } = data;
      diagnostics = diagnostics.filter((d) => d.code !== "B019");
      translated = {
        ...rest,
        eventCoverageCount: eventCoverage.length,
        neverEnabledCount: result.diagnostics.length - diagnostics.length,
      };
    } else if (
      result.analysisKind === "behaviour" &&
      Array.isArray(data.sampledEvents)
    ) {
      const { sampledEvents, ...rest } = data;
      translated = { ...rest, sampledEventCount: sampledEvents.length };
    } else if (Array.isArray(data.events))
      translated = {
        ...data,
        events: data.events.map((event: unknown) =>
          withLocation(root, event, "span"),
        ),
      };
  }
  return {
    ...result,
    propertyId: agentSource(root, result.propertyId),
    ...(result.takes && {
      takes: result.takes.map((one) => named(root, one)),
    }),
    ...(result.open && { open: result.open.map((one) => named(root, one)) }),
    diagnostics: diagnostics.map((d) => interfaceOutput(root, { ...d })),
    witnessOrDerivation: translated,
  };
}
export async function resolveSymbolId(
  workspace: AgentWorkspace,
  value: string,
): Promise<string> {
  const split = value.lastIndexOf("#");
  if (split < 1 || !/^\w+$/.test(value.slice(split + 1)))
    throw Error(`Use a symbol ID such as file${identity.extension}#component`);
  return (
    (await studio.path(workspace.access, value.slice(0, split), "buffer")) +
    value.slice(split)
  );
}
/** Only interface identity/location fields are translated; source text is untouched. */
export function interfaceOutput(
  root: string,
  value: Record<string, unknown>,
): Record<string, unknown> {
  const visit = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(visit);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          (key === "symbolId" || key === "file") && typeof item === "string"
            ? agentSource(root, item)
            : visit(item),
        ]),
      );
    return value;
  };
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      (key === "symbolId" || key === "file") && typeof item === "string"
        ? agentSource(root, item)
        : visit(item),
    ]),
  );
}
export async function interfaceInput(
  workspace: AgentWorkspace,
  value: unknown,
): Promise<unknown> {
  let nodes = 0;
  const visit = async (value: unknown, depth: number): Promise<unknown> => {
    if (++nodes > 10000 || depth > 25)
      throw Error("Interface edit is too deeply nested or large");
    if (Array.isArray(value)) {
      const result = [];
      for (const item of value) result.push(await visit(item, depth + 1));
      return result;
    }
    if (value && typeof value === "object") {
      const result: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value))
        result[key] =
          key === "symbolId" && typeof item === "string"
            ? await resolveSymbolId(workspace, item)
            : await visit(item, depth + 1);
      return result;
    }
    return value;
  };
  return visit(value, 0);
}
