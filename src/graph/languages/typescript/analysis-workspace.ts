// SPDX-License-Identifier: MIT
// Unbuilt workspace entries (C-25, C-46): the files that can see an assumed
// entry, and the links whose answers rest on one.
import { posix } from "node:path";
import ts from "typescript";
import type {
  Json,
  LibraryTarget,
  LinkDraft,
  ParseResult,
} from "../../types.js";
import { unbuiltEntryAssumption } from "./entry-build.js";
import type { TargetFact } from "./extract.js";
import { fromVirtual } from "./project.js";
import { assume, outcomeOf, siteOf } from "./analysis-results.js";

/** Every assumption an unbuilt workspace entry can rest on (C-25). */
export const unbuiltAssumptions = new Set([unbuiltEntryAssumption]);

/**
 * The checkout files that can see an assumed workspace entry (C-25, C-46):
 * the entries' sources and every file that imports one of them, directly
 * or through other files (an import or a `/// <reference path>`), by the
 * program's module resolution. Undefined (every file) when one of them
 * declares globals or augments a module, which reaches files that do not
 * import it. Files the route brings into the program by any other way are
 * caught by comparing the program without the route (`declaringFiles`).
 */
export function assumedDependents(
  program: ts.Program,
  entries: ReadonlyMap<ts.ResolvedModuleFull, { assumed?: true }>,
): Set<string> | undefined {
  const seeds = new Set<string>();
  for (const [resolved, entry] of entries)
    if (entry.assumed) seeds.add(resolved.resolvedFileName);
  return dependentFiles(program, seeds, false);
}

/**
 * The checkout files of `program` that can see the files `seeds` (program
 * file names): the seeds themselves and every file that imports one of
 * them, directly or through other files (an import, an import type, a
 * `require` or `import()` the compiler collects, a module declaration's
 * name, or a `/// <reference path>`), by the program's module resolution.
 * A module augmentation reaches the files that can see the module it
 * augments: with `augmentations`, that module is followed as a seed;
 * without, the answer is undefined. Undefined when one of them declares
 * globals or is a script, which reaches files that do not import it.
 */
export function dependentFiles(
  program: ts.Program,
  seeds: ReadonlySet<string>,
  augmentations: boolean,
): Set<string> | undefined {
  const checker = program.getTypeChecker();
  const importers = new Map<string, Set<string>>();
  const edge = (from: ts.SourceFile, to: ts.SourceFile | undefined) => {
    if (!to || to === from) return;
    const list = importers.get(to.fileName) ?? new Set();
    list.add(from.fileName);
    importers.set(to.fileName, list);
  };
  const moduleSource = (name: ts.StringLiteralLike) =>
    checker.getSymbolAtLocation(name)?.declarations?.find(ts.isSourceFile);
  // program-reader: assumed-workspace-entry (scoped-readers.ts PROGRAM_READERS)
  for (const file of program.getSourceFiles()) {
    const imports =
      (file as ts.SourceFile & { imports?: readonly ts.StringLiteralLike[] })
        .imports ?? [];
    for (const specifier of imports) edge(file, moduleSource(specifier));
    if (ts.isExternalModule(file))
      for (const statement of file.statements)
        if (
          ts.isModuleDeclaration(statement) &&
          ts.isStringLiteral(statement.name)
        )
          edge(file, moduleSource(statement.name));
    for (const reference of file.referencedFiles)
      edge(
        file,
        program.getSourceFile(
          posix.resolve(posix.dirname(file.fileName), reference.fileName),
        ),
      );
  }
  const reached = new Set(seeds);
  const queue = [...seeds];
  while (queue.length) {
    const file = queue.pop()!;
    const source = program.getSourceFile(file);
    const next = [...(importers.get(file) ?? [])];
    if (augmentations && source && declaresGlobalsOtherwise(source))
      return undefined;
    if (source && declaresBeyondItself(source)) {
      const augmented = augmentations
        ? augmentedModules(source, moduleSource)
        : undefined;
      if (!augmented) return undefined;
      next.push(...augmented);
    }
    for (const other of next)
      if (!reached.has(other)) {
        reached.add(other);
        queue.push(other);
      }
  }
  return new Set(
    [...reached]
      .map((file) => fromVirtual(file))
      .filter((path): path is string => path !== undefined),
  );
}

/** A script, or a module that augments another or declares globals. */
function declaresBeyondItself(source: ts.SourceFile): boolean {
  return (
    !ts.isExternalModule(source) ||
    source.statements.some(
      (statement) =>
        ts.isModuleDeclaration(statement) &&
        (ts.isStringLiteral(statement.name) ||
          !!(statement.flags & ts.NodeFlags.GlobalAugmentation)),
    )
  );
}

/** JavaScript's global property assignments as `declaresGlobalsOtherwise` reads them. */
const GLOBAL_OBJECTS = new Set(["globalThis", "window", "self", "global"]);

/**
 * A module whose declarations reach files that do not import it other than
 * by `declaresBeyondItself`: a UMD global (`export as namespace`), seen
 * without an import, or an assignment to a property of the global object
 * (`globalThis.x = …`), which declares a global in JavaScript.
 */
export function declaresGlobalsOtherwise(source: ts.SourceFile): boolean {
  if (source.statements.some(ts.isNamespaceExportDeclaration)) return true;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      (ts.isPropertyAccessExpression(node.left) ||
        ts.isElementAccessExpression(node.left)) &&
      ts.isIdentifier(node.left.expression) &&
      GLOBAL_OBJECTS.has(node.left.expression.text)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * The files of the modules a module augments, or undefined when it is a
 * script, declares globals, or augments a module with no source file.
 */
function augmentedModules(
  source: ts.SourceFile,
  moduleSource: (name: ts.StringLiteralLike) => ts.SourceFile | undefined,
): string[] | undefined {
  if (!ts.isExternalModule(source)) return undefined;
  const files: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isModuleDeclaration(statement)) continue;
    if (statement.flags & ts.NodeFlags.GlobalAugmentation) return undefined;
    if (!ts.isStringLiteral(statement.name)) continue;
    const augmented = moduleSource(statement.name);
    if (!augmented) return undefined;
    files.push(augmented.fileName);
  }
  return files;
}

/** The files of `program` that declare beyond themselves (by name). */
export function declaringFiles(program: ts.Program): Set<string> {
  return new Set(
    // program-reader: assumed-workspace-entry (scoped-readers.ts PROGRAM_READERS)
    program
      .getSourceFiles()
      .filter(declaresBeyondItself)
      .map((source) => source.fileName),
  );
}

/**
 * The result with the receiver walks of its extraction without the assumed
 * route added (C-41; receiver-arms-walk.ts): those walks read files too, so
 * a scoped re-index of one of them is declined as for the routed program's
 * walks (analysis-scoped.ts walkMayRead).
 */
export function withPlainReads(
  result: ParseResult,
  plain: ParseResult,
): ParseResult {
  type Reads = { receiverWalk?: true; receiverReads?: string[] };
  const own = (result.data ?? {}) as { [key: string]: Json } & Reads;
  const other = (plain.data ?? {}) as Reads;
  if (plain === result || !other.receiverWalk) return result;
  const reads = [
    ...new Set([...(own.receiverReads ?? []), ...(other.receiverReads ?? [])]),
  ].sort();
  return {
    ...result,
    data: { ...own, receiverWalk: true, receiverReads: reads },
  };
}

/** A projected source can change even unrelated compiler answers, through
 * ambient declarations or receiver types. Keep existing answers and mark
 * new answers, including ones whose target lies beyond the entry package. */
export function withWorkspaceAssumptions(
  projected: ParseResult,
  plain: ParseResult,
): ParseResult {
  if (plain.status === "failed" || projected.status === "failed") return plain;
  const key = (link: LinkDraft) =>
    JSON.stringify([link.sourceKey, siteOf(link), link.targetName]);
  const existing = new Map(plain.links.map((link) => [key(link), link]));
  return {
    ...projected,
    links: projected.links.map((link) => {
      if (link.kind === "contains") return link;
      const previous = existing.get(key(link));
      const data = { ...((link.data ?? {}) as { [key: string]: Json }) };
      const entry = data.unbuiltEntry as
        | { assumed?: true; proof?: string }
        | undefined;
      const changed = !previous || outcomeOf(previous) !== outcomeOf(link);
      const before = previous?.data as
        | {
            reason?: string;
            targets?: TargetFact[];
            libraryFacts?: LibraryTarget[];
          }
        | undefined;
      if (previous && before?.reason === "invalid-code") return previous;
      if (
        previous &&
        before &&
        !before.reason &&
        (before.targets?.length || before.libraryFacts?.length) &&
        (changed || entry?.assumed)
      )
        return previous;
      // The same outcome with library facts that differ elsewhere (Puppeteer's
      // `mime`: the same version at another install location, reached from
      // the routed source): the facts without the route stand (C-46 review 6).
      if (
        previous &&
        !changed &&
        !entry?.assumed &&
        JSON.stringify(before?.libraryFacts ?? null) !==
          JSON.stringify(data.libraryFacts ?? null)
      )
        return previous;
      if (changed || entry?.assumed) {
        if (!entry?.assumed) {
          if (previous) return previous;
          delete data.targets;
          delete data.libraryFacts;
          delete data.mergedGlobal;
          data.reason = "workspace-build-output-missing";
          return { ...link, data };
        }
        assume(data, unbuiltEntryAssumption);
        return { ...link, data };
      }
      return link;
    }),
  };
}
