// SPDX-License-Identifier: MIT
// A parsed Go or Rust file as plain data. Each web-tree-sitter node property
// is a call into the parser's WebAssembly memory, and a language module asks
// the same nodes the same questions many times, so the tree is read once, by a
// cursor walk, into plain records with the same answers.
import type { Node } from "web-tree-sitter";
import type { TokenStream } from "./token-fingerprint.js";

/** One visible syntax node with the answers web-tree-sitter gives for it. */
export type SyntaxNode = {
  /** Unique within its tree. */
  id: number;
  type: string;
  startIndex: number;
  endIndex: number;
  text: string;
  isNamed: boolean;
  isMissing: boolean;
  /** The node is or contains a syntax error or a missing node. */
  hasError: boolean;
  parent: SyntaxNode | null;
  children: SyntaxNode[];
  namedChildren: SyntaxNode[];
  /** The children that fill a field: few or none where `children` is long
   * (a file's items, a block's statements). */
  fieldChildren: readonly SyntaxNode[];
  /** The field of its parent this node fills, if any. */
  field: string | undefined;
  /** Its place in its parent's `children`. */
  index: number;
};

/**
 * The plain tree under `root`, whose text is `text`. A node `skip` accepts
 * is read without its children, for a caller that never reads them; its
 * `hasError` is still the parser's.
 */
export function syntaxTree(
  root: Node,
  text: string,
  skip?: (node: SyntaxNode) => boolean,
): SyntaxNode {
  const cursor = root.walk();
  try {
    let next = 0;
    // What a node's type decides is asked of the parser once per type.
    const types = new Map<number, { type: string; isNamed: boolean }>();
    const read = (
      parent: SyntaxNode | null,
      index: number,
      field: string | undefined,
    ): SyntaxNode => {
      const startIndex = cursor.startIndex,
        endIndex = cursor.endIndex,
        typeId = cursor.nodeTypeId,
        // The parser inserts a missing node without any text.
        isMissing = startIndex === endIndex && cursor.nodeIsMissing;
      let known = types.get(typeId);
      if (!known) {
        known = { type: cursor.nodeType, isNamed: cursor.nodeIsNamed };
        types.set(typeId, known);
      }
      const { type, isNamed } = known;
      return {
        id: next++,
        type,
        startIndex,
        endIndex,
        text: text.slice(startIndex, endIndex),
        isNamed,
        isMissing,
        hasError: isMissing || type === "ERROR",
        parent,
        children: [],
        namedChildren: [],
        fieldChildren: NONE,
        field,
        index,
      };
    };
    const top = read(null, 0, undefined);
    // Depth-first, with an explicit stack: deep expressions must not
    // exhaust the call stack.
    const stack = [top];
    let node = top;
    for (;;) {
      const skipped = skip?.(node) === true;
      if (skipped) node.hasError = cursor.currentNode.hasError;
      if (!skipped && cursor.gotoFirstChild()) {
        const child = read(node, 0, cursor.currentFieldName ?? undefined);
        node.children.push(child);
        stack.push(child);
        node = child;
        continue;
      }
      for (;;) {
        const done = stack.pop()!;
        finish(done);
        if (!stack.length) return top;
        const parent = stack.at(-1)!;
        if (cursor.gotoNextSibling()) {
          const sibling = read(
            parent,
            parent.children.length,
            cursor.currentFieldName ?? undefined,
          );
          parent.children.push(sibling);
          stack.push(sibling);
          node = sibling;
          break;
        }
        cursor.gotoParent();
      }
    }
  } finally {
    cursor.delete();
  }
}

const NONE: readonly SyntaxNode[] = [];

/** Fills what a node's children decide, once they are all read. */
function finish(node: SyntaxNode): void {
  let filled: SyntaxNode[] | undefined;
  for (const child of node.children) {
    if (child.isNamed) node.namedChildren.push(child);
    if (child.field !== undefined) (filled ??= []).push(child);
    if (child.hasError) node.hasError = true;
  }
  if (filled) node.fieldChildren = filled;
}

/** The first child filling field `name`, as `childForFieldName`. */
export function field(n: SyntaxNode, name: string): SyntaxNode | null {
  for (const child of n.fieldChildren) if (child.field === name) return child;
  return null;
}

/** The named sibling before `n`, as `previousNamedSibling`. */
export function previousNamedSibling(n: SyntaxNode): SyntaxNode | null {
  const siblings = n.parent?.children ?? [];
  for (let i = n.index - 1; i >= 0; i--)
    if (siblings[i]!.isNamed) return siblings[i]!;
  return null;
}

/** The named sibling after `n`, as `nextNamedSibling`. */
export function nextNamedSibling(n: SyntaxNode): SyntaxNode | null {
  const siblings = n.parent?.children ?? [];
  for (let i = n.index + 1; i < siblings.length; i++)
    if (siblings[i]!.isNamed) return siblings[i]!;
  return null;
}

/**
 * `n` and its descendants of the given types, in document order, as
 * `descendantsOfType`: like it, a node ending at the file's start is
 * skipped with its subtree.
 */
export function descendantsOfType(
  n: SyntaxNode,
  types: string | readonly string[],
): SyntaxNode[] {
  const wanted = typeof types === "string" ? [types] : types;
  const found: SyntaxNode[] = [];
  const stack = [n];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.endIndex === 0) continue;
    if (wanted.includes(node.type)) found.push(node);
    for (let i = node.children.length - 1; i >= 0; i--)
      stack.push(node.children[i]!);
  }
  return found;
}

/**
 * The file's tokens: the leaves in source order without comments, the
 * grammars' only extra nodes, and what is under them.
 */
export function syntaxTokens(root: SyntaxNode): TokenStream {
  const tokens: TokenStream = { starts: [], ends: [], values: [] };
  const stack = [root];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.type.endsWith("comment")) continue;
    for (let i = node.children.length - 1; i >= 0; i--)
      stack.push(node.children[i]!);
    if (node.children.length || node.startIndex >= node.endIndex) continue;
    tokens.starts.push(node.startIndex);
    tokens.ends.push(node.endIndex);
    tokens.values.push(node.text);
  }
  return tokens;
}
