// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";
import { runtimeHashbang } from "./global-types.js";
import { MINIFIED } from "./minified.js";
import { walkedFile } from "./symbols-walk.js";
import { isStackLimit } from "./nesting-limit.js";
import { docBlockAbove, docAtStart } from "../../doc-comment.js";
import type {
  Diagnostic,
  Json,
  ParseResult,
  SymbolDraft,
} from "../../types.js";
import { fromVirtual, LIB_ROOT } from "./project.js";
import { bundledLibraryUnit, libraryReader, packageUnit } from "./library.js";
import { restoreNames } from "./rename.js";
import { isCommonJsRequire, keyOf, unwrap } from "./symbols.js";
import {
  CheckerLimit,
  type Extraction,
  extractionState,
  insideWith,
  invalid,
  NODE_NAMES,
  programNodeEvidence,
  REFERENCE_PATHS,
  type RenameContext,
  syntax,
  type Targets,
} from "./extract-context.js";
import { targetResolution } from "./extract-targets.js";
import { unitConflictReaders } from "./extract-conflicts.js";
import { checkedResolution } from "./extract-checked.js";
import { failedFileCauses } from "./extract-causes.js";
import { outsideTargets } from "./extract-outside.js";
import { moduleLinks } from "./extract-modules.js";
import { nameLookups } from "./extract-lookup.js";
import { callLinks } from "./extract-calls.js";
import { nodeVisitor } from "./extract-visit.js";
import { handedFacts } from "./handed-extract.js";
import { openWritesOf } from "./open-writes.js";
import { typescriptTokens } from "./token-stream.js";
import { addTokenHashes } from "../../token-fingerprint.js";
import { valueReferences } from "./extract-values.js";
import { objectImplements } from "./extract-implements.js";

export {
  CheckerLimit,
  type RenameContext,
  type TargetFact,
} from "./extract-context.js";

export function extractFile(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  program: ts.Program,
  captured: ReadonlySet<string>,
  diagnostics: Diagnostic[],
  data: { [key: string]: Json },
  incompleteConfig: boolean,
  context: RenameContext,
  library: ReturnType<typeof libraryReader>,
): ParseResult {
  const ex = extractionState(
    file,
    checker,
    program,
    captured,
    incompleteConfig,
    context,
    library,
  ) as Extraction;
  // Each part reads the others through `ex` when called, so every part is
  // added before the file is visited.
  Object.assign(ex, targetResolution(ex));
  Object.assign(ex, unitConflictReaders(ex));
  Object.assign(ex, checkedResolution(ex));
  Object.assign(ex, failedFileCauses(ex));
  Object.assign(ex, outsideTargets(ex));
  Object.assign(ex, moduleLinks(ex));
  Object.assign(ex, nameLookups(ex));
  Object.assign(ex, callLinks(ex));
  Object.assign(ex, valueReferences(ex));
  Object.assign(ex, objectImplements(ex));
  Object.assign(ex, nodeVisitor(ex));
  const {
    globals,
    importerOf,
    links,
    moduleKey,
    outsideRoutes,
    readModuleReason,
    requireForm,
    selectedSpecifier,
    symbols,
    visit,
  } = ex;

  if (
    !globals.hasNode &&
    !globals.expectsNode &&
    !incompleteConfig &&
    !context.anyFailed
  ) {
    const probe = (
      source: ts.SourceFile,
      node: ts.Node,
      read: () => boolean,
    ) => {
      const key = `node-probe:${source.fileName}:${node.kind}@${node.getStart(source)}`;
      if (context.skip.has(key)) return false;
      try {
        return read();
      } catch (error) {
        if (isStackLimit(error)) throw new CheckerLimit(key);
        throw error;
      }
    };
    // program-reader: node-evidence (scoped-readers.ts PROGRAM_READERS)
    let expected = programNodeEvidence.get(program);
    if (expected === undefined) {
      const sources = program.getSourceFiles().filter((source) => {
        const path = fromVirtual(source.fileName);
        return path !== undefined && captured.has(path);
      });
      const declared = sources.some((source) =>
        library.expectsNode(fromVirtual(source.fileName)!),
      );
      // A missing package declaration can reference node, even if its importer
      // is a different file or the compiler's ambient type list excludes node.
      expected =
        (declared && globals.missingPackageTypes) ||
        sources.some((source) => {
          if (runtimeHashbang(source.text) === "node") return true;
          const commonJs = importerOf(source).commonJs;
          const unbound = (name: ts.Identifier) =>
            probe(source, name, () => {
              if (insideWith(name)) return false;
              const symbol = checker.getSymbolAtLocation(name);
              // The JS checker synthesizes a declaration-less CommonJS require.
              return (
                !symbol ||
                (name.text === "require" && !symbol.declarations?.length)
              );
            });
          const visit = (node: ts.Node): true | undefined => {
            let specifier: ts.Expression | undefined;
            if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
              specifier = node.moduleSpecifier;
            else if (
              ts.isImportEqualsDeclaration(node) &&
              ts.isExternalModuleReference(node.moduleReference)
            )
              specifier = node.moduleReference.expression;
            else if (
              ts.isImportTypeNode(node) &&
              ts.isLiteralTypeNode(node.argument)
            )
              specifier = node.argument.literal;
            else if (ts.isCallExpression(node)) {
              const callee = unwrap(node.expression);
              if (
                commonJs &&
                node.arguments.length &&
                ts.isIdentifier(callee) &&
                callee.text === "require" &&
                unbound(callee)
              )
                return true;
              if (
                isDynamicImportCallee(callee) ||
                ((isCommonJsRequire(node) || requireForm(node, source)) &&
                  !insideWith(node))
              )
                specifier = node.arguments[0];
            } else if (
              ts.isIdentifier(node) &&
              NODE_NAMES.has(node.text) &&
              syntax.isInExpressionContext(node) &&
              !(
                ts.isPropertyAccessExpression(node.parent) &&
                node.parent.name === node
              ) &&
              unbound(node)
            )
              return true;
            if (specifier && ts.isStringLiteralLike(specifier)) {
              const selection = selectedSpecifier(specifier);
              const unit = selection && packageUnit(selection);
              if (
                unit &&
                probe(source, specifier, () => {
                  // A missing dependency can still bring Node types once its
                  // workspace is built. Keep that possibility in C-11's probe.
                  if (unit.ecosystem === "node") {
                    const units = outsideRoutes(specifier, true, false);
                    if (units.length === 1 && units[0]!.ecosystem === "node")
                      return true;
                  }
                  return (
                    declared &&
                    readModuleReason(specifier, false) === "external-package"
                  );
                })
              )
                return true;
            }
            return ts.forEachChild(node, visit);
          };
          return ts.forEachChild(source, visit) === true;
        });
      programNodeEvidence.set(program, expected);
    }
    ex.missingNode ||= expected;
  }
  visit(file, moduleKey);

  // Triple-slash directives name a captured file or a declaration unit.
  const directives: [ts.FileReference, string][] = [
    ...file.referencedFiles.map(
      (item) => [item, "path"] as [ts.FileReference, string],
    ),
    ...file.typeReferenceDirectives.map(
      (item) => [item, "types"] as [ts.FileReference, string],
    ),
    ...file.libReferenceDirectives.map(
      (item) => [item, "lib"] as [ts.FileReference, string],
    ),
  ];
  for (const [reference, kind] of directives.sort(
    (a, b) => a[0].pos - b[0].pos,
  )) {
    let found: Targets = {
      targets: [],
      reason: kind === "lib" ? "external" : "external-package",
    };
    if (kind === "path") {
      const base = posix.normalize(
        posix.join(posix.dirname(file.fileName), reference.fileName),
      );
      const target = [base, `${base}.ts`, `${base}.d.ts`, `${base}.tsx`]
        .map((name) => program.getSourceFile(name))
        .find((source) => source && captured.has(source.fileName.slice(1)));
      // A referenced file that exists but failed is broken, not missing.
      const failedTarget = [base, `${base}.ts`, `${base}.d.ts`, `${base}.tsx`]
        .map((name) => name.slice(1))
        .find(
          (path) =>
            captured.has(path) && context.moduleKind(path) === "invalid",
        );
      found = target
        ? { targets: [{ file: target.fileName.slice(1), key: keyOf(target) }] }
        : REFERENCE_PATHS && failedTarget !== undefined
          ? invalid([failedTarget], "reference to the failed file")
          : { targets: [], reason: "missing-module" };
    } else if (!incompleteConfig && !context.anyFailed && kind === "lib") {
      const name = `lib.${reference.fileName.toLowerCase()}.d.ts`;
      if (program.getSourceFile(`${LIB_ROOT}/${name}`))
        found = {
          targets: [],
          libraryFacts: [
            { ...bundledLibraryUnit(name), evidence: "reference-directive" },
          ],
        };
    }
    links.push({
      sourceKey: moduleKey,
      kind: "imports",
      targetName: reference.fileName || "(empty reference)",
      range: { start: reference.pos, end: reference.end },
      data: {
        reference: kind,
        ...(found.targets.length
          ? { targets: found.targets.map((target) => ({ ...target })) }
          : {}),
        ...(found.libraryFacts?.length
          ? {
              libraryFacts: found.libraryFacts.map((target) => ({ ...target })),
            }
          : {}),
        ...(found.reason ? { reason: found.reason } : {}),
        ...(found.cause?.length
          ? { cause: { file: found.cause[0]!, via: found.via! } }
          : {}),
      },
    });
  }

  for (const diagnostic of program.getSyntacticDiagnostics(file)) {
    const start = diagnostic.start ?? 0;
    diagnostics.push({
      message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
      range: {
        start,
        end: Math.min(file.text.length, start + (diagnostic.length ?? 0)),
      },
    });
  }
  if (ex.limitHit && !ex.types.any())
    diagnostics.push({
      message:
        "The TypeScript checker exhausted its stack on some lookups; those links are unresolved (compiler-limit)",
    });
  // Facts of a renamed file report the original names (see rename.ts).
  // Keys already do: they are made from restored names (setKeyNames), so
  // they agree across programs, whose fresh names differ.
  if (context.renamed) {
    const fresh = context.fresh;
    for (const symbol of symbols) {
      symbol.name = restoreNames(symbol.name, fresh);
      symbol.identity = restoreNames(symbol.identity, fresh);
    }
    for (const item of links)
      item.targetName = restoreNames(item.targetName, fresh);
    for (const diagnostic of diagnostics)
      diagnostic.message = restoreNames(diagnostic.message, fresh);
  }

  const restore = (note: string) =>
    context.renamed ? restoreNames(note, context.fresh) : note;
  addTokenHashes(typescriptTokens(file, restore), symbols);
  addNotes(symbols, file.text, restore);
  Object.assign(data, handedFacts(ex), openWritesOf(ex));
  // What the checker says after it depends on what it was asked before.
  if (ex.types.any()) {
    data.endlessTypes = true;
    diagnostics.push({
      message:
        "The TypeScript compiler gave up on some types of this file: they have no end, or nearly (TS2589). Calls and members that need more of them can be unresolved (compiler-limit)",
    });
  }
  return {
    status: diagnostics.length ? "partial" : "clean",
    diagnostics: walkedFile(file).leavesOut
      ? [...diagnostics, { message: MINIFIED, leftOut: true }]
      : diagnostics,
    symbols,
    links,
    data,
  };
}

/** TSDoc and JSDoc: a `/** *\/` block above a declaration, past single-line decorators. */
const TS_DOC = { block: "/**", skip: /^@[\w.$]+(?:\(.*\))?$/ };
/**
 * Each declaration's doc comment as `data.doc`, and the file's leading `//`
 * comment (after a hashbang or licence tag) on the symbol spanning the file.
 */
function addNotes(
  symbols: SymbolDraft[],
  text: string,
  restore: (note: string) => string,
): void {
  // A comment stands above the line. Thousands can be declared in one line of
  // a minified file: where it begins is looked for once.
  let from = 0,
    to = -1;
  const lineOf = (start: number) => {
    if (start < from || start > to) {
      from = text.lastIndexOf("\n", start - 1) + 1;
      const end = text.indexOf("\n", start);
      to = end < 0 ? text.length : end;
    }
    return from;
  };
  for (const symbol of symbols) {
    const data = symbol.data as { [key: string]: Json } | undefined;
    if (data?.scoped) continue;
    if (symbol.range.start === 0 && symbol.range.end >= text.length) {
      const doc = docAtStart(
        text,
        "//",
        /^(?:#!|\/\/ SPDX-License-Identifier:)/,
      );
      if (doc) symbol.data = { ...data, doc: restore(doc) };
      continue;
    }
    const found = docBlockAbove(text, lineOf(symbol.range.start), TS_DOC);
    if (found)
      symbol.data = { ...data, doc: restore(found.doc), docLines: found.lines };
  }
}
