// SPDX-License-Identifier: MIT
// Which signatures of a callee a call's arguments leave to choose from.
import ts from "typescript";
import { argumentParameters } from "./parameter-syntax.js";

type CallLike =
  | ts.CallExpression
  | ts.NewExpression
  | ts.TaggedTemplateExpression;

/** The signatures a call chooses from, for each part of a union callee. */
export function signaturesCalled(
  checker: ts.TypeChecker,
  call: CallLike,
): (readonly ts.Signature[])[] {
  const kind = ts.isNewExpression(call)
    ? ts.SignatureKind.Construct
    : ts.SignatureKind.Call;
  const callee = checker.getTypeAtLocation(
    ts.isTaggedTemplateExpression(call) ? call.tag : call.expression,
  );
  return (callee.isUnion() ? callee.types : [callee]).map((part) =>
    checker.getSignaturesOfType(part, kind),
  );
}

/** The signatures that could accept the call's arguments. */
export function acceptingOverloads(
  checker: ts.TypeChecker,
  signatures: readonly ts.Signature[],
  call: CallLike,
  /**
   * Whether the compiler's no says nothing, for what is given and the type
   * its parameter is written with.
   */
  open: (value: ts.Node, taken: ts.TypeNode | undefined) => boolean,
): readonly ts.Signature[] {
  if (signatures.length < 2 || ts.isTaggedTemplateExpression(call))
    return signatures;
  return signatures.filter(
    ({ declaration }) =>
      !declaration ||
      ts.isJSDocSignature(declaration) ||
      (mayAccept(checker, declaration, call, open) &&
        predicatesGiven(checker, declaration, call, open)),
  );
}

/**
 * Whether every callback a declaration wants as a type predicate can be one:
 * `filter(isJob)` can, `filter((job) => job.ready)` cannot.
 */
function predicatesGiven(
  checker: ts.TypeChecker,
  declaration: ts.SignatureDeclaration,
  call: ts.CallExpression | ts.NewExpression,
  open: (value: ts.Node, taken: ts.TypeNode) => boolean,
): boolean {
  return declaration.parameters.every(({ type }, index) => {
    const argument = call.arguments?.[index];
    if (
      !argument ||
      !type ||
      !ts.isFunctionTypeNode(type) ||
      !ts.isTypePredicateNode(type.type)
    )
      return true;
    const given = checker.getTypeAtLocation(argument);
    return (
      !!(given.flags & ts.TypeFlags.Any) ||
      given.getCallSignatures().some(
        (signature) =>
          !!checker.getTypePredicateOfSignature(signature) ||
          // The compiler sees no predicate over a type it could not read.
          signature.parameters.some(
            ({ valueDeclaration }) =>
              valueDeclaration && open(valueDeclaration, type),
          ),
      )
    );
  });
}

/** Whether a written type names a type parameter, or `this`. */
export const namesTypeParameter = (
  checker: ts.TypeChecker,
  node: ts.Node,
): boolean =>
  node.kind === ts.SyntaxKind.ThisType ||
  (ts.isTypeReferenceNode(node) &&
    !!(checker.getTypeAtLocation(node).flags & ts.TypeFlags.TypeParameter)) ||
  !!ts.forEachChild(
    node,
    (child) => namesTypeParameter(checker, child) || undefined,
  );

/**
 * Whether a declaration's signature could accept the call's arguments. With
 * `open`, a generic one too is asked for their number, and for each argument
 * whose parameter names no type parameter.
 */
export function mayAccept(
  checker: ts.TypeChecker,
  declaration: ts.Declaration,
  call: ts.CallExpression | ts.NewExpression,
  open?: (value: ts.Node, taken: ts.TypeNode | undefined) => boolean,
): boolean {
  if (!ts.isFunctionLike(declaration)) return true;
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (
    !open &&
    (declaration.typeParameters?.length || signature?.typeParameters?.length)
  )
    return true;
  if (!signature) return true;
  const parameters = argumentParameters(declaration);
  const rest = parameters.some((parameter) => parameter.dotDotDotToken);
  if (rest && !open) return true;
  const args = call.arguments ?? [];
  if (args.some(ts.isSpreadElement)) return true;
  const required = parameters.filter(
    (parameter) =>
      !parameter.questionToken &&
      !parameter.initializer &&
      !parameter.dotDotDotToken,
  ).length;
  if (args.length < required || (!rest && args.length > parameters.length))
    return false;
  return args.every((argument, index) => {
    const parameter = parameters[index];
    if (!parameter || parameter.dotDotDotToken) return true;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    if (!symbol || !ts.isIdentifier(parameter.name)) return true;
    if (open && parameter.type && namesTypeParameter(checker, parameter.type))
      return true;
    return (
      checker.isTypeAssignableTo(
        checker.getTypeAtLocation(argument),
        checker.getTypeOfSymbolAtLocation(symbol, parameter),
      ) || !!open?.(argument, parameter.type)
    );
  });
}
