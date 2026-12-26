// SPDX-License-Identifier: MIT
import ts from "typescript";
import type { LibraryTarget } from "../../types.js";
import { toVirtual } from "./project.js";
import type { UnbuiltEntry } from "./workspace-entries.js";
import {
  importedTarget,
  libraryKey,
  packageUnit,
  storableName,
} from "./library.js";
import { aliasChain } from "./alias-chain.js";
import {
  rootDeclaration,
  bindingSpecifier,
  isCommonJsRequire,
  unwrap,
} from "./symbols.js";
import {
  type Extraction,
  type ExtractionState,
  insideWith,
  LIMIT,
  type Lookup,
  type Meaning,
  requiredProperty,
  syntax,
  type Targets,
} from "./extract-context.js";

/** A library unit (library.ts), as its readers return it. */
type Unit = NonNullable<ReturnType<typeof packageUnit>>;

/** Targets outside the checkout: installed packages, library units and unbuilt entries. */
export function outsideTargets(state: ExtractionState) {
  const ex = state as Extraction;
  const {
    checker,
    context,
    file,
    globals,
    importer,
    importerOf,
    incompleteConfig,
    program,
    propertyWrites,
    uncertainAt,
  } = state;

  const outsideUnits = new Map<
    ts.StringLiteralLike,
    ReturnType<typeof importer.importUnits>
  >();
  function missingUnits(
    specifier: ts.Expression | undefined,
    declared = false,
  ): readonly Unit[] {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return [];
    if (!declared && outsideUnits.has(specifier))
      return outsideUnits.get(specifier)!;
    const units = outsideRoutes(specifier, declared);
    if (!declared && !ex.limited) outsideUnits.set(specifier, units);
    return units;
  }

  function outsideRoutes(
    specifier: ts.StringLiteralLike,
    declared: boolean,
    includeInstalledWorkspaces = true,
  ): readonly Unit[] {
    const selection = ex.selectedSpecifier(specifier);
    if (!selection || (incompleteConfig && !selection.startsWith("node:")))
      return [];
    const reader = importerOf(specifier);
    const reason = includeInstalledWorkspaces
      ? ex.moduleReason(specifier)
      : ex.readModuleReason(specifier, false);
    if (reason === "external-package") {
      const routes = reader.importUnits(selection);
      return routes.some((unit) => reader.localPackage(unit)) ? [] : routes;
    }
    if (reason === undefined && globals.hasInstalledTypes) {
      // A mapped member or incomplete program may leave its owner open.
      // A literal binding still names the module when its routes agree.
      const installed = installedRoutes(specifier, selection);
      const written = reader.importUnits(selection);
      if (installed?.length === 1 && written.length === 1) {
        const actual = installed[0]!;
        const expected = written[0]!;
        if (
          actual.ecosystem === expected.ecosystem &&
          actual.unit === expected.unit
        )
          return [{ ...expected, ...(actual.pin && { pin: actual.pin }) }];
      }
    }
    if (declared && reason === undefined && declaredModuleFact(specifier))
      return reader.importUnits(selection);
    return [];
  }

  function importFact(
    specifier: ts.Expression | undefined,
    symbol?: string,
    declared = false,
  ): Targets | undefined {
    if (!specifier) return undefined;
    const units = missingUnits(specifier, declared);
    const targets = units.map((unit) => writtenLibrary(unit, symbol));
    return targets.length && targets.every((target) => target !== undefined)
      ? { targets: [], libraryFacts: targets, lexicalLibrary: true }
      : undefined;
  }

  function writtenLibrary(
    unit: NonNullable<ReturnType<typeof packageUnit>>,
    symbol?: string,
  ): LibraryTarget | undefined {
    const target = importedTarget(unit, symbol);
    if (
      !storableName(target.unit) ||
      (target.symbol !== undefined && !storableName(target.symbol))
    )
      return undefined;
    return target;
  }

  function installedNamespaceBinding(
    alias: ts.Symbol,
    declaration: ts.SourceFile,
  ): LibraryTarget | undefined {
    const binding = alias.declarations?.length === 1 && alias.declarations[0];
    if (!binding || !ts.isImportSpecifier(binding)) return undefined;
    const specifier = bindingSpecifier(alias);
    if (!specifier || !ts.isStringLiteralLike(specifier)) return undefined;
    const path = ex.specifierResolution(specifier).path;
    const entry = path && program.getSourceFile(toVirtual(path));
    const unit = entry && importer.installedUnit(entry);
    const selected = ex.selectedSpecifier(specifier);
    const written = selected && packageUnit(selected);
    if (
      !unit ||
      !written ||
      unit.unit !== written.unit ||
      unit !== importer.installedUnit(declaration)
    )
      return undefined;
    // tsc represents a named namespace export as its source file. The
    // selected package entry supplies the public name of that binding.
    return writtenLibrary(
      { ...unit, ...(written.subpath && { subpath: written.subpath }) },
      (binding.propertyName ?? binding.name).text,
    );
  }

  function declaredModuleFact(
    specifier: ts.Expression | undefined,
  ): Targets | undefined {
    if (
      !specifier ||
      !ts.isStringLiteralLike(specifier) ||
      incompleteConfig ||
      ex.limited
    )
      return undefined;
    if (context.anyFailed)
      return globals.hasInstalledTypes ? importFact(specifier) : undefined;
    const selection = ex.selectedSpecifier(specifier);
    const installed = selection && installedRoutes(specifier, selection);
    const declarations = checker.getSymbolAtLocation(specifier)?.declarations;
    if (
      !installed &&
      (!declarations?.length ||
        !declarations.every((declaration) =>
          importerOf(specifier).declarationUnit(declaration.getSourceFile()),
        ))
    )
      return undefined;
    if (installed) {
      const targets = new Map<string, LibraryTarget>();
      for (const unit of installed) {
        const target = writtenLibrary(unit);
        if (!target) return undefined;
        targets.set(libraryKey(target), target);
      }
      return {
        targets: [],
        libraryFacts: [...targets.values()],
        lexicalLibrary: true,
      };
    }
    const units = selection ? importerOf(specifier).importUnits(selection) : [];
    const targets = units.map((unit) => writtenLibrary(unit));
    return targets.length && targets.every((target) => target !== undefined)
      ? { targets: [], libraryFacts: targets }
      : undefined;
  }

  function installedRoutes(
    specifier: ts.StringLiteralLike,
    selection: string,
  ): Unit[] | undefined {
    if (!globals.hasInstalledTypes) return undefined;
    const resolved = ex.specifierResolution(specifier).path;
    const source = resolved && program.getSourceFile(toVirtual(resolved));
    if (source) {
      const unit = importerOf(specifier).installedUnit(source);
      // A module augmentation does not change which file the import opens.
      return unit ? [unit] : undefined;
    }
    const declarations = checker.getSymbolAtLocation(specifier)?.declarations;
    if (!declarations?.length) return undefined;
    const builtin = packageUnit(selection);
    const units = new Map<
      string,
      NonNullable<ReturnType<typeof packageUnit>>
    >();
    for (const declaration of declarations) {
      const installed = importerOf(specifier).installedUnit(
        declaration.getSourceFile(),
      );
      if (!installed) return undefined;
      const unit =
        installed.ecosystem === "node" && builtin?.ecosystem === "node"
          ? { ...builtin, ...(installed.pin && { pin: installed.pin }) }
          : installed;
      units.set(
        JSON.stringify([unit.ecosystem, unit.unit, unit.pin?.version]),
        unit,
      );
    }
    return [...units.values()];
  }

  /** The names that this file gives a value more than once: assigned to, or
   * declared twice in one function (the compiler keeps two symbols for two
   * `require`s). By name alone, whichever variable is meant. */
  let givenAgain: Set<string> | undefined;
  function namesGivenAgain(): Set<string> {
    const again = new Set<string>();
    const declared = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        const { text, parent } = node;
        if (syntax.getAssignmentTargetKind(node) || text === "eval")
          again.add(text);
        if (
          (ts.isVariableDeclaration(parent) ||
            ts.isBindingElement(parent) ||
            ts.isParameter(parent) ||
            ts.isFunctionDeclaration(parent)) &&
          parent.name === node
        ) {
          const within = ts.findAncestor(
            parent.parent,
            (at) => ts.isFunctionLike(at) || ts.isSourceFile(at),
          );
          const key = `${within?.pos} ${text}`;
          if (declared.has(key)) again.add(text);
          declared.add(key);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return again;
  }
  /** Whether a variable is what it was declared with wherever it is read: a
   * constant, or one of this file that nothing in it gives another value. */
  function keepsValue(list: ts.Node, variable: ts.Symbol): boolean {
    if (list.flags & ts.NodeFlags.Const) return true;
    if (!ts.isVariableDeclarationList(list) || list.getSourceFile() !== file)
      return false;
    givenAgain ??= namesGivenAgain();
    return !givenAgain.has(variable.name) && !givenAgain.has("eval");
  }

  /** Follow a lexical import or immutable bindings back to a literal loader. */
  function missingBinding(
    found: Lookup,
    meaning: Meaning,
    depth = 0,
    declared = false,
  ): LibraryTarget[] | undefined {
    if (depth >= 16 || (found.at && insideWith(found.at))) return undefined;
    const transparent = (expression: ts.Expression) => {
      while (
        ts.isParenthesizedExpression(expression) ||
        ts.isNonNullExpression(expression)
      )
        expression = expression.expression;
      return expression;
    };
    const requireSpecifier = (expression: ts.Expression | undefined) => {
      const call = expression && transparent(expression);
      if (
        !call ||
        !ts.isCallExpression(call) ||
        call.getSourceFile() !== file ||
        (!isCommonJsRequire(call) && !ex.requireForm(call)) ||
        uncertainAt.has(call.expression.getStart(file))
      )
        return undefined;
      return call.arguments[0];
    };
    let present = found.symbol;
    if (found.receiver) {
      if (
        found.name !== undefined &&
        present &&
        present !== LIMIT &&
        present.flags & ts.SymbolFlags.Alias &&
        !ex.memberWritten(found.receiver, found.name)
      ) {
        const selected = missingBinding(
          { ...found, receiver: undefined },
          meaning,
          depth + 1,
          declared,
        );
        if (selected) return selected;
      }
      const base = transparent(found.receiver);
      if (!ts.isIdentifier(base)) {
        const specifier = requireSpecifier(base);
        return importFact(specifier, found.name, declared)?.libraryFacts;
      }
      present = ex.symbolOf(base);
      if (
        present &&
        present !== LIMIT &&
        present.declarations?.length !== 1 &&
        propertyWrites.length
      )
        present = ex.memberBinding(base);
    }
    if (!present || present === LIMIT) return undefined;
    const chain =
      present.flags & ts.SymbolFlags.Alias
        ? aliasChain(checker, present)
        : [present];
    for (const binding of chain) {
      if (binding.declarations?.length !== 1) continue;
      const declaration = binding.declarations[0]!;
      let specifier: ts.Expression | undefined;
      let exported: string | undefined;
      let moduleObject = false;
      if (
        binding.flags & ts.SymbolFlags.Alias &&
        !ts.isVariableDeclaration(declaration) &&
        !ts.isBindingElement(declaration)
      ) {
        if ((meaning === "value" && !found.typeQuery) || meaning === "call") {
          const clause = ts.findAncestor(declaration, ts.isImportClause);
          if (
            clause?.isTypeOnly ||
            ts.findAncestor(declaration, ts.isExportDeclaration)?.isTypeOnly ||
            ((ts.isImportSpecifier(declaration) ||
              ts.isExportSpecifier(declaration) ||
              ts.isImportEqualsDeclaration(declaration)) &&
              declaration.isTypeOnly)
          )
            return undefined;
        }
        specifier = bindingSpecifier(binding);
        if (
          ts.isImportSpecifier(declaration) ||
          ts.isExportSpecifier(declaration)
        )
          exported = (declaration.propertyName ?? declaration.name).text;
        else if (ts.isImportClause(declaration)) exported = "default";
        else if (
          ts.isNamespaceImport(declaration) ||
          ts.isNamespaceExport(declaration) ||
          ts.isImportEqualsDeclaration(declaration)
        )
          moduleObject = true;
        else continue;
      } else if (
        ts.isVariableDeclaration(declaration) &&
        !declaration.type &&
        keepsValue(declaration.parent, binding)
      ) {
        specifier = requireSpecifier(declaration.initializer);
        moduleObject = true;
        const value =
          declaration.initializer && transparent(declaration.initializer);
        if (value && ts.isIdentifier(value)) {
          const target = missingBinding(
            {
              ...found,
              symbol: found.receiver ? undefined : ex.symbolOf(value),
              receiver: found.receiver ? value : undefined,
            },
            meaning,
            depth + 1,
            declared,
          );
          if (target) return target;
        }
        if (!specifier && value && ts.isPropertyAccessExpression(value)) {
          specifier = requireSpecifier(value.expression);
          exported = value.name.text;
          moduleObject = false;
        }
      } else if (ts.isBindingElement(declaration)) {
        const owner = rootDeclaration(declaration);
        if (!owner || !keepsValue(owner.parent, binding)) continue;
        let hasDefault = false;
        for (
          let element: ts.Node = declaration;
          ts.isBindingElement(element);
          element = element.parent.parent
        )
          hasDefault ||= element.initializer !== undefined;
        if (hasDefault) continue;
        specifier = requireSpecifier(owner.initializer);
        if (
          owner === declaration.parent.parent &&
          ts.isObjectBindingPattern(declaration.parent)
        )
          exported = requiredProperty(declaration);
      }
      const units = missingUnits(specifier, declared);
      if (!units.length || !specifier) continue;
      // Node's ESM wrapper exposes the CommonJS export object as the default.
      // For an arbitrary imported value the selected member has no proven name.
      const member =
        found.receiver &&
        found.name !== undefined &&
        !ex.memberWritten(found.receiver, found.name)
          ? found.name
          : undefined;
      let selected = found.symbol;
      const installedFallback =
        globals.hasInstalledTypes && ex.moduleReason(specifier) === undefined;
      if (
        installedFallback &&
        selected &&
        selected.flags & ts.SymbolFlags.Alias
      )
        selected = checker.getAliasedSymbol(selected);
      const mayName =
        !installedFallback ||
        selected?.declarations?.some((declaration) =>
          importer.installedUnit(declaration.getSourceFile()),
        );
      const targets = units.map((unit) =>
        writtenLibrary(
          unit,
          !mayName
            ? undefined
            : found.receiver
              ? moduleObject ||
                (unit.ecosystem === "node" && exported === "default")
                ? member
                : undefined
              : exported,
        ),
      );
      if (targets.every((target) => target !== undefined)) return targets;
    }
    return undefined;
  }
  /**
   * Under a config whose `extends` chain could not be captured, module
   * resolution and every checker answer reached through an import may differ.
   * Kept definite only: targets in this file, reached without an import step,
   * through no receiver or a receiver that is `this`/`super` or a class, enum,
   * namespace or function declared in this file.
   */
  function stableReceiver(expression: ts.Expression): boolean {
    const value = unwrap(expression);
    if (
      value.kind === ts.SyntaxKind.ThisKeyword ||
      value.kind === ts.SyntaxKind.SuperKeyword
    )
      return true;
    if (!ts.isIdentifier(value)) return false;
    const symbol = checker.getSymbolAtLocation(value);
    return (
      !!symbol &&
      !(symbol.flags & ts.SymbolFlags.Alias) &&
      !!symbol.declarations?.length &&
      symbol.declarations.every(
        (declaration) =>
          declaration.getSourceFile() === file &&
          (ts.isClassDeclaration(declaration) ||
            ts.isEnumDeclaration(declaration) ||
            ts.isModuleDeclaration(declaration) ||
            ts.isFunctionDeclaration(declaration)),
      )
    );
  }
  /** Follow the receiver's own binding before considering file reachability.
   * An independent import can load the member's declaring file without
   * supplying the receiver type at this use. */
  function receiverEntry(receiver: ts.Expression): UnbuiltEntry | undefined {
    const seen = new Set<ts.Symbol>();
    let value: ts.Node = receiver;
    while (true) {
      if (
        ts.isPropertyAccessExpression(value) ||
        ts.isElementAccessExpression(value) ||
        ts.isCallExpression(value) ||
        ts.isNewExpression(value) ||
        ts.isParenthesizedExpression(value) ||
        ts.isNonNullExpression(value) ||
        ts.isAwaitExpression(value)
      ) {
        value = value.expression;
        continue;
      }
      if (!ts.isIdentifier(value)) return;
      const symbol = ex.symbolOf(value);
      if (!symbol || symbol === LIMIT || seen.has(symbol)) return;
      seen.add(symbol);
      for (const alias of aliasChain(checker, symbol)) {
        const specifier = bindingSpecifier(alias);
        if (specifier && ts.isStringLiteralLike(specifier)) {
          const entry = context.unbuilt?.forSpecifier(specifier);
          if (entry) return entry;
        }
      }
      const declaration = symbol.valueDeclaration;
      if (
        !declaration ||
        !ts.isVariableDeclaration(declaration) ||
        declaration.type ||
        !declaration.initializer
      )
        return;
      // Its type is that of what it was declared with, whatever it gets later.
      value = declaration.initializer;
    }
  }
  return {
    missingUnits,
    outsideRoutes,
    importFact,
    installedNamespaceBinding,
    declaredModuleFact,
    missingBinding,
    stableReceiver,
    receiverEntry,
  };
}
