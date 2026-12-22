// SPDX-License-Identifier: MIT
/**
 * The symbols a file declares, from its syntax alone: what extraction's visit
 * records for each node (extract-visit.ts uses `declaredAt` and
 * `skipsChildren` for that), without the checker, and its call sites as
 * unresolved links. A project's first index publishes these before the long
 * analysis, so an early answer has the file's symbols and possible callers;
 * analysis then writes the file whole.
 */
import ts from "typescript";
import { NestingLimit } from "./nesting-limit.js";
import type {
  Json,
  LinkDraft,
  Outline,
  SourceInput,
  SymbolDraft,
} from "../../types.js";
import { syntaxFailure, syntaxSource } from "./project-syntax.js";
import {
  anchorOf,
  identityOf,
  isEntityChain,
  isEntityName,
  isJsFile,
  isScopedDeclaration,
  keyOf,
  kindOf,
  localBinding,
  nameOf,
  objectMember,
  overloadHead,
  rangeOf,
  unwrap,
} from "./symbols.js";

/** What a node declares: an object member, a local binding (a leaf), or the
 * symbol of a node that anchors one. */
export type Declared =
  | { role: "member" | "local"; symbol: SymbolDraft }
  | { role: "anchor"; symbol: SymbolDraft };

export function declaredAt(node: ts.Node): Declared | undefined {
  const anchor = anchorOf(node);
  if (!anchor) {
    // An overload's later signatures share the first one's symbol.
    const member = overloadHead(node) === node && objectMember(node);
    if (member) return { role: "member", symbol: member };
    const local = localBinding(node);
    return local && { role: "local", symbol: local };
  }
  if (anchor !== node) return undefined;
  const data: { [key: string]: Json } = {};
  if (ts.isSourceFile(node)) {
    data.declarationFile = node.isDeclarationFile;
    data.javascript = isJsFile(node);
  }
  if (isScopedDeclaration(node)) data.scoped = true;
  return {
    role: "anchor",
    symbol: {
      key: keyOf(node),
      name: nameOf(node),
      kind: kindOf(node),
      identity: identityOf(node),
      range: rangeOf(node),
      ...(Object.keys(data).length ? { data } : {}),
    },
  };
}

/** Nodes whose children the visit leaves alone: module imports, exports and
 * export assignments of a name, whose names it reads as the node's links. */
export function skipsChildren(node: ts.Node): boolean {
  return (
    (ts.isImportDeclaration(node) &&
      ts.isStringLiteralLike(node.moduleSpecifier)) ||
    ts.isExportDeclaration(node) ||
    (ts.isExportAssignment(node) && isEntityName(unwrap(node.expression))) ||
    ts.isImportEqualsDeclaration(node)
  );
}

/**
 * A call site as extraction spells it (extract-calls.ts callLink, the callee
 * at extract-lookup.ts calleeTarget), from syntax alone: no target, so a
 * query lists it only as a possible caller (command-possible.ts).
 */
function callSite(
  file: ts.SourceFile,
  owner: string,
  callee: ts.Expression,
  extra: { [key: string]: Json } = {},
): LinkDraft {
  const expression = unwrap(callee);
  const targetName = isEntityChain(expression)
    ? expression.getText(file)
    : ts.isPropertyAccessExpression(expression)
      ? `(expression).${expression.name.text}`
      : "(expression)";
  const at = ts.isPropertyAccessExpression(expression)
    ? expression.name
    : ts.isElementAccessExpression(expression) ||
        ts.isIdentifier(expression) ||
        expression.kind === ts.SyntaxKind.SuperKeyword
      ? expression
      : callee;
  return {
    sourceKey: owner,
    kind: "calls",
    targetName,
    range: { start: at.getStart(file), end: at.end },
    ...(Object.keys(extra).length ? { data: extra } : {}),
  };
}

/**
 * Every symbol a source file declares, in the visit's order, and its call
 * sites, each from the innermost anchor around it, as extraction's visit
 * gives them their owner.
 */
export function declaredSymbols(file: ts.SourceFile): Outline {
  const symbols: SymbolDraft[] = [];
  const links: LinkDraft[] = [];
  const visit = (node: ts.Node, owner: string): void => {
    const declared = declaredAt(node);
    if (declared) symbols.push(declared.symbol);
    const anchor = anchorOf(node);
    if (anchor) owner = keyOf(anchor);
    if (
      ts.isCallExpression(node) &&
      node.expression.kind !== ts.SyntaxKind.ImportKeyword
    )
      links.push(callSite(file, owner, node.expression));
    else if (ts.isNewExpression(node))
      links.push(callSite(file, owner, node.expression, { construct: true }));
    if (!skipsChildren(node))
      ts.forEachChild(node, (child) => visit(child, owner));
  };
  visit(file, keyOf(file));
  return { symbols, links };
}

/** The symbols and call sites of a source text parsed alone (no program,
 * no checker), under the file name analysis gives it, which its identity is
 * read from. None for a file with a syntax error: its analysis stores it
 * failed. Also loaded by parse-pool.ts workers (`outlineMany`). */
export function outlineSource({
  path,
  text,
}: SourceInput): Outline | undefined {
  let source: ts.SourceFile;
  try {
    source = syntaxSource(path, text);
  } catch (error) {
    // Past the nesting limit: failed, as a file with a syntax error is.
    if (error instanceof NestingLimit) return undefined;
    throw error;
  }
  // Without a byte-order mark the syntax check reads this same parse.
  const bom = text.startsWith("\uFEFF");
  if (syntaxFailure(path, text, [], bom ? undefined : source)) return undefined;
  return declaredSymbols(source);
}
