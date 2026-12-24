// SPDX-License-Identifier: MIT
import ts from "typescript";
import { aliasChain } from "./alias-chain.js";
import { failedDependence } from "./failed-dependence.js";
import { mergedOverloads } from "./merged-overloads.js";
import { bindingSpecifier } from "./symbols.js";
import {
  CAPTURED,
  type Extraction,
  type ExtractionState,
} from "./extract-context.js";

/** A binding's reason when its module is a captured file the compiler did not type. */
export const KIND_REASON = {
  module: "untyped-require",
  script: "not-a-module",
  invalid: "invalid-code",
  unavailable: "target-unavailable",
} as const;

/** What each program's links rest on in its failed files. */
// program-reader: failed-files (scoped-readers.ts PROGRAM_READERS)
const dependences = new WeakMap<
  ts.TypeChecker,
  ReturnType<typeof failedDependence>
>();

/** Which values rest on an overload chosen by an order nobody wrote. */
// program-reader: merged-overloads (scoped-readers.ts PROGRAM_READERS)
const unorderedReaders = new WeakMap<
  ts.TypeChecker,
  ReturnType<typeof mergedOverloads>
>();

/** Which failed files a usage depends on, and the reasons of its module. */
export function failedFileCauses(state: ExtractionState) {
  const ex = state as Extraction;
  const { captured, checker, context, globals, program } = state;

  let known = dependences.get(checker);
  if (!known) {
    known = failedDependence({
      checker,
      program,
      captured,
      resolveModule: (specifier) => ex.specifierResolution(specifier).path,
      invalid: (path) => context.moduleKind(path) === "invalid",
      unread: context.unread,
      names: context.failedNames,
      merges: context.failedMerges,
      bound: new Map(),
    });
    dependences.set(checker, known);
  }
  let unordered = unorderedReaders.get(checker);
  if (!unordered)
    unorderedReaders.set(checker, (unordered = mergedOverloads(checker)));
  /** The module reason of a member's receiver root, if that root is an unresolved binding. */
  function receiverReason(receiver: ts.Expression): string | undefined {
    const root = ex.rootOf(receiver);
    const symbol = root && ex.symbolOf(root);
    return symbol && symbol.flags & ts.SymbolFlags.Alias
      ? bindingReason(symbol)
      : undefined;
  }
  function bindingReason(symbol: ts.Symbol): string | undefined {
    const specifier = bindingSpecifier(symbol);
    const reason = specifier && bindingModuleReason(specifier);
    if (reason || !globals.hasInstalledTypes) return reason;
    for (const step of aliasChain(checker, symbol).slice(1)) {
      const reexport = bindingSpecifier(step);
      const missing = reexport && bindingModuleReason(reexport);
      if (
        missing === "workspace-entry-unavailable" ||
        missing === "workspace-entry-source-not-stated" ||
        missing === "workspace-build-config-unreadable" ||
        missing === "workspace-build-output-missing"
      )
        return missing;
    }
    return undefined;
  }
  /** A binding's reason from its module: a captured file the compiler did not type. */
  function bindingModuleReason(specifier: ts.Expression): string | undefined {
    const reason = ex.moduleReason(specifier);
    if (reason !== CAPTURED) return reason;
    const file = ex.specifierResolution(
      specifier as ts.StringLiteralLike,
    ).path!;
    return KIND_REASON[context.moduleKind(file)];
  }
  return {
    ...known,
    ...unordered,
    receiverReason,
    bindingReason,
    bindingModuleReason,
  };
}
