// SPDX-License-Identifier: MIT
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";
import {
  type Judged,
  type Env,
  DENY_CALL,
  FAILED_PARAMETER_OVERLOADS,
  SAME_CLASS_OVERLOADS,
  CLEAN,
  EMPTY,
  NONE,
  failed,
} from "./judge-model.js";
import { type JudgeScope } from "./judge-scope.js";

// ---------------- calls ----------------
interface Prepared {
  decl: ts.SignatureDeclaration;
  env: Env;
  self?: Judged | undefined;
}
type Call = ts.CallExpression | ts.NewExpression | ts.TaggedTemplateExpression;

/** Calls: signature choice, overloads and return values. */
export function createJudgeCalls(
  judge: JudgeScope,
): Pick<
  JudgeScope,
  | "callExpression"
  | "newExpression"
  | "invoke"
  | "returnsOf"
  | "parameterTypeAt"
> {
  const { checker, input } = judge;
  const prepared = new Map<ts.Node, Prepared | Judged>();
  function callExpression(node: ts.CallExpression): Judged {
    if (isDynamicImportCallee(node.expression)) {
      const specifier = node.arguments[0];
      if (specifier && input.failedModule(specifier))
        return failed("a dynamic import of the failed file");
      return judge.fromType(judge.typeAt(node));
    }
    return invoke(judge.expression(node.expression), node, false);
  }
  function newExpression(node: ts.NewExpression): Judged {
    return invoke(judge.expression(node.expression), node, true);
  }
  const argumentsOf = (call: Call): readonly ts.Expression[] =>
    ts.isTaggedTemplateExpression(call) ? [] : (call.arguments ?? []);
  function invoke(callee: Judged, call: Call, construct: boolean): Judged {
    const prepared = prepare(callee, call, construct);
    if (!("decl" in prepared)) return prepared;
    return returnOf(prepared, call, construct);
  }
  /** The signature a call takes and its environment, or the call's judgement. */
  function prepare(
    callee: Judged,
    call: Call,
    construct: boolean,
  ): Prepared | Judged {
    const known = prepared.get(call);
    if (known) return known;
    const result = judge.settled(judge.flight, () =>
      prepareUncached(callee, call, construct),
    );
    if (result.final) prepared.set(call, result.value);
    return result.value;
  }
  function prepareUncached(
    callee: Judged,
    call: Call,
    construct: boolean,
  ): Prepared | Judged {
    switch (callee.k) {
      case "failed":
      case "clean":
        return callee;
      case "checked": {
        // C-60 review: the checker picks among several signatures by the
        // arguments' types; with a tainted argument that pick is not
        // trusted.
        const kinds = construct
          ? ts.SignatureKind.Construct
          : ts.SignatureKind.Call;
        if (
          checker.getSignaturesOfType(callee.type, kinds).length > 1 &&
          argumentsOf(call).some((argument) =>
            judge.tainted(judge.expression(argument)),
          )
        )
          return failed(
            "a call through a checked type with several signatures, with a tainted argument",
          );
        try {
          const signature = checker.getResolvedSignature(call);
          return signature
            ? judge.fromType(checker.getReturnTypeOfSignature(signature))
            : judge.unhandled(
                DENY_CALL,
                "call",
                "checked type without a signature",
              );
        } catch (error) {
          judge.overflow(error);
          return judge.unhandled(DENY_CALL, "call", "checked type");
        }
      }
      case "function":
        return chooseSignature(callee, call, callee.decls);
      case "static": {
        if (!construct || !(callee.symbol.flags & ts.SymbolFlags.Class))
          return judge.unhandled(DENY_CALL, "call", "a class or module called");
        return newClass(callee.symbol, call as ts.NewExpression);
      }
      case "object":
      case "literal": {
        const signatures = construct
          ? constructSignatures(callee)
          : judge.callSignatures(callee);
        if (!signatures.length)
          return judge.unhandled(DENY_CALL, "call", `object ${callee.k}`);
        return chooseSignature(
          {
            k: "function",
            decls: signatures,
            env: callee.env,
            self: callee,
          },
          call,
          signatures,
        );
      }
      case "union":
        // C-60: the call's memo (`prepare`) is keyed by the call alone, so
        // each part is judged uncached; caching a part's signature would
        // give every later part the first part's. The joined answer is the
        // call's, cached by the outer `prepare`.
        return judge.join(
          callee.parts.map((part) => {
            const one = prepareUncached(part, call, construct);
            return "decl" in one ? returnOf(one, call, construct) : one;
          }),
        );
      default:
        return judge.unhandled(DENY_CALL, "call", callee.k);
    }
  }
  function constructSignatures(
    judged: Judged & { k: "object" | "literal" },
  ): ts.SignatureDeclaration[] {
    if (judged.k === "literal")
      return judged.node.members.filter(ts.isConstructSignatureDeclaration);
    return (judged.symbol.declarations ?? []).flatMap((declaration) =>
      ts.isInterfaceDeclaration(declaration)
        ? declaration.members.filter(ts.isConstructSignatureDeclaration)
        : [],
    );
  }
  /** Overloads: implementation signatures do not count when overloads exist. */
  const overloadsOf = (
    decls: readonly ts.SignatureDeclaration[],
  ): readonly ts.SignatureDeclaration[] =>
    decls.length > 1
      ? decls.filter((decl) => !(decl as { body?: ts.Node }).body)
      : decls;
  function chooseSignature(
    fn: Judged & { k: "function" },
    call: Call,
    decls: readonly ts.SignatureDeclaration[],
  ): Prepared | Judged {
    if (fn.relay === "bind") return { ...fn, relay: undefined };
    const signatures = overloadsOf(decls);
    const args = argumentsOf(call);
    if (signatures.length > 1) {
      const argumentTaint =
        fn.relay === undefined &&
        args.some((argument) => judge.tainted(judge.expression(argument)));
      const parameterTaint =
        FAILED_PARAMETER_OVERLOADS &&
        signatures.some(
          (signature) => judge.signatureDependsOnFailed(signature).length > 0,
        );
      if (argumentTaint || parameterTaint || fn.relay) {
        const why = parameterTaint
          ? "the result of an overloaded callee whose parameter types depend on the failed file"
          : fn.relay
            ? `the result of ${fn.relay} on an overloaded function`
            : "the result of an overloaded callee with a tainted argument";
        const shared = SAME_CLASS_OVERLOADS
          ? sharedClass(signatures)
          : undefined;
        return shared
          ? { k: "object", symbol: shared, env: judge.failedAll(shared, why) }
          : failed(why);
      }
      let chosen: ts.Declaration | undefined;
      try {
        chosen = checker.getResolvedSignature(call)?.declaration;
      } catch (error) {
        judge.overflow(error);
        chosen = undefined;
      }
      const decl = signatures.find((signature) => signature === chosen);
      if (!decl) return failed("an overload the compiler did not choose");
      return { decl, env: fn.env, self: fn.self };
    }
    const decl = signatures[0];
    if (!decl) return judge.unhandled(DENY_CALL, "call", "no signature");
    return { decl, env: fn.env, self: fn.self };
  }
  /** R-1: every overload's declared return type is one class or interface. */
  function sharedClass(
    signatures: readonly ts.SignatureDeclaration[],
  ): ts.Symbol | undefined {
    let shared: ts.Symbol | undefined;
    for (const signature of signatures) {
      const returned = ts.isConstructorDeclaration(signature)
        ? signature.parent.name
        : signature.type && ts.isTypeReferenceNode(signature.type)
          ? signature.type.typeName
          : undefined;
      const symbol0 =
        returned &&
        judge.symbolAt(
          ts.isQualifiedName(returned) ? returned.right : returned,
        );
      if (!symbol0 || judge.seed(symbol0)) return undefined;
      const symbol = judge.resolved(symbol0);
      if (
        !(symbol.flags & (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)) ||
        (shared && shared !== symbol)
      )
        return undefined;
      shared = symbol;
    }
    return shared;
  }
  function newClass(
    symbol: ts.Symbol,
    call: ts.NewExpression,
  ): Prepared | Judged {
    const declarationOf = symbol.declarations?.find(ts.isClassLike);
    if (!declarationOf)
      return judge.unhandled(
        DENY_CALL,
        "call",
        "a class without a declaration",
      );
    const constructors = declarationOf.members.filter(
      ts.isConstructorDeclaration,
    );
    const parameters = judge.typeParametersOf(symbol);
    const instance = (env: Env): Judged => ({ k: "object", symbol, env });
    if (!constructors.length)
      return instance(
        judge.bind(
          parameters,
          call.typeArguments,
          { env: EMPTY, visiting: NONE },
          EMPTY,
        ),
      );
    const chosen = chooseSignature(
      { k: "function", decls: constructors, env: EMPTY },
      call,
      constructors,
    );
    if (!("decl" in chosen)) return chosen;
    const env = new Map<ts.Symbol, () => Judged>();
    parameters.forEach((parameter, index) => {
      const parameterSymbol = judge.symbolAt(parameter.name);
      if (!parameterSymbol) return;
      const explicit = call.typeArguments?.[index];
      env.set(
        parameterSymbol,
        judge.lazy(() =>
          explicit
            ? judge.type(explicit, { env: EMPTY, visiting: NONE })
            : inferred(parameter, chosen.decl, argumentsOf(call), env),
        ),
      );
    });
    return instance(env);
  }
  function returnOf(
    prepared: Prepared,
    call: Call,
    construct: boolean,
  ): Judged {
    const { decl, self } = prepared;
    const args = argumentsOf(call);
    const env = new Map(prepared.env);
    const explicit = call.typeArguments;
    (decl.typeParameters ?? []).forEach((parameter, index) => {
      const symbol = judge.symbolAt(parameter.name);
      if (!symbol) return;
      const given = explicit?.[index];
      env.set(
        symbol,
        judge.lazy(() =>
          given
            ? judge.type(given, { env: EMPTY, visiting: NONE })
            : inferred(parameter, decl, args, env),
        ),
      );
    });
    const declaredReturn = decl.type ?? ts.getJSDocReturnType(decl);
    if (declaredReturn)
      return judge.type(declaredReturn, {
        env,
        self,
        visiting: NONE,
        at: call,
      });
    if (construct && ts.isConstructSignatureDeclaration(decl)) return CLEAN;
    if ((decl as { body?: ts.Node }).body) {
      if (
        decl.typeParameters?.length &&
        args.some((argument) => judge.tainted(judge.expression(argument)))
      )
        return failed(
          "a generic function without a declared return type, with a tainted argument",
        );
      return returnsOf(decl);
    }
    return CLEAN;
  }
  /** A function's value when called: its returned expressions, never other statements. */
  function returnsOf(decl: ts.SignatureDeclaration): Judged {
    const body = (decl as { body?: ts.Node }).body;
    if (!body) return CLEAN;
    if ((decl as { asteriskToken?: ts.Node }).asteriskToken)
      return judge.unhandled(DENY_CALL, "call", "a generator");
    const values: Judged[] = [];
    if (!ts.isBlock(body)) values.push(judge.expression(body as ts.Expression));
    else {
      const visit = (node: ts.Node): void => {
        if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
        if (ts.isReturnStatement(node) && node.expression)
          values.push(judge.expression(node.expression));
        ts.forEachChild(node, visit);
      };
      visit(body);
    }
    const value = judge.join(values);
    const isAsync =
      (ts.getCombinedModifierFlags(decl) & ts.ModifierFlags.Async) !== 0;
    return isAsync
      ? judge.container("Promise", () => judge.awaited(value))
      : value;
  }
  /** A type argument the call does not give: from the arguments (O1). */
  function inferred(
    parameter: ts.TypeParameterDeclaration,
    decl: ts.SignatureDeclaration,
    args: readonly ts.Expression[],
    env: Env,
  ): Judged {
    const symbol = judge.symbolAt(parameter.name);
    const parts: Judged[] = [];
    const refersTo = (node: ts.TypeNode | undefined): boolean => {
      while (node && ts.isParenthesizedTypeNode(node)) node = node.type;
      return (
        !!node &&
        ts.isTypeReferenceNode(node) &&
        !node.typeArguments &&
        judge.symbolAt(
          ts.isQualifiedName(node.typeName)
            ? node.typeName.right
            : node.typeName,
        ) === symbol
      );
    };
    const mentions = (node: ts.Node): boolean => {
      let found = false;
      const visit = (child: ts.Node): void => {
        if (found) return;
        if (ts.isIdentifier(child) && judge.symbolAt(child) === symbol)
          found = true;
        else ts.forEachChild(child, visit);
      };
      visit(node);
      return found;
    };
    decl.parameters.forEach((declared, index) => {
      const annotation = declared.type;
      if (!annotation) return;
      const given = declared.dotDotDotToken
        ? args.slice(index)
        : args[index]
          ? [args[index]]
          : [];
      for (const argument of given) {
        if (refersTo(annotation)) parts.push(judge.expression(argument));
        else if (
          declared.dotDotDotToken &&
          ts.isArrayTypeNode(annotation) &&
          refersTo(annotation.elementType)
        )
          parts.push(judge.expression(argument));
        else if (
          ts.isArrayTypeNode(annotation) &&
          refersTo(annotation.elementType)
        )
          parts.push(judge.elementOf(judge.expression(argument)));
        else if (
          ts.isFunctionTypeNode(annotation) &&
          refersTo(annotation.type) &&
          (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument))
        )
          parts.push(
            argument.type
              ? judge.type(argument.type, { env: EMPTY, visiting: NONE })
              : returnsOf(argument),
          );
        else if (
          mentions(annotation) &&
          judge.tainted(judge.expression(argument))
        )
          parts.push(
            failed(
              `the type argument ${parameter.name.text} inferred from a tainted argument`,
            ),
          );
        else if (
          mentions(annotation) &&
          (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) &&
          judge.tainted(returnsOf(argument))
        )
          parts.push(
            failed(
              `the type argument ${parameter.name.text} inferred from a tainted callback`,
            ),
          );
      }
    });
    // The constraint bounds whatever is inferred (an `any` argument gives
    // the constraint itself), so it is always part of the judgement.
    if (parameter.constraint)
      parts.push(judge.type(parameter.constraint, { env, visiting: NONE }));
    if (parts.length) return judge.join(parts);
    return parameter.default
      ? judge.type(parameter.default, { env, visiting: NONE })
      : CLEAN;
  }
  /** The parameter type a call gives argument `index` (for a callback's parameters). */
  function parameterTypeAt(
    call: ts.CallExpression | ts.NewExpression,
    index: number,
  ): Judged {
    const callee = judge.expression(call.expression);
    const construct = ts.isNewExpression(call);
    // C-60: a union callee gives each part's own parameter type, joined as
    // the call's return is: the call's memo holds the joined return, never
    // one part's signature.
    if (callee.k === "union")
      return judge.join(
        callee.parts.map((part) =>
          parameterFrom(prepareUncached(part, call, construct), call, index),
        ),
      );
    return parameterFrom(prepare(callee, call, construct), call, index);
  }
  /** The parameter type a prepared call gives argument `index`. */
  function parameterFrom(
    chosen: Prepared | Judged,
    call: ts.CallExpression | ts.NewExpression,
    index: number,
  ): Judged {
    let decl: ts.SignatureDeclaration;
    let env: Env;
    let self: Judged | undefined;
    if ("decl" in chosen) {
      ({ decl, env, self } = chosen);
    } else if (chosen.k === "object" && ts.isNewExpression(call)) {
      // A constructed class: its chosen constructor under the instance's environment.
      const constructors =
        chosen.symbol.declarations
          ?.find(ts.isClassLike)
          ?.members.filter(ts.isConstructorDeclaration) ?? [];
      const overloads = overloadsOf(constructors);
      let picked: ts.Declaration | undefined;
      try {
        picked = checker.getResolvedSignature(call)?.declaration;
      } catch (error) {
        judge.overflow(error);
        picked = undefined;
      }
      const found = overloads.find((signature) => signature === picked);
      if (!found)
        return failed("a constructor overload that cannot be trusted");
      decl = found;
      env = chosen.env;
      self = chosen;
    } else return chosen;
    const fullEnv = new Map(env);
    const explicit = call.typeArguments;
    (decl.typeParameters ?? []).forEach((parameter, at) => {
      const symbol = judge.symbolAt(parameter.name);
      if (!symbol) return;
      const given = explicit?.[at];
      fullEnv.set(
        symbol,
        judge.lazy(() =>
          given
            ? judge.type(given, { env: EMPTY, visiting: NONE })
            : inferred(parameter, decl, argumentsOf(call), fullEnv),
        ),
      );
    });
    const parameter =
      decl.parameters[index] ??
      (decl.parameters.at(-1)?.dotDotDotToken
        ? decl.parameters.at(-1)
        : undefined);
    if (!parameter?.type) return CLEAN;
    const judged = judge.type(parameter.type, {
      env: fullEnv,
      self,
      visiting: NONE,
    });
    return parameter.dotDotDotToken ? judge.elementOf(judged) : judged;
  }
  return { callExpression, newExpression, invoke, returnsOf, parameterTypeAt };
}
