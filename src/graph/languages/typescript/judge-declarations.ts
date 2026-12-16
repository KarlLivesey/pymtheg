// SPDX-License-Identifier: MIT
import ts from "typescript";
import {
  type Judged,
  type Env,
  DENY_DECLARATION,
  DENY_CONTEXTUAL,
  CLEAN,
  EMPTY,
  NONE,
  failed,
  table,
  kindName,
  HANDLED,
} from "./judge-model.js";
import { type JudgeScope } from "./judge-scope.js";
import {
  argumentParameters,
  parameterForArgument,
} from "./parameter-syntax.js";

// ---------------- declarations ----------------
interface DeclarationContext {
  env: Env;
  self?: Judged | undefined;
  at?: ts.Node | undefined;
}
interface ContextualContext {
  index: number;
  child?: ts.Node | undefined;
}

/** Declarations and contextually typed parameters. */
export function createJudgeDeclarations(
  judge: JudgeScope,
): Pick<JudgeScope, "declaration" | "callSignatures"> {
  const { checker } = judge;
  function declaration(
    node: ts.Node,
    env: Env,
    self: Judged | undefined,
    at?: ts.Node,
  ): Judged {
    const handler = DECLARATIONS.get(node.kind);
    return handler
      ? handler(node, { env, self, at })
      : judge.unhandled(DENY_DECLARATION, "declaration", kindName(node.kind));
  }
  const declaredType = (
    node: ts.Node & { type?: ts.TypeNode | undefined },
    context: DeclarationContext,
  ): Judged | undefined => {
    const annotation = node.type ?? ts.getJSDocType(node);
    return annotation
      ? judge.type(annotation, {
          env: context.env,
          self: context.self,
          visiting: NONE,
          at: context.at,
        })
      : undefined;
  };
  const functionValue = (
    node: ts.Node,
    context: DeclarationContext,
  ): Judged => {
    const symbol =
      (node as { symbol?: ts.Symbol }).symbol ??
      ((node as unknown as { name?: ts.Node }).name &&
        judge.symbolAt((node as unknown as { name: ts.Node }).name));
    const decls = (symbol?.declarations?.filter(ts.isFunctionLike) ?? [
      node,
    ]) as ts.SignatureDeclaration[];
    return { k: "function", decls, env: context.env, self: context.self };
  };
  const DECLARATIONS = table<ts.Node, DeclarationContext>({
    VariableDeclaration: (node, context) => {
      const variable = node as ts.VariableDeclaration;
      const declared = declaredType(variable, context);
      if (declared) return declared;
      if (variable.initializer) return judge.expression(variable.initializer);
      const statement = variable.parent?.parent;
      if (statement && ts.isForOfStatement(statement))
        return judge.elementOf(judge.expression(statement.expression));
      if (statement && ts.isForInStatement(statement)) return CLEAN;
      if (ts.isCatchClause(variable.parent)) return CLEAN;
      return judge.unhandled(
        DENY_DECLARATION,
        "declaration",
        "VariableDeclaration without a type or initialiser",
      );
    },
    Parameter: (node, context) => {
      const parameter = node as ts.ParameterDeclaration;
      const declared = declaredType(parameter, context);
      if (declared) return declared;
      if (parameter.initializer) return judge.expression(parameter.initializer);
      if (parameter.dotDotDotToken) return CLEAN;
      return contextual(parameter);
    },
    BindingElement: (node) => bindingElement(node as ts.BindingElement),
    PropertyDeclaration: (node, context) => {
      const property = node as ts.PropertyDeclaration;
      return (
        declaredType(property, context) ??
        (property.initializer ? judge.expression(property.initializer) : CLEAN)
      );
    },
    PropertySignature: (node, context) => declaredType(node, context) ?? CLEAN,
    PropertyAssignment: (node) =>
      judge.expression((node as ts.PropertyAssignment).initializer),
    ShorthandPropertyAssignment: (node) => {
      const symbol = checker.getShorthandAssignmentValueSymbol(node);
      return symbol
        ? judge.valueOf(judge.resolved(symbol), EMPTY, undefined, node)
        : CLEAN;
    },
    MethodDeclaration: functionValue,
    MethodSignature: functionValue,
    FunctionDeclaration: functionValue,
    FunctionExpression: functionValue,
    ArrowFunction: functionValue,
    GetAccessor: (node, context) => {
      const accessor = node as ts.GetAccessorDeclaration;
      return declaredType(accessor, context) ?? judge.returnsOf(accessor);
    },
    IndexSignature: (node, context) => declaredType(node, context) ?? CLEAN,
    EnumMember: () => CLEAN,
    EnumDeclaration: () => CLEAN,
    ClassDeclaration: (node) => {
      const symbol = (node as { symbol?: ts.Symbol }).symbol;
      return symbol ? { k: "static", symbol } : CLEAN;
    },
    ClassExpression: (node) => {
      const symbol = (node as { symbol?: ts.Symbol }).symbol;
      return symbol ? { k: "static", symbol } : CLEAN;
    },
    ModuleDeclaration: (node) => {
      const symbol = (node as { symbol?: ts.Symbol }).symbol;
      return symbol ? { k: "static", symbol } : CLEAN;
    },
    SourceFile: (node) => {
      const symbol = (node as { symbol?: ts.Symbol }).symbol;
      return symbol ? { k: "static", symbol } : CLEAN;
    },
  });
  HANDLED.declarations = [...DECLARATIONS.keys()].map(kindName);
  function bindingElement(node: ts.BindingElement): Judged {
    const pattern = node.parent;
    const holder = pattern.parent;
    const source = ts.isBindingElement(holder)
      ? bindingElement(holder)
      : declaration(holder, EMPTY, undefined);
    let value: Judged;
    if (ts.isObjectBindingPattern(pattern)) {
      if (node.dotDotDotToken)
        return source.k === "clean" ? CLEAN : failed("an object rest pattern");
      const key = node.propertyName ?? node.name;
      if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key))
        return failed("a computed destructuring key");
      let declarations: readonly ts.Declaration[];
      try {
        declarations =
          checker.getPropertyOfType(judge.typeAt(pattern), key.text)
            ?.declarations ?? [];
      } catch (error) {
        judge.overflow(error);
        declarations = [];
      }
      value = judge.memberOf(source, declarations, key.text, node);
    } else {
      const index = pattern.elements.indexOf(node);
      value = node.dotDotDotToken
        ? source
        : source.k === "tuple"
          ? judge.tupleElement(source, index)
          : judge.elementOf(source);
    }
    return node.initializer
      ? judge.join([value, judge.expression(node.initializer)])
      : value;
  }

  // ---------------- contextual parameters ----------------
  function contextual(parameter: ts.ParameterDeclaration): Judged {
    const fn = parameter.parent;
    const index = argumentParameters(fn).indexOf(parameter);
    if (index < 0) return CLEAN;
    if (!ts.isFunctionExpression(fn) && !ts.isArrowFunction(fn))
      // A declared function's or class method's own parameters are not
      // contextually typed (implicitly any); an object literal's method's are.
      return ts.isFunctionDeclaration(fn) ||
        (ts.isMethodDeclaration(fn) &&
          !ts.isObjectLiteralExpression(fn.parent)) ||
        ts.isConstructorDeclaration(fn) ||
        ts.isAccessor(fn)
        ? CLEAN
        : judge.unhandled(DENY_CONTEXTUAL, "contextual", kindName(fn.kind));
    let holder: ts.Node = fn.parent;
    let child: ts.Node = fn;
    while (ts.isParenthesizedExpression(holder)) {
      child = holder;
      holder = holder.parent;
    }
    const handler = CONTEXTS.get(holder.kind);
    return handler
      ? handler(holder, { index, child })
      : judge.unhandled(DENY_CONTEXTUAL, "contextual", kindName(holder.kind));
  }
  const callContext = (node: ts.Node, context: ContextualContext): Judged => {
    const call = node as ts.CallExpression | ts.NewExpression;
    const argumentIndex = (
      (call.arguments ?? []) as readonly ts.Node[]
    ).indexOf(context.child as ts.Node);
    if (argumentIndex < 0)
      return judge.unhandled(DENY_CONTEXTUAL, "contextual", "callee position");
    const parameterType = judge.parameterTypeAt(call, argumentIndex);
    return parameterOf(parameterType, context.index);
  };
  const CONTEXTS = table<ts.Node, ContextualContext>({
    CallExpression: callContext,
    NewExpression: callContext,
    VariableDeclaration: (node, context) => {
      const variable = node as ts.VariableDeclaration;
      if (!variable.type) return CLEAN; // no contextual type: implicitly any
      return parameterOf(
        judge.type(variable.type, { env: EMPTY, visiting: NONE }),
        context.index,
      );
    },
    PropertyDeclaration: (node, context) => {
      const property = node as ts.PropertyDeclaration;
      if (!property.type) return CLEAN;
      return parameterOf(
        judge.type(property.type, { env: EMPTY, visiting: NONE }),
        context.index,
      );
    },
    ExpressionStatement: () => CLEAN,
  });
  HANDLED.contextual = [...CONTEXTS.keys()].map(kindName);
  function parameterOf(fn: Judged, index: number): Judged {
    switch (fn.k) {
      case "failed":
      case "clean":
        return fn;
      case "function": {
        const signature = fn.decls[0];
        if (!signature)
          return judge.unhandled(DENY_CONTEXTUAL, "contextual", "no signature");
        const parameter = parameterForArgument(signature, index);
        if (!parameter?.type) return CLEAN;
        const judged = judge.type(parameter.type, {
          env: fn.env,
          self: fn.self,
          visiting: NONE,
        });
        return parameter.dotDotDotToken ? judge.elementOf(judged) : judged;
      }
      case "union": {
        const callable = fn.parts.filter(
          (part) =>
            part.k === "function" ||
            part.k === "failed" ||
            ((part.k === "object" || part.k === "literal") &&
              !!callSignatures(part).length),
        );
        return callable.length
          ? judge.join(callable.map((part) => parameterOf(part, index)))
          : judge.unhandled(DENY_CONTEXTUAL, "contextual", "no function type");
      }
      case "object":
      case "literal": {
        const signatures = callSignatures(fn);
        return signatures.length
          ? parameterOf(
              {
                k: "function",
                decls: signatures,
                env: fn.env,
                self: fn,
              },
              index,
            )
          : judge.unhandled(DENY_CONTEXTUAL, "contextual", `object ${fn.k}`);
      }
      default:
        return judge.unhandled(DENY_CONTEXTUAL, "contextual", fn.k);
    }
  }
  function callSignatures(
    judged: Judged & { k: "object" | "literal" },
  ): ts.SignatureDeclaration[] {
    if (judged.k === "literal")
      return judged.node.members.filter(ts.isCallSignatureDeclaration);
    return (judged.symbol.declarations ?? []).flatMap((declaration) =>
      ts.isInterfaceDeclaration(declaration)
        ? declaration.members.filter(ts.isCallSignatureDeclaration)
        : [],
    );
  }
  return { declaration, callSignatures };
}
