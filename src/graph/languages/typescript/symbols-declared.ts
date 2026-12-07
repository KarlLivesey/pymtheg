// SPDX-License-Identifier: MIT
/**
 * The symbols a file declares, from its syntax alone: what extraction's visit
 * records for each node (extract-visit.ts uses `declaredAt` and
 * `skipsChildren` for that), without the checker or any link. A project's
 * first index publishes these before the long analysis, so an early answer
 * has the file's symbols; analysis then writes the file whole.
 */
import ts from "typescript";
import type { Json, SymbolDraft } from "../../types.js";
import { syntaxFailure, syntaxSource } from "./project-syntax.js";
import {
  anchorOf,
  identityOf,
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

/** Every symbol a source file declares, in the visit's order. */
export function declaredSymbols(file: ts.SourceFile): SymbolDraft[] {
  const symbols: SymbolDraft[] = [];
  const visit = (node: ts.Node): void => {
    const declared = declaredAt(node);
    if (declared) symbols.push(declared.symbol);
    if (!skipsChildren(node)) ts.forEachChild(node, visit);
  };
  visit(file);
  return symbols;
}

/** The symbols of a source text parsed alone (no program, no checker),
 * under the file name analysis gives it, which its identity is read from.
 * None for a file with a syntax error: its analysis stores it failed. */
export function outlineSource(
  path: string,
  text: string,
): SymbolDraft[] | undefined {
  const source = syntaxSource(path, text);
  // Without a byte-order mark the syntax check reads this same parse.
  const bom = text.startsWith("\uFEFF");
  if (syntaxFailure(path, text, [], bom ? undefined : source)) return undefined;
  return declaredSymbols(source);
}
