// SPDX-License-Identifier: MIT
// Global names that several packages declare, but only one of them says
// anything about: the others have an interface without members, so that
// their own types can name it where the first is not there.
import ts from "typescript";

/** One declaration of a global name, and the package it is of. */
export interface OwnedDeclaration {
  readonly unit: string;
  readonly node: ts.Node;
}

const isPlainInterface = (node: ts.Node): node is ts.InterfaceDeclaration =>
  ts.isInterfaceDeclaration(node) &&
  !node.typeParameters?.length &&
  (node.modifiers ?? []).every(
    ({ kind }) => kind === ts.SyntaxKind.DeclareKeyword,
  );

/** What merges with an interface, or stands beside it as a value. */
const standsBeside = (node: ts.Node) =>
  ((ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)) &&
    !node.typeParameters?.length) ||
  ts.isVariableDeclaration(node) ||
  ts.isFunctionDeclaration(node) ||
  ts.isModuleDeclaration(node);

/** The types a class or interface names after `extends`. */
const basesOf = (node: ts.Node): ts.ExpressionWithTypeArguments[] =>
  ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)
    ? (node.heritageClauses ?? []).flatMap(({ token, types }) =>
        token === ts.SyntaxKind.ExtendsKeyword ? [...types] : [],
      )
    : [];

/**
 * Whether no two packages can contradict each other about a global name: all
 * but one declare it by interfaces that have no member, and extend nothing
 * that gives it one the remaining package does not.
 */
export function saidByOne(
  checker: ts.TypeChecker,
  declarations: readonly OwnedDeclaration[],
): boolean {
  const saying = new Set(
    declarations
      .filter(({ node }) => !(isPlainInterface(node) && !node.members.length))
      .map(({ unit }) => unit),
  );
  // Where none says anything, no one is the one the others are held against.
  if (saying.size !== 1) return false;
  const [one] = saying;
  const own = declarations.filter(({ unit }) => unit === one);
  if (!own.every(({ node }) => standsBeside(node))) return false;
  const bases = own.flatMap(({ node }) =>
    basesOf(node).map((type) => checker.getTypeAtLocation(type)),
  );
  const declares = (member: ts.Symbol) =>
    own.some(({ node }) => {
      const name = ts.getNameOfDeclaration(node as ts.Declaration);
      return !!(name && checker.getSymbolAtLocation(name))?.members?.has(
        member.escapedName,
      );
    });
  /** Whether a base brings nothing: it is named by the package itself, or
   * each member is the very one that the package has from another base. */
  const known = (type: ts.Type) =>
    bases.includes(type) ||
    (type.isClassOrInterface() &&
      !type.typeParameters?.length &&
      !type.getCallSignatures().length &&
      !type.getConstructSignatures().length &&
      !checker.getIndexInfosOfType(type).length &&
      checker
        .getPropertiesOfType(type)
        .every(
          (member) =>
            !declares(member) &&
            bases.some(
              (base) => checker.getPropertyOfType(base, member.name) === member,
            ),
        ));
  return declarations.every(
    ({ unit, node }) =>
      unit === one ||
      basesOf(node).every(
        (type) =>
          !type.typeArguments?.length && known(checker.getTypeAtLocation(type)),
      ),
  );
}
