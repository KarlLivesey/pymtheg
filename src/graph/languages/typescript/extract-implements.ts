// SPDX-License-Identifier: MIT
import ts from "typescript";
import { staticName } from "./object-producers.js";
import { isFunctionLike } from "./symbols-syntax.js";
import { type Extraction, type ExtractionState } from "./extract-context.js";

/**
 * Implements links from object-literal function values: a method or
 * function-valued property of an object literal whose contextual type (the
 * written type it is checked against: an annotation, a parameter, a declared
 * return) declares that member gets an `implements` link to the declaration,
 * as a class method implements an interface method. A call through the
 * declared member names the declaration; this link names the value.
 */
export function objectImplements(state: ExtractionState) {
  const ex = state as Extraction;
  const { checker } = state;

  function memberImplements(sourceKey: string, node: ts.Node): void {
    if (ex.limited) return;
    const literal = node.parent;
    if (
      !literal ||
      !ts.isObjectLiteralExpression(literal) ||
      !(
        ts.isMethodDeclaration(node) ||
        (ts.isPropertyAssignment(node) && isFunctionLike(node.initializer))
      )
    )
      return;
    const name = staticName(node.name);
    const contextual = name !== undefined && checker.getContextualType(literal);
    // A union's arm is chosen by the literal's shape: not followed.
    if (!contextual || contextual.isUnion()) return;
    const property = checker.getPropertyOfType(contextual, name);
    const declarations = property?.declarations ?? [];
    // The literal's own type (no written context) declares nothing else.
    if (
      !property ||
      !declarations.length ||
      declarations.some(
        (declaration) =>
          declaration === node ||
          ts.isObjectLiteralExpression(declaration.parent),
      )
    )
      return;
    // With no known target the link says nothing: withheld.
    const found = ex.targetsOf(property, "any");
    if (found.targets.length || found.libraryFacts?.length)
      ex.link(sourceKey, "implements", name, node.name, found);
  }
  return { memberImplements };
}
