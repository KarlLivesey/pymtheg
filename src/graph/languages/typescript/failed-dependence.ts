// SPDX-License-Identifier: MIT
// Where the compiler's own answer rests on a file that failed to parse. The
// compiler gives an unread import an error type, which behaves as `any`: a
// member of it has no answer. An answer it chose with one may be wrong, so
// three such choices are looked for, through the names that lead to them:
// - an overload picked with an error type among its arguments or parameters;
// - a conditional type computed from an error type;
// - a member inherited beside a base class or interface that was not read.
// Its other answers stand, flagged `no-unseen-declarations`. Not looked for:
// narrowing by an unread guard or constant, and arithmetic on an error type,
// which the compiler calls `number` where it may be `bigint`.
import ts from "typescript";
import {
  failedBinding,
  failedGlobal,
  failedModules,
  loadedSpecifier,
  type FailedFiles,
} from "./failed-bindings.js";
import { clip } from "./extract-modules.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import { inputsOf, writtenType } from "./failed-inputs.js";
import { acceptingOverloads, signaturesCalled } from "./overloads.js";

/** Failed files, and what in valid code depends on them. */
export interface Dependence {
  files: readonly string[];
  via: string;
}

/** A search's answers so far: null for a node that rests on no failed file. */
type Answers = Map<ts.Node, Dependence | null>;

export function failedDependence(files: FailedFiles) {
  const { checker } = files;
  const sources: Answers = new Map();
  /** By the class or interface asked about: see `chosen`. */
  const choices = new Map<ts.Symbol | undefined, Answers>();
  /** Written types that compute a conditional type. */
  const computed: Answers = new Map();

  /** The first dependence `test` finds on what decides the type of `start`. */
  function search(
    start: ts.Node,
    answers: Answers,
    test: (node: ts.Node) => Dependence | undefined,
    inputs: (node: ts.Node) => readonly ts.Node[],
  ): Dependence | undefined {
    const from = new Map<ts.Node, ts.Node | undefined>([[start, undefined]]);
    const pending = [start];
    for (let node; (node = pending.pop()); ) {
      const known = answers.get(node);
      if (known === null) continue;
      const found = known ?? test(node);
      if (found) {
        for (let at: ts.Node | undefined = node; at; at = from.get(at))
          answers.set(at, found);
        return found;
      }
      for (const input of [...inputs(node)].reverse())
        if (!from.has(input)) {
          from.set(input, node);
          pending.push(input);
        }
    }
    for (const node of from.keys()) answers.set(node, null);
    return undefined;
  }

  // ----- a binding of a failed file -----
  const dependence = (found: readonly string[], via: string) =>
    found.length ? { files: found, via } : undefined;
  /** Whether a symbol's binding, through its aliases, is a failed file. */
  const binding = (symbol: ts.Symbol) =>
    dependence(failedBinding(files, symbol), `binding ${symbol.name}`);
  /** A name that is not the member of another. */
  const bare = (node: ts.Node): node is ts.Identifier =>
    ts.isIdentifier(node) &&
    !(
      ts.isPropertyAccessExpression(node.parent) && node.parent.name === node
    ) &&
    !(ts.isQualifiedName(node.parent) && node.parent.right === node);
  const global = (node: ts.Identifier, symbol: ts.Symbol | undefined) =>
    dependence(
      failedGlobal(files, node, symbol),
      `name ${node.text} declared in the failed file`,
    );
  function namesFailed(node: ts.Node): Dependence | undefined {
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      return (
        (symbol && binding(symbol)) ??
        (bare(node) ? global(node, symbol) : undefined)
      );
    }
    const specifier =
      ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)
        ? node.argument.literal
        : ts.isCallExpression(node)
          ? loadedSpecifier(node)
          : undefined;
    return dependence(
      failedModules(files, specifier),
      `import ${specifier?.getText()}`,
    );
  }
  /** The failed file behind an error type at `node`, if one is. */
  const source = (node: ts.Node): Dependence | undefined =>
    search(node, sources, namesFailed, (at) => {
      if (ts.isExpression(at) && !holdsAny(checker.getTypeAtLocation(at)))
        return [];
      // A member written with an error type: its owner has no part in it.
      if (ts.isPropertyAccessExpression(at)) {
        const written = memberType(at);
        if (written && isAny(checker.getTypeAtLocation(written)))
          return [at.name];
      }
      return inputsOf(checker, at, true);
    });
  const sourceAmong = (nodes: Iterable<ts.Node | undefined>) => {
    for (const node of nodes) {
      const found = node && source(node);
      if (found) return found;
    }
    return undefined;
  };

  const isAny = (type: ts.Type) => !!(type.flags & ts.TypeFlags.Any);
  /** Whether `any` occurs in a type, its arguments or its signatures. */
  function holdsAny(type: ts.Type, depth = 0): boolean {
    if (isAny(type)) return true;
    // Too deep to read: `source` decides.
    if (depth > 5) return true;
    const inside = (part: ts.Type) => holdsAny(part, depth + 1);
    if (type.isUnionOrIntersection()) return type.types.some(inside);
    if (type.aliasTypeArguments?.some(inside)) return true;
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const { objectFlags } = type as ts.ObjectType;
    if (objectFlags & ts.ObjectFlags.Reference)
      return checker.getTypeArguments(type as ts.TypeReference).some(inside);
    if (!(objectFlags & ts.ObjectFlags.Anonymous)) return false;
    return [...type.getCallSignatures(), ...type.getConstructSignatures()].some(
      (signature) =>
        inside(checker.getReturnTypeOfSignature(signature)) ||
        signature.parameters.some((parameter) =>
          inside(checker.getTypeOfSymbol(parameter)),
        ),
    );
  }

  // ----- an answer the compiler chose with an error type -----
  /** Whether a written type computes a conditional type, through aliases. */
  const computes = (written: ts.Node): boolean =>
    !!search(
      written,
      computed,
      (node) =>
        ts.isConditionalTypeNode(node) ? { files: [], via: "" } : undefined,
      (node) => {
        const parts: ts.Node[] = [];
        ts.forEachChild(node, (child) => void parts.push(child));
        const alias =
          ts.isTypeReferenceNode(node) && aliasDeclaration(node.typeName);
        return alias ? [alias.type, ...parts] : parts;
      },
    );
  function aliasDeclaration(name: ts.Node) {
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    return symbol?.declarations?.find(ts.isTypeAliasDeclaration);
  }
  /** The type written on the member an access reads, or its index signature. */
  function memberType(
    access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
  ): ts.TypeNode | undefined {
    const name = ts.isPropertyAccessExpression(access)
      ? access.name
      : access.argumentExpression;
    const member = checker.getSymbolAtLocation(name)?.declarations?.[0];
    if (member || ts.isPropertyAccessExpression(access))
      return member && writtenType(member);
    return checker
      .getIndexInfosOfType(checker.getTypeAtLocation(access.expression))
      .map(({ declaration }) => declaration && writtenType(declaration))
      .find((type) => type);
  }
  /**
   * Whether the type written on a member or function may be another type for
   * another conditional answer: not when it names `asked` itself, whose
   * arguments do not say which members it has.
   */
  const undecided = (written: ts.TypeNode, asked: ts.Symbol | undefined) =>
    !(asked && checker.getTypeAtLocation(written).getSymbol() === asked) &&
    computes(written);
  /** A conditional type `node` computes from an error type. */
  function conditional(
    node: ts.Node,
    asked: ts.Symbol | undefined,
  ): Dependence | undefined {
    if (ts.isConditionalTypeNode(node))
      return sourceAmong([node.checkType, node.extendsType]);
    if (ts.isTypeReferenceNode(node)) {
      const alias = node.typeArguments && aliasDeclaration(node.typeName);
      return alias && computes(alias.type)
        ? sourceAmong(node.typeArguments)
        : undefined;
    }
    if (isCall(node)) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      const written = declaration && writtenType(declaration);
      return written && undecided(written, asked)
        ? sourceAmong([
            calleeOf(node),
            ...(node.typeArguments ?? []),
            ...argumentsOf(node),
          ])
        : undefined;
    }
    if (
      !ts.isPropertyAccessExpression(node) &&
      !ts.isElementAccessExpression(node)
    )
      return undefined;
    const written = memberType(node);
    return written && undecided(written, asked)
      ? source(node.expression)
      : undefined;
  }
  /**
   * An error type among the arguments or parameters of a call that more than
   * one overload still accepts. Overloads that all give the same type, or all
   * `asked` with other arguments (a builder's), leave nothing to choose.
   */
  function overload(
    node: CallLike,
    asked: ts.Symbol | undefined,
  ): Dependence | undefined {
    for (const signatures of signaturesCalled(checker, node)) {
      const left = acceptingOverloads(checker, signatures, node);
      const results = new Set(
        left.map((signature) => {
          const type = checker.getReturnTypeOfSignature(signature);
          return asked && type.getSymbol() === asked ? asked : type;
        }),
      );
      if (results.size < 2) continue;
      const found =
        sourceAmong(argumentsOf(node)) ??
        sourceAmong(
          left.flatMap(({ declaration }) => parameterTypes(declaration)),
        );
      if (found)
        return {
          files: found.files,
          via: `overload of ${clip(calleeOf(node).getText())}; ${found.via}`,
        };
    }
    return undefined;
  }
  /**
   * Whether the compiler chose the type of `start` with an error type. Only
   * the class or interface matters: it says which members there are.
   */
  function chosen(start: ts.Node): Dependence | undefined {
    const asked = checker.getTypeAtLocation(start).getSymbol();
    let answers = choices.get(asked);
    if (!answers) {
      answers = new Map<ts.Node, Dependence | null>();
      choices.set(asked, answers);
    }
    return search(
      start,
      answers,
      (node) =>
        (isCall(node) ? overload(node, asked) : undefined) ??
        conditional(node, asked) ??
        // A script value a failed script merges into or duplicates.
        (bare(node)
          ? global(node, checker.getSymbolAtLocation(node))
          : undefined),
      (node) => inputsOf(checker, node, false),
    );
  }

  // ----- a member beside a base that was not read -----
  /**
   * The unread base that can declare the member `declarations` name, or
   * override it: one not below the type that declares it.
   */
  function unreadBase(
    type: ts.Type,
    declarations: readonly ts.Node[],
    seen = new Set<ts.Symbol>(),
  ): Dependence | undefined {
    const owners = type.isUnionOrIntersection() ? type.types : [type];
    for (const owner of owners) {
      const symbol = owner.getSymbol();
      if (!symbol || seen.has(symbol)) continue;
      seen.add(symbol);
      const own = symbol.declarations ?? [];
      if (declarations.some(({ parent }) => own.includes(parent as never)))
        continue;
      const bases = own.flatMap((declaration) =>
        ts.isClassLike(declaration) || ts.isInterfaceDeclaration(declaration)
          ? (declaration.heritageClauses ?? [])
              .filter(({ token }) => token === ts.SyntaxKind.ExtendsKeyword)
              .flatMap(({ types }) => [...types])
          : [],
      );
      for (const base of bases) {
        const found =
          source(base.expression) ??
          (aliasDeclaration(base.expression)
            ? sourceAmong(base.typeArguments ?? [])
            : undefined);
        if (found)
          return {
            files: found.files,
            via: `base of ${symbol.name}; ${found.via}`,
          };
      }
      for (const base of bases) {
        const found = unreadBase(
          checker.getTypeAtLocation(base),
          declarations,
          seen,
        );
        if (found) return found;
      }
    }
    return undefined;
  }
  /** A global interface or namespace a failed file also declares. */
  function mergedGlobal(type: ts.Type): Dependence | undefined {
    for (const part of type.isUnionOrIntersection() ? type.types : [type]) {
      const symbol = part.getSymbol();
      const declared = symbol && files.names.get(symbol.name);
      if (declared && symbol.declarations?.some(isGlobal))
        return {
          files: declared,
          via: `global ${symbol.name} also declared in the failed file`,
        };
    }
    return undefined;
  }

  /**
   * Why a member's answer through `receiver` cannot stand: a choice made with
   * an error type, or an unread base; with no answer, also the failed file
   * that left the receiver's type or members unknown.
   */
  function throughReceiver(
    receiver: ts.Expression,
    declarations: readonly ts.Node[] | undefined,
  ): Dependence | undefined {
    const type = checker.getTypeAtLocation(receiver);
    const found = chosen(receiver) ?? unreadBase(type, declarations ?? []);
    if (found || declarations) return found;
    // `any`, or a type alias over it (`Omit<Unread, "id">`).
    return isAny(type) || type.aliasTypeArguments?.some((at) => holdsAny(at))
      ? source(receiver)
      : mergedGlobal(type);
  }
  /** Why several targets of one call cannot stand: an error type picks them. */
  const amongTargets = (
    call: ts.CallExpression | ts.NewExpression,
    declarations: readonly ts.Node[],
  ): Dependence | undefined =>
    sourceAmong(argumentsOf(call)) ??
    sourceAmong(declarations.flatMap(parameterTypes));

  return { bindsFailed: binding, throughReceiver, amongTargets };
}

type CallLike =
  | ts.CallExpression
  | ts.NewExpression
  | ts.TaggedTemplateExpression;
/** A call of a value: `import("…")` and `import.defer("…")` have no callee. */
const isCall = (node: ts.Node): node is CallLike =>
  (ts.isCallExpression(node) && !isDynamicImportCallee(node.expression)) ||
  ts.isNewExpression(node) ||
  ts.isTaggedTemplateExpression(node);
const calleeOf = (call: CallLike) =>
  ts.isTaggedTemplateExpression(call) ? call.tag : call.expression;
const argumentsOf = (call: CallLike): readonly ts.Expression[] =>
  ts.isTaggedTemplateExpression(call) ? [] : (call.arguments ?? []);
const parameterTypes = (declaration: ts.Node | undefined) =>
  declaration && ts.isFunctionLike(declaration)
    ? declaration.parameters.flatMap(
        (parameter) => writtenType(parameter) ?? [],
      )
    : [];

/** Declared in a script, or in a `declare global` block. */
const isGlobal = (declaration: ts.Declaration): boolean =>
  !(
    declaration.getSourceFile() as ts.SourceFile & {
      externalModuleIndicator?: unknown;
    }
  ).externalModuleIndicator ||
  !!ts.findAncestor(
    declaration,
    (node) => (node.flags & ts.NodeFlags.GlobalAugmentation) !== 0,
  );
