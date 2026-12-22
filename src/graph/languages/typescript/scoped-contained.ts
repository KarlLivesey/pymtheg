// SPDX-License-Identifier: MIT
// Whether an edit stays inside function bodies no other file can see into,
// decided from the two texts alone (C-38). Where it does, the checker
// surface (scoped-checker.ts) is the same in every program, so a scoped
// analysis need not build each loading program twice to compare it.
import ts from "typescript";

const { bindSourceFile } = ts as unknown as {
  bindSourceFile?: (file: ts.SourceFile, options: ts.CompilerOptions) => void;
};
if (!bindSourceFile)
  throw Error("The pinned TypeScript compiler no longer exposes its binder");

type Body = ts.FunctionLikeDeclaration & { body: ts.Block };

/**
 * A function whose callers read nothing of its body: its return type is
 * written, so neither that type nor a type predicate is inferred from it.
 * Not a constructor (it has no return type; its assignments type the class's
 * properties), nor a function called where it is written, whose body the
 * compiler joins to the flow around it.
 */
function closed(node: ts.Node): node is Body {
  if (!ts.isFunctionLike(node) || !node.type) return false;
  const { body } = node as { body?: ts.Node };
  if (!body || !ts.isBlock(body)) return false;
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

/** Whether the end of each function with a body is reachable, in source order. */
function implicitReturns(source: ts.SourceFile): string {
  bindSourceFile!(source, {});
  const out: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && (node as { body?: ts.Node }).body)
      out.push(
        `${node.kind} ${node.flags & ts.NodeFlags.HasImplicitReturn ? 1 : 0}`,
      );
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out.join(",");
}

/**
 * Whether two texts of one TypeScript module have the same tokens outside
 * the bodies of its outermost `closed` functions, and the same functions
 * whose end is reachable (object-producers.ts reads that from every file).
 * The caller has compared their syntactic surfaces, which hold what the
 * whole-program scans read inside bodies: imports, returns, writes. Both
 * sources are parsed for this comparison alone: they are bound here.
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
        (skip && child === (a as Body).body) ||
        same(child, right[index]!, inside),
    );
  };
  return (
    same(before, after, true) &&
    implicitReturns(before) === implicitReturns(after)
  );
}
