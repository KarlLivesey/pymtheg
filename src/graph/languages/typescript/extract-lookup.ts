// SPDX-License-Identifier: MIT
import { writeKind } from "./written-to.js";
import ts from "typescript";
import type { Json } from "../../types.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import { fromVirtual } from "./project.js";
import { anchorOf, rootDeclaration, isJsFile, unwrap } from "./symbols.js";
import {
  type Extraction,
  type ExtractionState,
  insideWith,
  LIMIT,
  type Lookup,
  requiredProperty,
} from "./extract-context.js";

/** Name lookups: the checker's symbol for a name, member or loader call. */
export function nameLookups(state: ExtractionState) {
  const ex = state as Extraction;
  const {
    captured,
    checker,
    context,
    file,
    importer,
    incompleteConfig,
    uncertainAt,
    uncertainReason,
  } = state;

  const symbolOf = (node: ts.Node): ts.Symbol | undefined => {
    if (ex.limited) {
      ex.limitHit = true;
      return LIMIT;
    }
    return checker.getSymbolAtLocation(node);
  };

  /** The receiver of a member name (`a.b` → `a`, `a["b"]` → `a`, `A.B` → `A`). */
  const receiverOf = (node: ts.Node): ts.Expression | undefined => {
    const parent = node.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.name === node)
      return parent.expression;
    if (
      ts.isElementAccessExpression(parent) &&
      parent.argumentExpression === node
    )
      return parent.expression;
    if (ts.isQualifiedName(parent) && parent.right === node)
      return parent.left as unknown as ts.Expression;
    return undefined;
  };
  const rootOf = (node: ts.Node): ts.Identifier | undefined => {
    let current: ts.Node = node;
    for (;;) {
      if (ts.isIdentifier(current)) return current;
      if (
        ts.isPropertyAccessExpression(current) ||
        ts.isElementAccessExpression(current) ||
        ts.isCallExpression(current) ||
        ts.isParenthesizedExpression(current) ||
        ts.isNonNullExpression(current) ||
        ts.isAsExpression(current) ||
        ts.isAwaitExpression(current)
      )
        current = current.expression;
      else if (ts.isQualifiedName(current)) current = current.left;
      else return undefined;
    }
  };
  /** `require` inside `(require)` or `(0, require)`. */
  function requireIdentifier(callee: ts.Expression): ts.Identifier | undefined {
    if (!ts.isParenthesizedExpression(callee)) return undefined;
    let inner = callee.expression;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    if (
      ts.isBinaryExpression(inner) &&
      inner.operatorToken.kind === ts.SyntaxKind.CommaToken
    )
      inner = inner.right;
    return ts.isIdentifier(inner) && inner.text === "require"
      ? inner
      : undefined;
  }
  /** Binding links for `const x = <loader call>` / `const { a } = <loader call>`. */
  function requireBindings(
    owner: string,
    node: ts.CallExpression,
    requireFacts: { [key: string]: Json },
  ): void {
    let holder: ts.Node = node;
    while (
      ts.isParenthesizedExpression(holder.parent) ||
      ts.isAsExpression(holder.parent)
    )
      holder = holder.parent;
    const declaration = holder.parent;
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer === holder
    ) {
      if (ts.isIdentifier(declaration.name))
        ex.binding(
          owner,
          "*",
          declaration.name,
          declaration.name,
          "imports",
          requireFacts,
          node.arguments[0],
        );
      else if (ts.isObjectBindingPattern(declaration.name))
        for (const element of declaration.name.elements)
          if (ts.isIdentifier(element.name))
            ex.binding(
              owner,
              element.propertyName && ts.isIdentifier(element.propertyName)
                ? element.propertyName.text
                : element.name.text,
              element,
              element.name,
              "imports",
              requireFacts,
              node.arguments[0],
              { symbol: requiredProperty(element) },
            );
    }
  }
  /** A supported indirect loader call form, by name; undefined otherwise. */
  function requireForm(
    call: ts.CallExpression,
    source = file,
  ): string | undefined {
    if (!isJsFile(source) || call.arguments.length !== 1) return undefined;
    if (!ts.isStringLiteralLike(call.arguments[0]!)) return undefined;
    const callee = call.expression;
    if (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === "require" &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "module"
    )
      return "module.require";
    const id = requireIdentifier(callee);
    if (!id) return undefined;
    let inner = (callee as ts.ParenthesizedExpression).expression;
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression;
    return ts.isBinaryExpression(inner) ? "(0, require)" : "(require)";
  }
  /** The checker's symbol for a name, with the receiver of a member name. */
  function lookup(node: ts.Node): Lookup {
    const receiver = receiverOf(node);
    const name =
      receiver && (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))
        ? node.text
        : receiver && ts.isStringLiteralLike(node)
          ? node.text
          : undefined;
    const symbol = symbolOf(node);
    if (!symbol && receiver) {
      const root = rootOf(receiver);
      // A value from an uncertain `require(...)` call (dynamic scope).
      if (root && uncertainAt.has(root.getStart(file)))
        return { reason: uncertainReason(root.getStart(file)), receiver };
      const rootSymbol = root && symbolOf(root);
      const declaration = rootSymbol?.declarations?.[0];
      if (
        declaration &&
        (ts.isVariableDeclaration(declaration) ||
          ts.isBindingElement(declaration))
      ) {
        // A destructured parameter has no variable declaration: only a
        // variable's initialiser can be a `require(...)`.
        const holder = ts.isVariableDeclaration(declaration)
          ? declaration
          : rootDeclaration(declaration);
        const init = holder?.initializer;
        const initRoot = init && rootOf(init);
        const initCall = init && unwrap(init);
        if (
          initCall &&
          ts.isCallExpression(initCall) &&
          requireForm(initCall) &&
          holder.getSourceFile() === file
        )
          return { reason: "untyped-require", receiver, name };
        if (initRoot && uncertainAt.has(initRoot.getStart(file)))
          return {
            reason: uncertainReason(initRoot.getStart(file)),
            receiver,
          };
      }
      // A member of a binding whose module did not resolve keeps that reason.
      const reason =
        rootSymbol &&
        rootSymbol.flags & ts.SymbolFlags.Alias &&
        ex.bindingReason(rootSymbol);
      if (reason) return { reason, receiver, name };
    }
    return symbol ? { symbol, receiver, name } : { receiver, name };
  }

  function inCheckout(declaration: ts.Declaration): boolean {
    const path = fromVirtual(declaration.getSourceFile().fileName);
    return path !== undefined && captured.has(path);
  }

  /** Only literal member lookups can identify a named declaration. */
  function memberCallLookup(
    access: ts.PropertyAccessExpression | ts.ElementAccessExpression,
    key:
      | ts.Identifier
      | ts.PrivateIdentifier
      | ts.StringLiteralLike
      | ts.NumericLiteral,
  ): Lookup {
    // Numeric keys had no checker lookup on main. In particular, keep the
    // existing outcome when the newly queried declaration is outside.
    const numeric = ts.isNumericLiteral(key);
    const previous = numeric ? {} : lookup(key);
    if (
      previous.reason ||
      previous.symbol === LIMIT ||
      (!previous.symbol && insideWith(key))
    )
      return { ...previous, name: key.text };
    const receiver = access.expression;
    const literal = ts.isElementAccessExpression(access);
    let symbol = numeric ? symbolOf(key) : previous.symbol;
    if (symbol === LIMIT) return { symbol };
    if (numeric && !symbol?.declarations?.length) symbol = undefined;
    if (symbol?.declarations?.length && !symbol.declarations.some(inCheckout))
      return previous;
    const member = (selected: ts.Symbol): Lookup => ({
      symbol: selected,
      receiver,
      name: key.text,
      memberCall: true,
      recoveredMember: selected !== previous.symbol,
    });
    if (
      symbol &&
      !(symbol.flags & ts.SymbolFlags.Transient) &&
      !symbol.declarations?.some(ts.isIndexSignatureDeclaration)
    )
      return member(symbol);
    let type = checker.getTypeAtLocation(receiver);
    if (
      access.questionDotToken ||
      (ts.isOptionalChain(receiver) &&
        type.isUnion() &&
        type.types.every(
          (part) =>
            !(part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) ||
            // The checker uses a distinct undefined marker for a short
            // circuit in an earlier segment of the same chain.
            ((part.flags & ts.TypeFlags.Undefined) !== 0 &&
              part !== checker.getUndefinedType()),
        ))
    )
      type = checker.getNonNullableType(type);
    if (!symbol && literal && ts.isOptionalChain(access)) {
      const member = checker.getPropertyOfType(type, key.text);
      if (
        member?.declarations?.length &&
        member.declarations.every(
          (declaration) =>
            inCheckout(declaration) ||
            importer.declarationUnit(declaration.getSourceFile()),
        )
      )
        symbol = member;
    }
    if (!symbol) {
      if (type === checker.getAnyType()) {
        // What flows into the receiver decides, when all of it is known.
        const flowed = ex.flowedMembers(receiver, key.text);
        return flowed?.length
          ? {
              symbol: flowed[0],
              flowed,
              receiver,
              name: key.text,
              memberCall: true,
            }
          : { reason: "any-receiver", receiver, name: key.text };
      }
      if (type.flags & ts.TypeFlags.Unknown)
        return { reason: "unknown-receiver", receiver };
    }
    if (
      symbol?.declarations?.some(ts.isIndexSignatureDeclaration) ||
      (!ts.isPrivateIdentifier(key) &&
        (!symbol || type.isUnion()) &&
        (type.isUnion() ? type.types : [type]).some((part) => {
          // A union property symbol can omit an arm supplied only by an
          // index signature. That arm has no named declaration to link.
          if (symbol && checker.getPropertyOfType(part, key.text)) return false;
          const name = checker.getStringLiteralType(key.text);
          const number = Number(key.text);
          const numericName =
            String(number) === key.text
              ? checker.getNumberLiteralType(number)
              : undefined;
          return checker
            .getIndexInfosOfType(part)
            .some(
              ({ declaration, keyType }) =>
                (symbol?.declarations?.length ||
                  !declaration ||
                  inCheckout(declaration)) &&
                (checker.isTypeAssignableTo(name, keyType) ||
                  (numericName &&
                    checker.isTypeAssignableTo(numericName, keyType))),
            );
        }))
    )
      return { reason: "index-signature", receiver };
    return symbol ? member(symbol) : previous;
  }
  function calleeTarget(
    callee: ts.Expression,
    expression: ts.Expression,
  ): { at: ts.Node; symbol: Lookup } {
    if (ts.isPropertyAccessExpression(expression))
      return {
        at: expression.name,
        symbol: memberCallLookup(expression, expression.name),
      };
    if (ts.isElementAccessExpression(expression)) {
      const key = expression.argumentExpression;
      return {
        at: expression,
        symbol:
          ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)
            ? memberCallLookup(expression, key)
            : computedLibraryMember(expression),
      };
    }
    if (
      ts.isIdentifier(expression) ||
      expression.kind === ts.SyntaxKind.SuperKeyword
    )
      return { at: expression, symbol: { symbol: symbolOf(expression) } };
    return { at: callee, symbol: {} };
  }
  /** A computed selector can still be one checker-proven library property. */
  function computedLibraryMember(access: ts.ElementAccessExpression): Lookup {
    const key = access.argumentExpression;
    if (
      ex.limited ||
      incompleteConfig ||
      context.anyFailed ||
      !ts.isIdentifier(key) ||
      insideWith(key) ||
      !ex.namedLibraryObject(access.expression)
    )
      return {};
    const declaration = checker.getSymbolAtLocation(key)?.valueDeclaration;
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !(declaration.parent.flags & ts.NodeFlags.Const) ||
      !declaration.initializer ||
      (!ts.isStringLiteralLike(declaration.initializer) &&
        !ts.isNumericLiteral(declaration.initializer))
    )
      return {};
    const receiver = access.expression;
    const type = checker.getTypeAtLocation(receiver);
    const name = declaration.initializer.text;
    const symbol = checker.getPropertyOfType(
      ts.isOptionalChain(access) ? checker.getNonNullableType(type) : type,
      name,
    );
    return symbol?.declarations?.some((declaration) =>
      importer.declarationUnit(declaration.getSourceFile()),
    )
      ? { symbol, receiver, name }
      : {};
  }
  /**
   * A name destructured once from a value (`const { add } = useList()`) is
   * that value's member: a call through it is the member call `useList().add()`,
   * looked up as the compiler's language service does, through the type of
   * the binding pattern. Only a function-local `const` with no default and
   * no rest: a module-level binding is its own symbol and keeps its links.
   */
  function destructuredMember(
    at: ts.Identifier,
    symbol: ts.Symbol | undefined,
  ): Lookup | undefined {
    const element = destructuredName(at, symbol);
    if (!element || !symbol) return undefined;
    const holder = element.parent.parent;
    const name = requiredProperty(element);
    if (name === undefined) return undefined;
    const member = checker.getPropertyOfType(
      checker.getTypeAtLocation(element.parent),
      name,
    );
    if (!member?.declarations?.length) return undefined;
    if (
      ts.isVariableDeclaration(holder) &&
      holder.initializer &&
      holder.parent.flags & ts.NodeFlags.Const
    )
      return {
        symbol: member,
        receiver: holder.initializer,
        name,
        memberCall: true,
      };
    // A parameter with a written type: that type's member, as `param.name()`
    // would be, while the name is never reassigned. One that the parameter's
    // own type declares in place has no callers but those of the name.
    if (
      ts.isParameter(holder) &&
      holder.type &&
      !holder.initializer &&
      !writtenIn(holder.type, member) &&
      !reassigned(element, symbol)
    )
      return { symbol: member, name, memberCall: true, owner: holder };
    return undefined;
  }
  /** The binding of such a name. */
  function destructuredName(at: ts.Identifier, symbol: ts.Symbol | undefined) {
    const element = symbol?.declarations?.[0];
    return !ex.limited &&
      symbol &&
      symbol !== LIMIT &&
      symbol.declarations!.length === 1 &&
      element &&
      ts.isBindingElement(element) &&
      ts.isObjectBindingPattern(element.parent) &&
      !anchorOf(element) &&
      !insideWith(at)
      ? element
      : undefined;
  }
  /**
   * Why the value such a `const` is taken from is not known, where it comes
   * out of an import that was not found: the name then stands for a member no
   * one can name, and is not itself what a call through it runs.
   */
  function destructuredUnfound(
    at: ts.Identifier,
    symbol: ts.Symbol | undefined,
  ): string | undefined {
    const element = destructuredName(at, symbol);
    const holder = element?.parent.parent;
    return holder &&
      requiredProperty(element) !== undefined &&
      ts.isVariableDeclaration(holder) &&
      holder.initializer &&
      holder.parent.flags & ts.NodeFlags.Const &&
      checker.getTypeAtLocation(holder.initializer).flags & ts.TypeFlags.Any
      ? unfound(holder.initializer)
      : undefined;
  }
  /** The reason of the import that a value comes out of, if that was not
   * found: through members, calls, `await` and constants of this file. */
  function unfound(value: ts.Expression, depth = 0): string | undefined {
    let from = unwrap(value);
    for (;;) {
      if (ts.isAwaitExpression(from)) from = unwrap(from.expression);
      else if (
        ts.isPropertyAccessExpression(from) ||
        ts.isElementAccessExpression(from) ||
        ts.isNewExpression(from)
      )
        from = unwrap(from.expression);
      else if (ts.isCallExpression(from)) {
        const [specifier] = from.arguments;
        if (
          specifier &&
          (isDynamicImportCallee(from.expression) || requireForm(from))
        )
          return ex.bindingModuleReason(specifier);
        from = unwrap(from.expression);
      } else break;
    }
    if (!ts.isIdentifier(from) || depth > 16) return undefined;
    const symbol = symbolOf(from);
    if (!symbol || symbol === LIMIT) return undefined;
    if (symbol.flags & ts.SymbolFlags.Alias) return ex.bindingReason(symbol);
    const [declaration] = symbol.declarations ?? [];
    const holder =
      declaration && ts.isBindingElement(declaration)
        ? rootDeclaration(declaration)
        : declaration;
    return holder &&
      ts.isVariableDeclaration(holder) &&
      holder.initializer &&
      holder.parent.flags & ts.NodeFlags.Const &&
      holder.getSourceFile() === file
      ? unfound(holder.initializer, depth + 1)
      : undefined;
  }
  /** Whether a member is declared in place in a type as it is written. */
  const writtenIn = (type: ts.TypeNode, member: ts.Symbol) =>
    !!member.declarations?.some((declaration) =>
      ts.findAncestor(declaration, (node) => node === type),
    );
  /** Whether the function holding a parameter binding assigns to it. */
  function reassigned(element: ts.BindingElement, symbol: ts.Symbol): boolean {
    const name = (element.name as ts.Identifier).text;
    let found = false;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (
        ts.isIdentifier(node) &&
        node.text === name &&
        node !== element.name &&
        writeKind(node) &&
        checker.getSymbolAtLocation(node) === symbol
      )
        found = true;
      ts.forEachChild(node, visit);
    };
    visit(element.parent.parent.parent);
    return found;
  }
  return {
    destructuredMember,
    destructuredUnfound,
    symbolOf,
    receiverOf,
    rootOf,
    requireBindings,
    requireForm,
    lookup,
    inCheckout,
    calleeTarget,
  };
}
