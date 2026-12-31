// SPDX-License-Identifier: MIT
import { writeKind } from "./written-to.js";
import ts from "typescript";
import type { LibraryTarget } from "../../types.js";
import { NAMED_BY_COMPILER } from "../../target-lists.js";
import { LIB_ROOT } from "./project.js";
import { propertyWriteKeys } from "./object-producers.js";
import { noteRead } from "./read-notes.js";
import { bindingSpecifier, unwrap } from "./symbols.js";
import {
  type Extraction,
  type ExtractionState,
  insideWith,
  invalid,
  LIMIT,
  type Lookup,
  type Meaning,
  type TargetFact,
  type Targets,
} from "./extract-context.js";

/** Checker answers to link targets: local mutation, failed files and environment globals. */
export function targetResolution(state: ExtractionState) {
  const ex = state as Extraction;
  const {
    checker,
    context,
    file,
    globals,
    incompleteConfig,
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
  /** What this file ever gives each variable by name: `mock = fs`, `var mock = fs`. */
  let namesGiven: Map<ts.Symbol, Set<ts.Symbol>> | undefined;
  function readNamesGiven() {
    const given = new Map<ts.Symbol, Set<ts.Symbol>>();
    const visit = (node: ts.Node): void => {
      const [name, value] = ts.isVariableDeclaration(node)
        ? [node.name, node.initializer]
        : ts.isBinaryExpression(node) && writeKind(node.left)
          ? [unwrap(node.left), node.right]
          : [];
      const source = value && unwrap(value);
      if (name && source && ts.isIdentifier(name) && ts.isIdentifier(source)) {
        const symbol = checker.getSymbolAtLocation(name);
        const from = checker.getSymbolAtLocation(source);
        // No object, so not one that two names share.
        if (symbol && from && !checker.isUndefinedSymbol(from))
          given.set(symbol, (given.get(symbol) ?? new Set()).add(from));
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return given;
  }
  /** A variable and all it was ever given: what is written to a member of one
   * can be written to each. */
  function objectsNamed(identifier: ts.Identifier): Set<ts.Symbol> {
    namesGiven ??= readNamesGiven();
    const symbol = checker.getSymbolAtLocation(identifier);
    const found = new Set(symbol && [symbol]);
    for (const each of found)
      for (const from of namesGiven.get(each) ?? []) found.add(from);
    return found;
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
          // What is kept under a symbol has no name.
          const access = expression.parent;
          if (
            ts.isElementAccessExpression(access) &&
            checker.getTypeAtLocation(access.argumentExpression).flags &
              ts.TypeFlags.ESSymbolLike
          )
            continue;
          for (const symbol of objectsNamed(binding)) {
            let members = byBinding.get(symbol);
            if (!members) {
              members = new Set();
              byBinding.set(symbol, members);
            }
            for (const key of propertyWriteKeys(write)) members.add(key);
          }
        }
      writtenMembers = byBinding;
    }
    return [...objectsNamed(value)].some((symbol) => {
      const keys = writtenMembers!.get(symbol);
      return !!keys && (keys.has(member) || keys.has(undefined));
    });
  }
  /** Each file's written bindings and whether it calls `eval` directly. */
  const mutations = new Map<
    ts.SourceFile,
    { writes: Set<ts.Symbol>; eval: boolean }
  >();
  function localMutations(source: ts.SourceFile = file): {
    writes: Set<ts.Symbol>;
    eval: boolean;
  } {
    const known = mutations.get(source);
    if (known) return known;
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
          (source !== file || scopedNames.has(node.text)) &&
          writeKind(node)
        ) {
          const symbol = ts.isShorthandPropertyAssignment(node.parent)
            ? checker.getShorthandAssignmentValueSymbol(node.parent)
            : checker.getSymbolAtLocation(node);
          if (symbol) result.writes.add(symbol);
        }
      }
      ts.forEachChild(node, visitWrite);
    };
    visitWrite(source);
    mutations.set(source, result);
    return result;
  }

  function provenLocalCall(
    declaration: ts.Declaration,
    symbol: ts.Symbol,
  ): boolean {
    // A binding declared inside a function is written only within its
    // scope, so its own file's writes and `eval` calls decide, wherever the
    // call is (a factory's returned `{ reset }` called from another file).
    const source = declaration.getSourceFile();
    if (
      source !== file &&
      (ts.isSourceFile(declaration.parent) ||
        ts.isModuleBlock(declaration.parent))
    )
      return false;
    const name = symbol.getName();
    const outer = checker.resolveName(
      name,
      source,
      ts.SymbolFlags.Alias | ts.SymbolFlags.Value,
      true,
    );
    if (outer && outer !== symbol && bindingSpecifier(outer)) return false;
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.parent.flags & ts.NodeFlags.Const
    )
      return true;
    // program-reader: object-producers (scoped-readers.ts PROGRAM_READERS)
    if (source !== file) noteRead(declaration);
    const { writes, eval: mayEval } = localMutations(source);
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
   * A name that binds a failed file fails. The compiler's other answers
   * stand, unless it chose one with an error type from such a file
   * (failed-dependence.ts).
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
    const bound = context.anyFailed && found.symbol && ex.named(found.symbol);
    if (bound) return invalid(bound.files, bound.via, found.receiver);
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
    const from = found.receiver ?? found.owner;
    const failed =
      context.anyFailed &&
      from &&
      (ex.throughReceiver(
        from,
        found.name,
        result.targets.length || result.libraryFacts?.length
          ? (found.symbol?.declarations ?? [])
          : undefined,
      ) ??
        // A possible target is no answer: an unread file can have left it open.
        (NAMED_BY_COMPILER.has(result.reason)
          ? ex.throughReceiver(from, found.name, undefined)
          : undefined));
    if (failed) return invalid(failed.files, failed.via, found.receiver);
    if (
      from &&
      (result.targets.length || result.libraryFacts?.length) &&
      ex.unordered(from)
    ) {
      const members =
        found.name !== undefined && ts.isExpression(from)
          ? ex.membersInAnyOrder(from, found.name)
          : undefined;
      // One declaration, whatever order types are met in: that is the target.
      const [only] = found.symbol?.declarations ?? [];
      if (members?.length !== 1 || members[0]!.declarations![0] !== only) {
        const place = ({ file, key }: TargetFact) => `${file}\0${key}`;
        return {
          // Each one possible, listed the same in every order too.
          targets: (members ?? [])
            .flatMap(
              (symbol) =>
                ex.resolveChecked({ ...found, symbol }, meaning).targets,
            )
            .sort((a, b) => (place(a) < place(b) ? -1 : 1))
            .filter((at, i, all) => !i || place(at) !== place(all[i - 1]!)),
          reason: "receiver-unverified",
          receiver: found.receiver,
        };
      }
    }
    if (!found.receiver) return result;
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
