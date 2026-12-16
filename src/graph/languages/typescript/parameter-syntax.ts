// SPDX-License-Identifier: MIT
import ts from "typescript";

/** An explicit `this` has no slot in call arguments or compiler signature parameters. */
export function argumentParameters(
  signature: ts.SignatureDeclaration,
): readonly ts.ParameterDeclaration[] {
  const { parameters } = signature;
  const first = parameters[0]?.name;
  return first && ts.isIdentifier(first) && first.text === "this"
    ? parameters.slice(1)
    : parameters;
}

export function parameterForArgument(
  signature: ts.SignatureDeclaration,
  index: number,
): ts.ParameterDeclaration | undefined {
  const parameters = argumentParameters(signature);
  const last = parameters.at(-1);
  return parameters[index] ?? (last?.dotDotDotToken ? last : undefined);
}
