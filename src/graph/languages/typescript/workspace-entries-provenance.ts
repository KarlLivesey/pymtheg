// SPDX-License-Identifier: MIT
import ts from "typescript";
import { compare } from "../../identity.js";
import type { UnbuiltEntry } from "./workspace-entries.js";

const declaration = /\.d\.(?:ts|mts|cts)$/;

/** Trace provenance on the resolutions used by this checker. A transitive
 * target gets a note only if every captured route to it uses an unbuilt entry. */
export function entryProvenance(
  program: ts.Program,
  notes: ReadonlyMap<ts.ResolvedModuleFull, UnbuiltEntry> | undefined,
  captured: ReadonlySet<string>,
) {
  const compiler = program as ts.Program & {
    // program-reader: module-resolution (scoped-readers.ts PROGRAM_READERS)
    forEachResolvedModule(
      callback: (
        resolution: ts.ResolvedModuleWithFailedLookupLocations,
        name: string,
        mode: ts.ResolutionMode,
        from: string,
      ) => void,
    ): void;
    getResolvedModuleFromModuleSpecifier(
      literal: ts.StringLiteralLike,
    ): ts.ResolvedModuleWithFailedLookupLocations | undefined;
    forEachResolvedProjectReference(
      callback: (ref: ts.ResolvedProjectReference) => void,
    ): void;
    getRedirectFromOutput(
      path: string,
    ): { resolvedRef: ts.ResolvedProjectReference } | undefined;
    realpath?(path: string): string;
  };
  let stripReferences = [...(notes?.values() ?? [])].some(
    ({ stripInternal }) => stripInternal,
  );
  compiler.forEachResolvedProjectReference(({ commandLine }) => {
    if (commandLine.options.stripInternal) stripReferences = true;
  });
  if (!notes?.size && !stripReferences) return undefined;
  function strips(resolved: ts.ResolvedModuleFull, file: string) {
    if (notes?.get(resolved)?.stripInternal) return true;
    const output = resolved.resolvedFileName;
    if (!stripReferences || !declaration.test(output) || file === output)
      return false;
    const ref =
      compiler.getRedirectFromOutput(output) ??
      compiler.getRedirectFromOutput(compiler.realpath?.(output) ?? output);
    return ref?.resolvedRef.commandLine.options.stripInternal === true;
  }
  const incoming = new Map<
    string,
    { from: string; entry?: UnbuiltEntry; stripped: boolean }[]
  >();
  const outgoing = new Map<string, string[]>();
  const reachable = new Set<string>();
  // program-reader: module-resolution (scoped-readers.ts PROGRAM_READERS)
  compiler.forEachResolvedModule(
    ({ resolvedModule: resolved }, _name, _mode, from) => {
      const file =
        resolved && program.getSourceFile(resolved.resolvedFileName)?.fileName;
      if (
        !file ||
        !resolved ||
        !captured.has(file.slice(1)) ||
        !captured.has(from.slice(1))
      )
        return;
      const to = file.slice(1);
      const origin = from.slice(1);
      const note = notes?.get(resolved);
      const entry = note?.source === to ? note : undefined;
      const before = incoming.get(to) ?? [];
      before.push({
        from: origin,
        ...(entry && { entry }),
        stripped: strips(resolved, file),
      });
      incoming.set(to, before);
      const after = outgoing.get(origin) ?? [];
      after.push(to);
      outgoing.set(origin, after);
      if (entry) reachable.add(to);
    },
  );
  // Of two entries that lead to a file equally far, the one named does not
  // follow the order in which the program loaded its files.
  for (const edges of incoming.values())
    edges.sort((a, b) => compare(a.from, b.from));
  for (const file of reachable)
    for (const child of outgoing.get(file) ?? []) reachable.add(child);
  const byTarget = new Map<string, Map<string, UnbuiltEntry>>();
  const strippedByTarget = new Map<string, Set<string>>();
  const internal = ts as typeof ts & {
    isInternalDeclaration(node: ts.Node, file: ts.SourceFile): boolean;
  };
  const internalNodes = new WeakMap<ts.Node, boolean>();
  const hasInternal = new WeakMap<ts.SourceFile, boolean>();
  function marked(node: ts.Node, file: ts.SourceFile): boolean {
    if (ts.isSourceFile(node)) return false;
    const cached = internalNodes.get(node);
    if (cached !== undefined) return cached;
    const hidden =
      internal.isInternalDeclaration(node, file) || marked(node.parent, file);
    internalNodes.set(node, hidden);
    return hidden;
  }
  return {
    hasEntries: reachable.size > 0,
    forSpecifier(literal: ts.StringLiteralLike) {
      const resolved =
        compiler.getResolvedModuleFromModuleSpecifier(literal)?.resolvedModule;
      const note = resolved && notes?.get(resolved);
      return note &&
        program.getSourceFile(resolved.resolvedFileName)?.fileName ===
          "/" + note.source
        ? note
        : undefined;
    },
    isStripped(from: string, node: ts.Node, specifier?: ts.StringLiteralLike) {
      if (!stripReferences || ts.isSourceFile(node)) return false;
      const file = node.getSourceFile();
      const target = file.fileName.slice(1);
      if (from === target) return false;
      let annotated = hasInternal.get(file);
      if (annotated === undefined) {
        annotated = file.text.includes("@internal");
        hasInternal.set(file, annotated);
      }
      if (!annotated || !marked(node, file)) return false;
      const resolved =
        specifier &&
        compiler.getResolvedModuleFromModuleSpecifier(specifier)
          ?.resolvedModule;
      if (resolved) {
        const source = program.getSourceFile(
          resolved.resolvedFileName,
        )?.fileName;
        if (source) {
          if (strips(resolved, source)) return true;
          if (source === file.fileName) return false;
          from = source.slice(1);
        }
      }
      let stripped = strippedByTarget.get(target);
      if (!stripped) {
        stripped = new Set();
        const ordinary = new Set([target]);
        const pending = [{ file: target, stripped: false }];
        for (const step of pending) {
          for (const edge of incoming.get(step.file) ?? []) {
            const viaStrip = step.stripped || edge.stripped;
            const seen = viaStrip ? stripped : ordinary;
            if (seen.has(edge.from)) continue;
            seen.add(edge.from);
            pending.push({ file: edge.from, stripped: viaStrip });
          }
        }
        strippedByTarget.set(target, stripped);
      }
      return stripped.has(from);
    },
    forTarget(from: string, target: string) {
      if (from === target || !reachable.has(target)) return undefined;
      let evidence = byTarget.get(target);
      if (!evidence) {
        evidence = new Map();
        const ordinary = new Set([target]);
        const pending: { from: string; entry?: UnbuiltEntry }[] = [
          { from: target },
        ];
        for (const step of pending) {
          for (const previous of incoming.get(step.from) ?? []) {
            const entry = step.entry ?? previous.entry;
            if (entry) {
              if (evidence.has(previous.from)) continue;
              evidence.set(previous.from, entry);
              pending.push({ from: previous.from, entry });
            } else if (!ordinary.has(previous.from)) {
              ordinary.add(previous.from);
              pending.push(previous);
            }
          }
        }
        for (const file of ordinary) evidence.delete(file);
        byTarget.set(target, evidence);
      }
      return evidence.get(from);
    },
  };
}
