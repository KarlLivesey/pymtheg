// SPDX-License-Identifier: MIT
// Whether an edit stays inside function bodies no other file can see into,
// decided from the two texts alone (C-38). Where it does, the checker
// surface (scoped-checker.ts) is the same in every program, so a scoped
// analysis need not build each loading program twice to compare it.
import ts from "typescript";

type Body = ts.FunctionLikeDeclaration & { body: ts.Block };

/**
 * A function whose callers read nothing of its body: its return type is
 * written, so neither that type nor a type predicate is inferred from it, or
 * it gives nothing back, or they see its overloads instead. Not a function called where it is written, whose
 * body the compiler joins to the flow around it.
 */
function closed(node: ts.Node): node is Body {
  if (!ts.isFunctionLike(node)) return false;
  const { body } = node as { body?: ts.Node };
  if (!body || !ts.isBlock(body)) return false;
  if (!node.type && !givesNothing(node as Body) && !implementsOverloads(node))
    return false;
  let outer: ts.Node = node;
  while (ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
  // Any use as a callee's part (`(() => {})()`, `(function () {}).call(x)`).
  return !(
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
    ? (parent as ts.ClassLikeDeclaration).members
    : (parent as ts.BlockLike).statements;
  const before = beside?.[beside.indexOf(node) - 1];
  // Two names or modifiers that differ can be two symbols.
  const named = (name: ts.Node | undefined) =>
    name && (ts.isIdentifier(name) || ts.isPrivateIdentifier(name))
      ? name.text
      : undefined;
  return (
    before?.kind === node.kind &&
    before.end === node.pos &&
    !(before as typeof node).body &&
    named(node.name) !== undefined &&
    named((before as typeof node).name) === named(node.name) &&
    ((ts.getCombinedModifierFlags(before as typeof node) ^
      ts.getCombinedModifierFlags(node)) &
      APART) ===
      0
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

/**
 * Whether two texts of one TypeScript module have the same tokens outside
 * the bodies of its outermost `closed` functions. The caller has compared
 * their syntactic surfaces (scoped.ts), which hold what the whole-program
 * scans read inside bodies, each in the scopes that give its names meaning.
 */
export function containedEdit(
  before: ts.SourceFile,
  after: ts.SourceFile,
): boolean {
  // In JavaScript the binder declares members from statements in bodies.
  // A module by a statement: `import.meta` in a body can make one.
  for (const source of [before, after])
    if (
      source.flags & ts.NodeFlags.JavaScriptFile ||
      !ts.isExternalModule(source) ||
      !source.statements.some(
        (statement) =>
          ts.isImportDeclaration(statement) ||
          ts.isExportDeclaration(statement) ||
          ts.isExportAssignment(statement) ||
          (ts.canHaveModifiers(statement) &&
            ts
              .getModifiers(statement)
              ?.some((item) => item.kind === ts.SyntaxKind.ExportKeyword)),
      )
    )
      return false;
  /** `open`: no function encloses the nodes yet. */
  const same = (a: ts.Node, b: ts.Node, open: boolean): boolean => {
    if (a.kind !== b.kind) return false;
    const skip = open && closed(a) && closed(b);
    const inside = open && !(ts.isFunctionLike(a) && !skip);
    const left = a.getChildren(before);
    const right = b.getChildren(after);
    if (left.length !== right.length) return false;
    if (!left.length) return a.getText(before) === b.getText(after);
    return left.every(
      (child, index) =>
        (skip && child === a.body) || same(child, right[index]!, inside),
    );
  };
  return same(before, after, true);
}
