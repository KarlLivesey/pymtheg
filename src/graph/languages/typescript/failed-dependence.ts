// SPDX-License-Identifier: MIT
// Where the compiler's own answer rests on a file that failed to parse. The
// compiler gives an unread import an error type, which behaves as `any`: a
// member of it has no answer, and its other answers stand, flagged
// `no-unseen-declarations`, but for two kinds.
// - The compiler chose, by what fits what, and something it chose by holds
//   an unread type at any depth: an overload, a conditional type, a union it
//   reduced, a type argument inferred from several arguments.
// - The member is found on, or inherited by, a type that a failed file also
//   declares, or one with a base that was not read.
// Not looked for: narrowing by an unread guard or constant.
import ts from "typescript";
import {
  failedBinding,
  failedGlobal,
  failedMerges,
  failedModules,
  filesReaching,
  loadedSpecifier,
  type FailedFiles,
} from "./failed-bindings.js";
import { clip } from "./extract-modules.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import {
  callTaking,
  heldBy,
  inputsOf,
  returnedExpressions,
  writtenType,
} from "./failed-inputs.js";
import { fromVirtual } from "./project.js";
import { acceptingOverloads, signaturesCalled } from "./overloads.js";
import { parameterForArgument } from "./parameter-syntax.js";

/** Failed files, and what in valid code depends on them. */
export interface Dependence {
  files: readonly string[];
  via: string;
}

/**
 * The nodes one search may read. Far above any declaration graph measured;
 * a search that reaches it counts as resting on the failed files.
 */
const SEARCH_LIMIT = 200_000;

/** A search's answers so far: null for a node that rests on no failed file. */
type Answers = Map<ts.Node, Dependence | null>;

export function failedDependence(files: FailedFiles) {
  const { checker } = files;
  const sources: Answers = new Map();
  const holdings: Answers = new Map();
  let reaching: ReadonlySet<string> | undefined | null = null;
  /** By the members asked about: see `chosen` and `shapeOf`. */
  const choices = new Map<string, Answers>();
  const shapes = new Map<object, number>();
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
      if (from.size > SEARCH_LIMIT)
        return {
          files: [...files.unread].sort().slice(0, 8),
          via: "more declarations than one search reads",
        };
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
  /** Whether a file's types can rest on a failed file. */
  function reaches(source: ts.SourceFile): boolean {
    if (reaching === null) reaching = filesReaching(files);
    const path = fromVirtual(source.fileName);
    return !reaching || (path !== undefined && reaching.has(path));
  }
  /** An unread type anywhere in what the type of `node` is or holds. */
  const held = (node: ts.Node): Dependence | undefined =>
    search(
      node,
      holdings,
      (at) => namesFailed(at) ?? mergedDeclaration(at),
      (at) => {
        const source = at.getSourceFile();
        const path = fromVirtual(source.fileName);
        return path !== undefined && files.captured.has(path) && reaches(source)
          ? heldBy(checker, at)
          : [];
      },
    );
  const mergedDeclaration = (node: ts.Node) => {
    const symbol =
      (ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)) &&
      (node as { symbol?: ts.Symbol }).symbol;
    return symbol ? merged(symbol, undefined) : undefined;
  };
  const heldAmong = (nodes: Iterable<ts.Node | undefined>) => {
    for (const node of nodes) {
      const found = node && held(node);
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
  /**
   * What says which members a type has, whatever its type arguments: the
   * declarations of its classes, interfaces and literals, and for a mapped
   * type its members' names too.
   */
  const shapeOf = (type: ts.Type): string =>
    [
      ...new Set(
        partsOf(type).map((part) => {
          const { objectFlags = 0 } = part as ts.ObjectType;
          const key = part.symbol ?? part;
          const known = shapes.get(key) ?? shapes.size;
          shapes.set(key, known);
          const names =
            objectFlags & ts.ObjectFlags.Mapped
              ? checker.getPropertiesOfType(part).map(({ name }) => name)
              : [];
          return `${known} ${names.sort().join(" ")}`;
        }),
      ),
    ]
      .sort()
      .join();
  /**
   * Whether a written type is a conditional type or built from one, through
   * aliases. One inside a member's or a function's own type is met there.
   */
  const computes = (written: ts.Node): boolean =>
    !!search(
      written,
      computed,
      (node) =>
        ts.isConditionalTypeNode(node) ? { files: [], via: "" } : undefined,
      (node) => {
        const parts: ts.Node[] = [];
        if (!ts.isTypeLiteralNode(node) && !ts.isFunctionLike(node))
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
   * another conditional answer: not when it has the shape `asked` anyway.
   */
  const undecided = (written: ts.TypeNode, asked: string) =>
    shapeOf(checker.getTypeAtLocation(written)) !== asked && computes(written);
  /** A conditional type `node` computes from an error type. */
  function conditional(node: ts.Node, asked: string): Dependence | undefined {
    if (ts.isConditionalTypeNode(node))
      return heldAmong([node.checkType, node.extendsType]);
    if (ts.isTypeReferenceNode(node)) {
      const alias = node.typeArguments && aliasDeclaration(node.typeName);
      return alias && computes(alias.type)
        ? heldAmong(node.typeArguments)
        : undefined;
    }
    if (isCall(node)) {
      const declaration = checker.getResolvedSignature(node)?.declaration;
      const written = declaration && writtenType(declaration);
      return written && undecided(written, asked)
        ? heldAmong([
            calleeOf(node),
            ...(node.typeArguments ?? []),
            ...argumentsOf(node),
          ])
        : undefined;
    }
    if (ts.isBindingElement(node)) {
      const pattern = node.parent;
      const key = node.propertyName ?? node.name;
      const member =
        ts.isObjectBindingPattern(pattern) && ts.isIdentifier(key)
          ? checker.getPropertyOfType(
              checker.getTypeAtLocation(pattern),
              key.text,
            )?.declarations?.[0]
          : undefined;
      const written = member && writtenType(member);
      return written && undecided(written, asked)
        ? held(pattern.parent)
        : undefined;
    }
    if (
      !ts.isPropertyAccessExpression(node) &&
      !ts.isElementAccessExpression(node)
    )
      return undefined;
    const written = memberType(node);
    return written && undecided(written, asked)
      ? held(node.expression)
      : undefined;
  }
  /**
   * An unread type held by the arguments or parameters of a call that more
   * than one overload still accepts. Overloads that all give the same type,
   * or all `asked` with other arguments (a builder's), leave nothing to
   * choose. `given` reads the type in question: the result by default.
   */
  function overload(
    node: CallLike,
    asked: string,
    given = (signature: ts.Signature): ts.Type | undefined =>
      checker.getReturnTypeOfSignature(signature),
  ): Dependence | undefined {
    for (const signatures of signaturesCalled(checker, node)) {
      if (signatures.length < 2) continue;
      const left = acceptingOverloads(
        checker,
        signatures,
        node,
        // Arithmetic on `any` is `number`, but may be `bigint`.
        (argument) =>
          !!(
            checker.getTypeAtLocation(argument).flags & ts.TypeFlags.NumberLike
          ) && !!held(argument),
      );
      const results = new Set(
        left.map((signature) => {
          const type = given(signature);
          return type && shapeOf(type) === asked ? asked : type;
        }),
      );
      if (results.size < 2) continue;
      const found =
        heldAmong(argumentsOf(node)) ??
        heldAmong(left.flatMap(({ declaration }) => acceptedBy(declaration)));
      if (found)
        return {
          files: found.files,
          via: `overload of ${clip(calleeOf(node).getText())}; ${found.via}`,
        };
    }
    return undefined;
  }
  /** The overload of a call that gives an unannotated callback its parameters. */
  function callback(node: ts.Node): Dependence | undefined {
    if (!ts.isParameter(node) || writtenType(node)) return undefined;
    const call = callTaking(node.parent);
    const index =
      call?.arguments?.findIndex(
        ({ pos, end }) => pos <= node.pos && node.end <= end,
      ) ?? -1;
    if (!call || index < 0) return undefined;
    const direct = call.arguments![index] === node.parent;
    const place = node.parent.parameters.indexOf(node);
    return overload(call, "", ({ parameters }) => {
      const parameter = parameters[index] ?? parameters.at(-1);
      const type = parameter && checker.getTypeOfSymbol(parameter);
      const taken = direct && type?.getCallSignatures()[0]?.parameters[place];
      return taken ? checker.getTypeOfSymbol(taken) : type;
    });
  }
  /**
   * A type the compiler left out of a union because another part takes its
   * place, where either holds an unread type: an array's elements, a
   * conditional's branches, a function's results.
   */
  function reduced(node: ts.Node): Dependence | undefined {
    const parts = joined(node);
    if (parts.length < 2) return undefined;
    const whole = ts.isFunctionLike(node)
      ? checker.getSignatureFromDeclaration(node)?.getReturnType()
      : checker.getTypeAtLocation(node);
    const type =
      whole && ts.isArrayLiteralExpression(node)
        ? checker.getTypeArguments(whole as ts.TypeReference)[0]
        : whole;
    if (!type) return undefined;
    const kept = new Set(partsOf(type).map((part) => part.symbol));
    return parts.some((part) =>
      partsOf(checker.getTypeAtLocation(part)).some(
        ({ flags, symbol }) => flags & ts.TypeFlags.Object && !kept.has(symbol),
      ),
    )
      ? heldAmong(parts)
      : undefined;
  }
  /** A type argument the compiler inferred from several arguments. */
  function inferred(node: CallLike): Dependence | undefined {
    if (ts.isTaggedTemplateExpression(node) || node.typeArguments)
      return undefined;
    const declaration = checker.getResolvedSignature(node)?.declaration;
    const given = argumentsOf(node);
    if (!declaration || ts.isJSDocSignature(declaration)) return undefined;
    for (const parameter of declaration.typeParameters ?? []) {
      const symbol = checker.getSymbolAtLocation(parameter.name);
      const names = (at: ts.Node): boolean =>
        (ts.isIdentifier(at) && checker.getSymbolAtLocation(at) === symbol) ||
        !!ts.forEachChild(at, (child) => names(child) || undefined);
      const from = given.filter((_, index) => {
        const taken = parameterForArgument(declaration, index);
        return !!taken?.type && names(taken.type);
      });
      const types = new Set(
        from.map((argument) => checker.getTypeAtLocation(argument).symbol),
      );
      const found = types.size > 1 ? heldAmong(from) : undefined;
      if (found) return found;
    }
    return undefined;
  }
  /**
   * Whether the compiler chose the type of `start` with an error type. Only
   * its shape matters: it says which members there are.
   */
  function chosen(start: ts.Node): Dependence | undefined {
    const asked = shapeOf(checker.getTypeAtLocation(start));
    let answers = choices.get(asked);
    if (!answers) {
      answers = new Map<ts.Node, Dependence | null>();
      choices.set(asked, answers);
    }
    return search(
      start,
      answers,
      (node) =>
        (isCall(node)
          ? (overload(node, asked) ?? inferred(node))
          : callback(node)) ??
        conditional(node, asked) ??
        reduced(node) ??
        // A script value a failed script merges into or duplicates.
        (bare(node)
          ? global(node, checker.getSymbolAtLocation(node))
          : undefined),
      (node) => inputsOf(checker, node, false),
    );
  }

  // ----- a member a failed file could declare too -----
  /**
   * What a failed file merges into a class or interface: with `name`, only
   * where it declares that member too, or can.
   */
  function merged(
    symbol: ts.Symbol,
    name: string | undefined,
  ): Dependence | undefined {
    const found = failedMerges(files, symbol).filter(
      ({ members }) => name === undefined || !members || members.includes(name),
    );
    return dependence(
      [...new Set(found.map(({ file }) => file))],
      `${symbol.name} also declared in the failed file`,
    );
  }
  /**
   * The unread declaration or base that can declare the member
   * `declarations` name, or override it: one not below its own type. The
   * type that declares the member can only declare it twice.
   */
  function unreadOwner(
    type: ts.Type,
    name: string | undefined,
    declarations: readonly ts.Node[],
    seen = new Set<ts.Symbol>(),
  ): Dependence | undefined {
    for (const owner of partsOf(checker.getApparentType(type))) {
      const symbol = owner.getSymbol();
      if (!symbol || seen.has(symbol)) continue;
      seen.add(symbol);
      const own = symbol.declarations ?? [];
      const declared = declarations.some(({ parent }) =>
        own.includes(parent as never),
      );
      const beside = merged(symbol, declared ? name : undefined);
      if (beside) return beside;
      if (declared) continue;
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
            ? heldAmong(base.typeArguments ?? [])
            : undefined);
        if (found)
          return {
            files: found.files,
            via: `base of ${symbol.name}; ${found.via}`,
          };
      }
      for (const base of bases) {
        const found = unreadOwner(
          checker.getTypeAtLocation(base),
          name,
          declarations,
          seen,
        );
        if (found) return found;
      }
    }
    return undefined;
  }

  /**
   * Why a member's answer through `receiver` cannot stand; with no answer,
   * also the failed file that left the receiver's type unknown.
   */
  function throughReceiver(
    receiver: ts.Expression | ts.ParameterDeclaration,
    name: string | undefined,
    declarations: readonly ts.Node[] | undefined,
  ): Dependence | undefined {
    if (!reaches(receiver.getSourceFile())) return undefined;
    const type = checker.getTypeAtLocation(receiver);
    // The type that declares it, for a member taken through another
    // (`Omit<Router, "id">`).
    for (const { parent } of declarations ?? []) {
      const symbol = (parent as { symbol?: ts.Symbol } | undefined)?.symbol;
      const found = symbol && merged(symbol, name);
      if (found) return found;
    }
    const found =
      chosen(receiver) ?? unreadOwner(type, name, declarations ?? []);
    if (found || declarations) return found;
    // `any`, or a type alias over it (`Omit<Unread, "id">`).
    return isAny(type) || type.aliasTypeArguments?.some((at) => holdsAny(at))
      ? source(receiver)
      : undefined;
  }
  /** Why several targets of one call cannot stand: an error type picks them. */
  function amongTargets(
    call: ts.CallExpression | ts.NewExpression,
    declarations: readonly ts.Node[],
  ): Dependence | undefined {
    if (!reaches(call.getSourceFile())) return undefined;
    return (
      heldAmong(argumentsOf(call)) ??
      heldAmong(declarations.flatMap(acceptedBy))
    );
  }

  /** Why a name cannot stand: it binds, or shares, a failed declaration. */
  function named(symbol: ts.Symbol): Dependence | undefined {
    const bound = binding(symbol);
    if (bound || !files.merges.size) return bound;
    const target =
      symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    const mergeable =
      ts.SymbolFlags.Class |
      ts.SymbolFlags.Interface |
      ts.SymbolFlags.Enum |
      ts.SymbolFlags.Module;
    return target.flags & mergeable ? merged(target, undefined) : undefined;
  }

  /** The failed file behind a name destructured from an unread type. */
  const destructuredUnread = (
    name: ts.Node,
    symbol: ts.Symbol | undefined,
  ): Dependence | undefined => {
    const element = symbol?.declarations?.[0];
    return element &&
      ts.isBindingElement(element) &&
      ts.isObjectBindingPattern(element.parent) &&
      reaches(name.getSourceFile())
      ? source(name)
      : undefined;
  };

  return { named, throughReceiver, amongTargets, destructuredUnread };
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
  !ts.isTaggedTemplateExpression(call)
    ? (call.arguments ?? [])
    : ts.isTemplateExpression(call.template)
      ? call.template.templateSpans.map(({ expression }) => expression)
      : [];
/** What says which arguments a signature accepts. */
const acceptedBy = (declaration: ts.Node | undefined): readonly ts.Node[] =>
  declaration && ts.isFunctionLike(declaration)
    ? [...declaration.parameters, ...(declaration.typeParameters ?? [])]
    : [];
/** The expressions whose types a node joins into one. */
const joined = (node: ts.Node): readonly ts.Node[] =>
  ts.isArrayLiteralExpression(node)
    ? node.elements
    : ts.isConditionalExpression(node)
      ? [node.whenTrue, node.whenFalse]
      : ts.isBinaryExpression(node) &&
          (node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
            node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ? [node.left, node.right]
        : ts.isFunctionLike(node) && !writtenType(node)
          ? returnedExpressions(node)
          : [];
const partsOf = (type: ts.Type): readonly ts.Type[] =>
  type.isUnionOrIntersection() ? type.types : [type];
