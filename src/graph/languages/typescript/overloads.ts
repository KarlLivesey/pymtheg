// SPDX-License-Identifier: MIT
// Which signatures of a callee a call's arguments leave to choose from.
import ts from "typescript";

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
): readonly ts.Signature[] {
  if (signatures.length < 2 || ts.isTaggedTemplateExpression(call))
    return signatures;
  return signatures.filter(
    ({ declaration }) =>
      !declaration ||
      ts.isJSDocSignature(declaration) ||
      (mayAccept(checker, declaration, call) &&
        predicatesGiven(checker, declaration, call)),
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
      given
        .getCallSignatures()
        .some((signature) => checker.getTypePredicateOfSignature(signature))
    );
  });
}

/** Whether a declaration's signature could accept the call's arguments. */
export function mayAccept(
  checker: ts.TypeChecker,
  declaration: ts.Declaration,
  call: ts.CallExpression | ts.NewExpression,
): boolean {
  if (!ts.isFunctionLike(declaration) || declaration.typeParameters?.length)
    return true;
  const signature = checker.getSignatureFromDeclaration(declaration);
  if (!signature || signature.typeParameters?.length) return true;
  const parameters = declaration.parameters.filter(
    (parameter) =>
      !(ts.isIdentifier(parameter.name) && parameter.name.text === "this"),
  );
  if (parameters.some((parameter) => parameter.dotDotDotToken)) return true;
  const args = call.arguments ?? [];
  if (args.some(ts.isSpreadElement)) return true;
  const required = parameters.filter(
    (parameter) => !parameter.questionToken && !parameter.initializer,
  ).length;
  if (args.length < required || args.length > parameters.length) return false;
  return args.every((argument, index) => {
    const parameter = parameters[index]!;
    const symbol = checker.getSymbolAtLocation(parameter.name);
    if (!symbol || !ts.isIdentifier(parameter.name)) return true;
    return checker.isTypeAssignableTo(
      checker.getTypeAtLocation(argument),
      checker.getTypeOfSymbolAtLocation(symbol, parameter),
    );
  });
}
