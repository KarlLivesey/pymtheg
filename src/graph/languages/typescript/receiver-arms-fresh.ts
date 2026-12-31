// SPDX-License-Identifier: MIT
/** Shared checks for fresh instances supplied to untyped receivers. */
import ts from "typescript";
import { identifiersNamed } from "./identifier-index.js";
import { declarationsOf, noteRead, type Walk } from "./receiver-arms-walk.js";

/** A direct module binding, possibly imported. Function and class names
 * are live bindings, so a write anywhere in their module rules them out. */
export function stableDeclaration(w: Walk, name: ts.Expression) {
  if (!ts.isIdentifier(name)) return undefined;
  let symbol = w.checker.getSymbolAtLocation(name);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
    if (
      !symbol.declarations?.every(
        (d) => ts.isImportSpecifier(d) || ts.isImportClause(d),
      )
    )
      return undefined;
    symbol = w.checker.getAliasedSymbol(symbol);
  }
  const declarations = declarationsOf(symbol);
  const [own] = declarations;
  if (
    declarations.length !== 1 ||
    !own ||
    !(ts.isFunctionDeclaration(own) || ts.isClassDeclaration(own)) ||
    !own.name ||
    !ts.isSourceFile(own.parent) ||
    !ts.isExternalModule(own.parent)
  )
    return undefined;
  if (
    ts.isClassDeclaration(own) &&
    (own.heritageClauses ||
      ts.getDecorators(own)?.length ||
      ts.getCombinedModifierFlags(own) & ts.ModifierFlags.Export)
  )
    return undefined;
  for (const node of identifiersNamed(own.parent, [own.name.text, "eval"])) {
    if (node.text === "eval" || w.isWrite(node)) return undefined;
    // An alias or prototype access could change the instance's methods.
    if (
      ts.isClassDeclaration(own) &&
      node !== own.name &&
      !(ts.isNewExpression(node.parent) && node.parent.expression === node)
    )
      return undefined;
  }
  return own;
}

/** A constructor can return another object. Methods can also replace
 * one another, either directly or by handing the receiver to a writer. */
export function preservesMethods(
  w: Walk,
  members: readonly (ts.ClassElement | ts.ObjectLiteralElementLike)[],
  called: ReadonlySet<string>,
  usage: "callback" | "chain" = "callback",
): boolean {
  const methods = new Set<string>();
  for (const member of members) {
    noteRead(member);
    if (ts.isConstructorDeclaration(member)) continue;
    if (
      !ts.isMethodDeclaration(member) ||
      !ts.isIdentifier(member.name) ||
      ts.getDecorators(member)?.length ||
      methods.has(member.name.text)
    )
      return false;
    methods.add(member.name.text);
  }
  for (const name of called) if (!methods.has(name)) return false;
  return members.every((member) => {
    function unsafe(node: ts.Node): boolean {
      if (
        ts.isReturnStatement(node) &&
        node.expression &&
        ts.isConstructorDeclaration(member)
      )
        return true;
      // A second call through this or super can expose another result
      // instance. A constructor can change its prototype via new.target.
      if (
        usage === "chain" &&
        (node.kind === ts.SyntaxKind.ThisKeyword ||
          node.kind === ts.SyntaxKind.SuperKeyword ||
          (ts.isMetaProperty(node) &&
            node.keywordToken === ts.SyntaxKind.NewKeyword))
      )
        return true;
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        const access = node.parent;
        return (
          !ts.isPropertyAccessExpression(access) ||
          access.name.text === "__proto__" ||
          access.name.text === "constructor" ||
          ts.isDeleteExpression(access.parent) ||
          (methods.has(access.name.text) && !!w.isWrite(access))
        );
      }
      return !!ts.forEachChild(node, unsafe);
    }
    return !unsafe(member);
  });
}
