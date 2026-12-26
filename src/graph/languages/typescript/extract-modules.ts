// SPDX-License-Identifier: MIT
import ts from "typescript";
import { withoutExtensionAssumption } from "./import-extension.js";
import { NAMED_BY_COMPILER } from "../../target-lists.js";
import type { Json, LibraryTarget } from "../../types.js";
import { assumptionReader } from "./assumption-reach.js";
import { assume } from "./analysis-results.js";
import { fromVirtual, matchesPathAlias, relativeSpecifier } from "./project.js";
import { packageUnit } from "./library.js";
import { MODULE_KEY } from "./symbols.js";
import {
  CAPTURED,
  type Extraction,
  type ExtractionState,
  insideWith,
  invalid,
  type Targets,
} from "./extract-context.js";

export const clip = (text: string) => {
  const flat = text
    .replace(/\s*(\??\.)\s*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > 120 ? flat.slice(0, 117) + "..." : flat;
};

/**
 * A link's targets ordered by their own names. The compiler lists a union's
 * members in the order it first created them, which depends on what it was
 * asked before; an edited file analysed alone must list them alike.
 */
function inOrder<T>(targets: readonly T[], name: (target: T) => string): T[] {
  return targets
    .map((target) => ({ target, name: name(target) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ target }) => target);
}

/** Links for module specifiers and how each specifier resolves. */
export function moduleLinks(state: ExtractionState) {
  const ex = state as Extraction;
  const {
    captured,
    checker,
    context,
    incompleteConfig,
    links,
    path,
    program,
    range,
  } = state;

  const rests = assumptionReader(state);
  function link(
    sourceKey: string,
    kind: string,
    targetName: string,
    at: ts.Node,
    found: Targets,
    extra: { [key: string]: Json } = {},
  ): void {
    if (
      !found.reason &&
      found.declarations?.some((declaration) =>
        context.unbuilt?.isStripped(path, declaration, found.viaSpecifier),
      )
    )
      found = { targets: [], reason: "workspace-build-output-missing" };
    // An unresolved bare name that a failed file of this program declares:
    // that file is why there is no answer (a global, a `declare global`,
    // a namespace). A member name through a receiver never is.
    if (
      !found.targets.length &&
      !found.receiver &&
      (found.reason === "no-symbol" ||
        (found.reason === "external" && found.noAnswer)) &&
      ts.isIdentifier(at) &&
      !ex.receiverOf(at)
    ) {
      const unread = context.failedNames.get(at.text);
      if (unread)
        found = invalid(unread, `name ${at.text} declared in the failed file`);
    }
    // A library answer whose root name only the library declares: a failed
    // file of this program that declares the same global name could shadow
    // it or merge with it, so the answer depends on that file.
    if (context.anyFailed && !found.reason && found.libraryFacts?.length) {
      let root: ts.Node = found.receiver ?? at;
      while (
        ts.isPropertyAccessExpression(root) ||
        ts.isElementAccessExpression(root) ||
        ts.isCallExpression(root) ||
        ts.isParenthesizedExpression(root) ||
        ts.isNonNullExpression(root)
      )
        root = root.expression;
      const name = ts.isIdentifier(root) ? root : undefined;
      const unread =
        name &&
        !checker
          .getSymbolAtLocation(name)
          ?.declarations?.some((declaration) => {
            const file = fromVirtual(declaration.getSourceFile().fileName);
            return file !== undefined && captured.has(file);
          }) &&
        context.failedNames.get(name.text);
      if (unread)
        found = invalid(
          unread,
          `name ${name.text} declared in the failed file`,
        );
    }
    const facts: { [key: string]: Json } = { ...extra };
    let reason = found.reason;
    // Inside a `with` body every name may be a property of the object.
    if (
      !found.targets.length &&
      (reason === "no-symbol" || reason === "external") &&
      insideWith(at)
    )
      reason = "dynamic-scope";
    if (
      incompleteConfig &&
      !found.lexicalLibrary &&
      reason !== "invalid-code" &&
      (kind === "imports" ||
        kind === "exports" ||
        found.viaAlias ||
        found.targets.some((target) => target.file !== path) ||
        (found.receiver !== undefined && !ex.stableReceiver(found.receiver)) ||
        (reason !== undefined && reason !== "local"))
    ) {
      if (reason) facts.reasonWithoutConfig = reason;
      reason = "incomplete-config";
    }
    if (!reason && found.targets.length && rests.withheld(kind, at, found))
      reason = "incomplete-config";
    if (reason === "invalid-code") {
      // Failed: nothing that names a likely answer, only the broken file.
      const cause = found.cause ?? [];
      if (!cause.length)
        throw Error("An invalid-code link must name its cause");
      facts.cause = {
        ...(cause.length === 1 ? { file: cause[0]! } : { files: [...cause] }),
        ...(found.via ? { via: found.via } : {}),
      };
    } else if (found.targets.length)
      facts.targets = inOrder(
        found.targets,
        ({ file, key }) => `${file}\0${key}`,
      ).map((target) => ({ ...target }));
    const inLibraryOrder = (libraries: LibraryTarget[]) =>
      inOrder(libraries, ({ ecosystem, unit, symbol = "", evidence }) =>
        [ecosystem, unit, symbol, evidence].join("\0"),
      );
    if (found.possibleLibraries && reason && NAMED_BY_COMPILER.has(reason))
      facts.possibleLibraries = inLibraryOrder(found.possibleLibraries).map(
        ({ evidence: _evidence, ...target }) => {
          void _evidence;
          return { ...target, reason: reason! };
        },
      );
    if (found.libraryFacts?.length && !reason) {
      if (insideWith(at)) reason = "dynamic-scope";
      else {
        facts.libraryFacts = inLibraryOrder(found.libraryFacts).map(
          (target) => ({ ...target }),
        );
        if (found.mergedGlobal) facts.mergedGlobal = true;
      }
    }
    if (reason) facts.reason = reason;
    if (
      !reason &&
      context.unbuilt?.hasEntries &&
      (found.targets.length || found.libraryFacts?.length)
    ) {
      const binding =
        found.unbuiltEntry ??
        (found.receiver && ex.receiverEntry(found.receiver));
      const first = found.targets[0];
      const reachable = first && context.unbuilt.forTarget(path, first.file);
      const entry =
        binding ??
        (reachable &&
        found.targets.every(
          (target) =>
            context.unbuilt?.forTarget(path, target.file) === reachable,
        )
          ? reachable
          : undefined);
      if (entry) facts.unbuiltEntry = { ...entry };
    }
    // Without an answer, only a value the compiler takes from the loader
    // rests on one.
    if (
      reason
        ? reason === "untyped-require"
        : found.targets.length || found.libraryFacts?.length
    )
      assume(
        facts,
        ...rests.labels(kind, at, found),
        ...(found.libraryFacts?.length ? context.assumedOutside : []),
      );
    if (found.competingTypes) facts.competingTypes = [...found.competingTypes];
    links.push({
      sourceKey,
      kind,
      targetName: clip(targetName) || "(expression)",
      range: range(at),
      data: facts,
    });
  }
  const paths = Object.keys(program.getCompilerOptions().paths ?? {});
  const selectedSpecifiers = new Map<
    ts.StringLiteralLike,
    string | undefined
  >();
  function selectedSpecifier(
    specifier: ts.StringLiteralLike,
  ): string | undefined {
    if (!context.hasDenoImports) return specifier.text;
    if (!selectedSpecifiers.has(specifier))
      selectedSpecifiers.set(
        specifier,
        context.selectSpecifier(
          specifier.text,
          fromVirtual(specifier.getSourceFile().fileName) ?? path,
          specifier,
        ),
      );
    return selectedSpecifiers.get(specifier);
  }
  function unverifiedSpecifier(specifier: ts.StringLiteralLike): boolean {
    const selection = selectedSpecifier(specifier);
    return selection === undefined || /^https?:/i.test(selection);
  }
  const specifierResolutions = new Map<
    ts.StringLiteralLike,
    {
      path: string | undefined;
      lookups: readonly string[];
      withoutExtension: boolean;
      reason?: "directory-import-not-allowed-in-esm";
    }
  >();
  function specifierResolution(specifier: ts.StringLiteralLike): {
    path: string | undefined;
    lookups: readonly string[];
    /** Its extension is not written, which the project's settings refuse. */
    withoutExtension: boolean;
    reason?: "directory-import-not-allowed-in-esm";
  } {
    const previous = specifierResolutions.get(specifier);
    if (previous) return previous;
    // Reuse the compiler's result in the actual import/require mode. The
    // snapshot-only fallback is for forms the compiler did not resolve at all.
    const resolution = (
      program as ts.Program & {
        getResolvedModuleFromModuleSpecifier(
          specifier: ts.StringLiteralLike,
          source: ts.SourceFile,
        ):
          | (ts.ResolvedModuleWithFailedLookupLocations & {
              failedLookupLocations?: readonly string[];
            })
          | undefined;
      }
    ).getResolvedModuleFromModuleSpecifier(
      specifier,
      specifier.getSourceFile(),
    );
    const module = resolution?.resolvedModule;
    const resolved = module?.resolvedFileName;
    const selected = selectedSpecifier(specifier);
    const fallback =
      selected !== undefined &&
      !resolved &&
      (!resolution || relativeSpecifier(selected))
        ? context.resolveModule(specifier)
        : undefined;
    const result = {
      path: resolved
        ? fromVirtual(program.getSourceFile(resolved)?.fileName ?? resolved)
        : fallback?.path,
      lookups: resolution?.failedLookupLocations ?? [],
      withoutExtension: module
        ? "withoutExtension" in module
        : !!fallback?.withoutExtension,
      ...(fallback?.reason && { reason: fallback.reason }),
    };
    specifierResolutions.set(specifier, result);
    return result;
  }
  /** Why a module specifier does not resolve, or undefined when it does. */
  const moduleReasons = new Map<ts.StringLiteralLike, string>();
  function moduleReason(specifier: ts.Expression): string | undefined {
    if (!ts.isStringLiteralLike(specifier)) return "computed-specifier";
    if (ex.limited) return "compiler-limit";
    let reason = moduleReasons.get(specifier);
    if (reason === undefined) {
      reason = readModuleReason(specifier) ?? "";
      moduleReasons.set(specifier, reason);
    }
    return reason || undefined;
  }
  function readModuleReason(
    specifier: ts.StringLiteralLike,
    includeInstalledWorkspaces = true,
  ): string | undefined {
    const text = selectedSpecifier(specifier);
    if (text === undefined || /^https?:/i.test(text))
      return "deno-import-unverified";
    if (checker.getSymbolAtLocation(specifier)) return undefined;
    // A captured file the compiler did not type here (a script, or a require
    // form the compiler does not recognise): the edge to that file is known.
    const { path: resolved, lookups, reason } = specifierResolution(specifier);
    if (resolved !== undefined && captured.has(resolved)) return CAPTURED;
    if (reason) return reason;
    if (relativeSpecifier(text) || text.startsWith("/"))
      return "missing-module";
    const aliased =
      text.startsWith("#") ||
      (text === specifier.text && matchesPathAlias(text, paths));
    const importer = fromVirtual(specifier.getSourceFile().fileName) ?? path;
    if (aliased) return "unresolved-alias";
    const workspace = context.workspaceReason(
      text,
      importer,
      lookups,
      includeInstalledWorkspaces,
    );
    if (workspace) return workspace;
    if (!context.workspaceBoundaryKnown(importer)) {
      const unit = packageUnit(text);
      if (unit && unit.ecosystem !== "node")
        return "workspace-manifest-unreadable";
    }
    return "external-package";
  }
  function moduleLink(
    owner: string,
    specifier: ts.StringLiteralLike,
    extra: { [key: string]: Json },
  ): void {
    const selection = ex.limited ? undefined : specifierResolution(specifier);
    // An entry edge identifies the file selected by module resolution. A
    // merged declaration symbol may include augmentations in other files.
    const file =
      selection?.path && captured.has(selection.path)
        ? selection.path
        : undefined;
    const reason = file ? undefined : moduleReason(specifier);
    const kind = file ? context.moduleKind(file) : undefined;
    const found: Targets = file
      ? kind === "invalid"
        ? // A file that cannot be read has failed: no target, its file the cause.
          invalid([file], "import of the failed file")
        : {
            targets: [{ file, key: MODULE_KEY }],
            // A target whose analysis failed has no facts to link to.
            ...(kind === "unavailable" ? { reason: "target-unavailable" } : {}),
          }
      : reason
        ? (ex.importFact(specifier) ?? { targets: [], reason })
        : (ex.declaredModuleFact(specifier) ??
          ex.targetsOf(checker.getSymbolAtLocation(specifier), "any"));
    // A target file whose analysis failed has no facts to link to.
    const reached = found.targets[0]?.file;
    const final: Targets =
      !found.reason &&
      reached !== undefined &&
      context.moduleKind(reached) === "unavailable"
        ? { ...found, reason: "target-unavailable" }
        : found;
    const unbuiltEntry = context.unbuilt?.forSpecifier(specifier);
    link(
      owner,
      "imports",
      specifier.text,
      specifier,
      unbuiltEntry ? { ...final, unbuiltEntry } : final,
      {
        specifier: specifier.text,
        ...(selection?.withoutExtension && {
          assumes: [withoutExtensionAssumption],
        }),
        // `notAModule` means one thing: the target file has no imports/exports.
        ...(file && context.moduleKind(file) === "script"
          ? { notAModule: true }
          : {}),
        ...extra,
      },
    );
  }
  return {
    link,
    selectedSpecifier,
    unverifiedSpecifier,
    specifierResolution,
    moduleReason,
    readModuleReason,
    moduleLink,
  };
}
