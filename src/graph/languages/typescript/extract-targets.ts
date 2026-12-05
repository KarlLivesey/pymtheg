// SPDX-License-Identifier: MIT
import ts from "typescript";
import {
  competingTestNames,
  isTestFramework,
  isTestGlobal,
  nodeGlobalCall,
  testGlobalTargets,
  testSetupFramework,
} from "./global-types.js";
import type { LibraryTarget } from "../../types.js";
import { fromVirtual, LIB_ROOT, toVirtual } from "./project.js";
import { packageUnit } from "./library.js";
import { propertyWriteKeys } from "./object-producers.js";
import { bindingSpecifier, unwrap } from "./symbols.js";
import {
  type Extraction,
  type ExtractionState,
  insideWith,
  invalid,
  LIMIT,
  type Lookup,
  type Meaning,
  syntax,
  type Targets,
} from "./extract-context.js";

// program-reader: test-setups (scoped-readers.ts PROGRAM_READERS)
export const programTestSetups = new WeakMap<
  ts.Program,
  { units: ReadonlySet<string>; competitors: ReadonlySet<string> }
>();

/** Checker answers to link targets: local mutation, taint gates and environment globals. */
export function targetResolution(state: ExtractionState) {
  const ex = state as Extraction;
  const {
    checker,
    context,
    file,
    globals,
    importer,
    incompleteConfig,
    path,
    program,
    propertyWrites,
    scopedNames,
  } = state;

  let writtenMembers: Map<ts.Symbol, Set<string | undefined>> | undefined;
  function memberBinding(identifier: ts.Identifier): ts.Symbol | undefined {
    let symbol = checker.getSymbolAtLocation(identifier);
    // Explicit const aliases in this file can name the same module object.
    for (let depth = 0; symbol && depth < 16; depth++) {
      const declaration = symbol.valueDeclaration;
      if (
        !declaration ||
        declaration.getSourceFile() !== file ||
        !ts.isVariableDeclaration(declaration) ||
        !(declaration.parent.flags & ts.NodeFlags.Const) ||
        !declaration.initializer
      )
        break;
      const value = unwrap(declaration.initializer);
      if (!ts.isIdentifier(value)) break;
      const next = checker.getSymbolAtLocation(value);
      if (!next || next === symbol) break;
      symbol = next;
    }
    return symbol;
  }
  function memberWritten(receiver: ts.Expression, member: string): boolean {
    if (!propertyWrites.length) return false;
    const value = unwrap(receiver);
    if (!ts.isIdentifier(value)) return false;
    if (!writtenMembers) {
      const byBinding = new Map<ts.Symbol, Set<string | undefined>>();
      for (const write of propertyWrites)
        for (const expression of write.receivers) {
          const binding = unwrap(expression);
          if (!ts.isIdentifier(binding)) continue;
          const symbol = memberBinding(binding);
          if (!symbol) continue;
          let members = byBinding.get(symbol);
          if (!members) {
            members = new Set();
            byBinding.set(symbol, members);
          }
          for (const key of propertyWriteKeys(write)) members.add(key);
        }
      writtenMembers = byBinding;
    }
    const symbol = memberBinding(value);
    const keys = symbol && writtenMembers.get(symbol);
    return !!keys && (keys.has(member) || keys.has(undefined));
  }
  let mutations: { writes: Set<ts.Symbol>; eval: boolean } | undefined;
  function localMutations(): { writes: Set<ts.Symbol>; eval: boolean } {
    if (mutations) return mutations;
    const result = { writes: new Set<ts.Symbol>(), eval: false };
    const visitWrite = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        if (node.text === "eval") {
          let outer: ts.Node = node;
          while (ts.isParenthesizedExpression(outer.parent))
            outer = outer.parent;
          if (
            ts.isCallExpression(outer.parent) &&
            outer.parent.expression === outer
          )
            result.eval = true;
        }
        if (
          scopedNames.has(node.text) &&
          syntax.getAssignmentTargetKind(node)
        ) {
          const symbol = ts.isShorthandPropertyAssignment(node.parent)
            ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : checker.getSymbolAtLocation(node);
          if (symbol) result.writes.add(symbol);
        }
      }
      ts.forEachChild(node, visitWrite);
    };
    visitWrite(file);
    mutations = result;
    return result;
  }

  function provenLocalCall(
    declaration: ts.Declaration,
    symbol: ts.Symbol,
  ): boolean {
    if (declaration.getSourceFile() !== file) return false;
    const name = symbol.getName();
    const outer = checker.resolveName(
      name,
      file,
      ts.SymbolFlags.Alias | ts.SymbolFlags.Value,
      true,
    );
    if (outer && outer !== symbol && bindingSpecifier(outer)) return false;
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.parent.flags & ts.NodeFlags.Const
    )
      return true;
    const { writes, eval: mayEval } = localMutations();
    return !writes.has(symbol) && !mayEval;
  }
  function targetsOf(
    query: Lookup | ts.Symbol | undefined,
    meaning: Meaning,
  ): Targets {
    if (ex.limited) {
      ex.limitHit = true;
      return { targets: [], reason: "compiler-limit" };
    }
    return resolveTargets(query, meaning);
  }
  /**
   * T2, the one consumer of taint (taint.ts), before any checker answer is
   * accepted: a name whose binding resolves into a failed file fails; a
   * member reached through a tainted receiver (its symbols, its type, the
   * names along its chain) fails unless the answer is an own member of the
   * receiver's own declarations.
   */
  function resolveTargets(
    query: Lookup | ts.Symbol | undefined,
    meaning: Meaning,
  ): Targets {
    if (
      query === LIMIT ||
      (query && !("flags" in query) && query.symbol === LIMIT)
    )
      return { targets: [], reason: "compiler-limit" };
    const found: Lookup =
      query && "flags" in query ? { symbol: query } : (query ?? {});
    const taint = ex.currentTaint();
    const named = found.symbol && ex.namedCauses(taint, found.symbol);
    if (named) return invalid(named.causes, named.via, found.receiver);
    let result = ex.resolveChecked(found, meaning);
    if (
      !result.targets.length &&
      !result.libraryFacts?.length &&
      (result.noAnswer ||
        result.reason === "no-symbol" ||
        (result.reason === "external" &&
          (found.receiver !== undefined ||
            (result.viaAlias &&
              context.anyFailed &&
              globals.hasInstalledTypes))) ||
        result.reason === "external-package" ||
        result.reason === "any-receiver" ||
        result.reason === "untyped-require" ||
        result.reason === "local")
    ) {
      const fact = ex.missingBinding(found, meaning);
      if (fact)
        result = {
          targets: [],
          libraryFacts: fact,
          lexicalLibrary: true,
          receiver: found.receiver,
        };
      else if (!incompleteConfig && !context.anyFailed) {
        if (found.receiver) {
          const imported = typedReceiverUnit(found);
          if (imported)
            result = {
              targets: [],
              receiver: found.receiver,
              libraryFacts: imported,
            };
        } else if (meaning === "call" && result.reason === "local") {
          const alias = selectedMemberAlias(found);
          if (alias) result = alias;
        }
      }
    }
    const ambient = ambientGlobal(found, result, meaning);
    if (ambient) return ambient;
    const outside = result.libraryFacts?.[0];
    if (
      !result.lexicalLibrary &&
      !result.targets.length &&
      result.libraryFacts?.length === 1 &&
      (outside?.ecosystem === "npm" || outside?.ecosystem === "node")
    ) {
      const alternatives = ex.missingBinding(found, meaning, 0, true);
      if (alternatives && alternatives.length > 1)
        result = {
          ...result,
          libraryFacts: alternatives,
          lexicalLibrary: true,
        };
    }
    if (!found.receiver) return result;
    const failed = ex.structural(taint, found.receiver, result);
    if (failed) return invalid(failed.causes, failed.via, found.receiver);
    if (
      !result.lexicalLibrary &&
      result.libraryFacts?.length &&
      found.name !== undefined &&
      memberWritten(found.receiver, found.name)
    ) {
      const fact =
        !result.targets.length &&
        ex.missingBinding({ ...found, name: undefined }, meaning, 0, true);
      return fact
        ? {
            targets: [],
            libraryFacts: fact,
            lexicalLibrary: true,
            receiver: found.receiver,
          }
        : {
            targets: result.targets,
            reason: "library-member-written",
            receiver: found.receiver,
          };
    }
    return result;
  }
  function ambientGlobal(
    found: Lookup,
    result: Targets,
    meaning: Meaning,
  ): Targets | undefined {
    const { at, symbol } = found;
    if (
      !at ||
      !ts.isIdentifier(at) ||
      found.receiver ||
      (meaning !== "call" && !found.typeQuery) ||
      incompleteConfig ||
      context.anyFailed ||
      result.targets.length ||
      result.lexicalLibrary ||
      result.receiver
    )
      return undefined;
    const existing = result.libraryFacts ?? [];
    // A local binding or an explicit import wins. An already captured
    // ambient framework can coexist with another requested type package.
    if (
      symbol &&
      (!symbol.declarations?.length ||
        !existing.length ||
        existing.some(
          (target) =>
            target.ecosystem !== "npm" ||
            target.symbol !== at.text ||
            !isTestFramework(target.unit),
        ) ||
        symbol.flags & ts.SymbolFlags.Alias)
    )
      return undefined;
    if (!isTestGlobal(at.text)) {
      const target =
        !symbol && meaning === "call" && globals.expectsNode
          ? nodeGlobalCall(at.text, found.construct === true)
          : undefined;
      if (
        target &&
        !globals.hasNode &&
        !globals.otherRuntime &&
        !program.getCompilerOptions().typeRoots &&
        context.selectSpecifier("node", path) === "node" &&
        !globals.otherGlobals.has(at.text) &&
        !insideWith(at) &&
        importer.typePackageUnredirected("@types/node")
      )
        return { targets: [], libraryFacts: [target] };
      return undefined;
    }
    if (found.construct || insideWith(at)) return undefined;
    // program-reader: test-setups (scoped-readers.ts PROGRAM_READERS)
    let setups = programTestSetups.get(program);
    if (!setups) {
      const units = new Set(globals.missingTestFrameworks);
      const competitors = new Set(globals.competingTestRequests);
      for (const source of program.getSourceFiles()) {
        const sourcePath = fromVirtual(source.fileName);
        if (
          sourcePath === undefined ||
          (source.isDeclarationFile &&
            sourcePath.split("/").includes("node_modules"))
        )
          continue;
        for (const statement of source.statements) {
          if (
            !ts.isImportDeclaration(statement) ||
            statement.importClause ||
            !ts.isStringLiteralLike(statement.moduleSpecifier)
          )
            continue;
          const specifier = statement.moduleSpecifier;
          const provider = testSetupFramework(specifier.text);
          const competitor = competingTestNames(specifier.text);
          const unit =
            provider ?? (competitor && packageUnit(specifier.text)?.unit);
          if (!unit) continue;
          if (globals.hasInstalledTypes) {
            const resolved = ex.specifierResolution(specifier).path;
            if (resolved && program.getSourceFile(toVirtual(resolved)))
              continue;
          }
          const routes = ex.missingUnits(specifier, competitor !== undefined);
          if (
            routes.length === 1 &&
            routes[0]!.ecosystem === "npm" &&
            (routes[0]!.unit === unit || routes[0]!.unit === specifier.text)
          ) {
            if (provider) units.add(provider);
            else competitors.add(specifier.text);
          }
        }
      }
      programTestSetups.set(program, (setups = { units, competitors }));
    }
    const alternatives = new Map(
      existing.map((target) => [target.unit, target]),
    );
    const installedBinding = symbol?.declarations?.some((declaration) =>
      importer.installedUnit(declaration.getSourceFile()),
    );
    if (existing.length && !installedBinding)
      for (const target of capturedTestGlobals(at.text))
        alternatives.set(target.unit, target);
    for (const target of testGlobalTargets(
      at.text,
      setups.units,
      meaning === "call",
    ))
      if (!alternatives.has(target.unit)) alternatives.set(target.unit, target);
    if (alternatives.size && setups.competitors.size) {
      const competing = [...setups.competitors].filter(
        (request) =>
          competingTestNames(request)?.includes(at.text) &&
          (request !== "@testing-library/jest-dom" ||
            !alternatives.has("jest")),
      );
      if (competing.length)
        return {
          targets: [],
          reason: "competing-test-globals",
          competingTypes: competing.sort(),
        };
    }
    if (alternatives.size > existing.length)
      return { targets: [], libraryFacts: [...alternatives.values()] };
    return undefined;
  }
  let capturedFrameworkGlobals: Map<string, LibraryTarget[]> | undefined;
  function capturedTestGlobals(name: string): readonly LibraryTarget[] {
    // Duplicate globals from two captured type packages may remain separate
    // compiler symbols, with an unqualified lookup selecting only the first.
    if (!capturedFrameworkGlobals) {
      const globals = new Map<string, LibraryTarget[]>();
      // program-reader: test-globals (scoped-readers.ts PROGRAM_READERS)
      for (const source of program.getSourceFiles()) {
        const unit = importer.declarationUnit(source);
        if (unit?.ecosystem !== "npm" || !isTestFramework(unit.unit)) continue;
        const record = (declaration: ts.Declaration) => {
          const name = (declaration as ts.NamedDeclaration).name;
          if (!name || !ts.isIdentifier(name) || !isTestGlobal(name.text))
            return;
          const symbol = checker.getSymbolAtLocation(name);
          if (!symbol?.declarations?.includes(declaration)) return;
          const target = importer.targetOf(declaration, unit, checker);
          if (!target) return;
          const list = globals.get(name.text) ?? [];
          list.push(target);
          globals.set(name.text, list);
        };
        const visit = (node: ts.Statement) => {
          if (ts.isFunctionDeclaration(node)) record(node);
          else if (ts.isVariableStatement(node))
            node.declarationList.declarations.forEach(record);
        };
        for (const statement of source.statements) {
          if (
            ts.isModuleDeclaration(statement) &&
            statement.flags & ts.NodeFlags.GlobalAugmentation &&
            statement.body &&
            ts.isModuleBlock(statement.body)
          )
            statement.body.statements.forEach(visit);
          else if (!ts.isExternalModule(source)) visit(statement);
        }
      }
      capturedFrameworkGlobals = globals;
    }
    return capturedFrameworkGlobals.get(name) ?? [];
  }
  /** The selected property in a same-file, immutable function alias. */
  function selectedMemberAlias(found: Lookup): Targets | undefined {
    const declaration = found.symbol?.valueDeclaration;
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      declaration.getSourceFile() !== file ||
      !(declaration.parent.flags & ts.NodeFlags.Const) ||
      declaration.type ||
      !declaration.initializer ||
      !found.at ||
      insideWith(found.at)
    )
      return undefined;
    let value = declaration.initializer;
    while (ts.isParenthesizedExpression(value)) value = value.expression;
    if (!ts.isPropertyAccessExpression(value) || ts.isOptionalChain(value))
      return undefined;
    const alias = resolveTargets(
      { ...ex.lookup(value.name), at: value.name },
      "call",
    );
    return alias.libraryFacts?.length &&
      !alias.targets.length &&
      (alias.lexicalLibrary || namedLibraryObject(value.expression))
      ? alias
      : undefined;
  }
  /** A namespace binding or bundled global supplies a fixed library object. */
  function namedLibraryObject(expression: ts.Expression): boolean {
    if (!ts.isIdentifier(expression)) return false;
    const declarations = checker.getSymbolAtLocation(expression)?.declarations;
    return (
      !!declarations?.length &&
      declarations.every(
        (declaration) =>
          ts.isNamespaceImport(declaration) ||
          declaration.getSourceFile().fileName.startsWith(LIB_ROOT + "/"),
      )
    );
  }
  /** An unavailable imported type establishes only the receiver's unit. */
  function typedReceiverUnit(found: Lookup): LibraryTarget[] | undefined {
    if (found.name === undefined || found.symbol?.declarations?.length)
      return undefined;
    const receiver = found.receiver!;
    let expression = receiver;
    while (ts.isParenthesizedExpression(expression))
      expression = expression.expression;
    let annotation: ts.TypeNode | undefined;
    if (
      ts.isAsExpression(expression) ||
      ts.isTypeAssertionExpression(expression)
    )
      annotation = expression.type;
    else if (ts.isCallExpression(expression)) {
      const declaration = checker.getResolvedSignature(expression)?.declaration;
      // A selected overload does not prove the only return annotation.
      const name = declaration && (declaration as ts.NamedDeclaration).name;
      if (
        declaration?.type &&
        ts.isTypeNode(declaration.type) &&
        name &&
        checker.getSymbolAtLocation(name)?.declarations?.length === 1
      )
        annotation = declaration.type;
    } else {
      const declaration =
        checker.getSymbolAtLocation(expression)?.valueDeclaration;
      if (
        declaration &&
        (ts.isParameter(declaration) ||
          ts.isVariableDeclaration(declaration) ||
          ts.isPropertyDeclaration(declaration) ||
          ts.isPropertySignature(declaration))
      )
        annotation = declaration.type;
    }
    if (!annotation || !ts.isTypeReferenceNode(annotation)) return undefined;
    const type = checker.getTypeAtLocation(receiver);
    if (!(type.flags & ts.TypeFlags.Any) || type === checker.getAnyType())
      return undefined;
    for (
      let depth = 0;
      depth < 8 && ts.isTypeReferenceNode(annotation);
      depth++
    ) {
      const name = annotation.typeName;
      const at = ts.isQualifiedName(name) ? name.right : name;
      const query = ex.lookup(at);
      const units = ex.missingBinding({ ...query, at }, "type");
      if (units?.every(({ symbol }) => symbol !== undefined))
        return units.map((unit) => {
          const target: LibraryTarget = { ...unit, evidence: "import-path" };
          delete target.symbol;
          return target;
        });
      const symbol = query.symbol;
      if (!symbol || symbol === LIMIT) return undefined;
      const target =
        symbol.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(symbol)
          : symbol;
      const declaration =
        target.declarations?.length === 1 && target.declarations[0];
      if (!declaration || !ts.isTypeAliasDeclaration(declaration))
        return undefined;
      annotation = declaration.type;
    }
    return undefined;
  }
  return {
    memberBinding,
    memberWritten,
    provenLocalCall,
    targetsOf,
    namedLibraryObject,
  };
}
