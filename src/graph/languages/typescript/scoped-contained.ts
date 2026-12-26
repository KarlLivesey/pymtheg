// SPDX-License-Identifier: MIT
// What other files can read of a function's body, by its text alone (C-38):
// an edit is inside bodies nobody sees into, or not (scoped-unseen.ts).
import ts from "typescript";

type Body = ts.FunctionLikeDeclaration & { body: ts.Block };

/**
 * A function whose callers read nothing of its body: its return type is
 * written, so neither that type nor a type predicate is inferred from it, or
 * it gives nothing back, or they see its overloads instead. Not a function
 * called where it is written (`calledInPlace`).
 */
export function closed(node: ts.Node): node is Body {
  if (!ts.isFunctionLike(node)) return false;
  const { body } = node as { body?: ts.Node };
  if (!body || !ts.isBlock(body)) return false;
  if (!node.type && !givesNothing(node as Body) && !implementsOverloads(node))
    return false;
  return !calledInPlace(node);
}
/** Whether a function is called where it is written: the compiler joins its
 * body to the flow around it. */
export function calledInPlace(node: ts.Node): boolean {
  let outer: ts.Node = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  // Any use as a callee's part (`(() => {})()`, `(function () {}).call(x)`).
  return (
    (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) &&
    (ts.isCallExpression(outer.parent) ||
      ts.isNewExpression(outer.parent) ||
      ts.isPropertyAccessExpression(outer.parent) ||
      ts.isElementAccessExpression(outer.parent)) &&
    outer.parent.expression === outer
  );
}

const APART =
  ts.ModifierFlags.Static |
  ts.ModifierFlags.Export |
  ts.ModifierFlags.Default |
  ts.ModifierFlags.Ambient;
/**
 * Whether a function or method of a class implements overloads. Callers see
 * those alone: where a body directly follows a declaration of the same symbol,
 * the compiler leaves its signature out (`getSignaturesOfSymbol`), so nobody
 * reads what it infers for it.
 */
export function implementsOverloads(node: ts.Node): boolean {
  const { parent } = node;
  const isMethod = ts.isMethodDeclaration(node) && ts.isClassLike(parent);
  if (!(isMethod || ts.isFunctionDeclaration(node)) || !node.body) return false;
  if (node.flags & ts.NodeFlags.JavaScriptFile) return false;
  const beside: readonly ts.Node[] | undefined = isMethod
    ? parent.members
    : (parent as ts.BlockLike).statements;
  const before = beside?.[beside.indexOf(node) - 1] as typeof node | undefined;
  if (before?.kind !== node.kind || before.end !== node.pos || before.body)
    return false;
  // Two names or modifiers that differ can be two symbols.
  const named = ({ name }: typeof node) =>
    name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name))
      ? name.text
      : undefined;
  const apart = (of: typeof node) => ts.getCombinedModifierFlags(of) & APART;
  return (
    named(node) !== undefined &&
    named(before) === named(node) &&
    apart(before) === apart(node)
  );
}

/**
 * Whether a function without a written type gives nothing back, whatever else
 * its body holds: `void`, or a promise of it. Only a function declaration, or
 * a class's method, constructor or setter: any other function whose end is
 * not reached is `never`. A constructor only where every property says its
 * type: its assignments give one to a property that does not.
 */
function givesNothing(node: Body): boolean {
  if (
    ts.isConstructorDeclaration(node)
      ? node.parent.members.some(
          (member) =>
            ts.isPropertyDeclaration(member) &&
            !member.type &&
            !member.initializer,
        )
      : !ts.isSetAccessor(node) &&
        !(
          (ts.isFunctionDeclaration(node) ||
            (ts.isMethodDeclaration(node) && ts.isClassLike(node.parent))) &&
          !node.asteriskToken
        )
  )
    return false;
  const returns = (at: ts.Node): boolean =>
    ts.isReturnStatement(at)
      ? !!at.expression
      : !ts.isFunctionLike(at) && !!ts.forEachChild(at, returns);
  return !returns(node.body);
}

/** Whether a text is a TypeScript module by a statement: `import.meta` in a
 * body can make one. In JavaScript the binder declares members from statements
 * in bodies. */
export const inModule = (source: ts.SourceFile): boolean =>
  !(source.flags & ts.NodeFlags.JavaScriptFile) &&
  ts.isExternalModule(source) &&
  source.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isExportAssignment(statement) ||
      (ts.canHaveModifiers(statement) &&
        ts
          .getModifiers(statement)
          ?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword)),
  );
