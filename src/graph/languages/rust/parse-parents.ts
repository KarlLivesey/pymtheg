// SPDX-License-Identifier: MIT
// Parent lookups for the Rust parse, over the plain syntax tree
// (syntax-tree.ts), where every node holds its parent.
import type { SyntaxNode } from "../../syntax-tree.js";

/** `node.parent`; optional like `node?.parent`: undefined for a missing node. */
export function parentOf(node: SyntaxNode): SyntaxNode | null;
export function parentOf(
  node: SyntaxNode | null | undefined,
): SyntaxNode | null | undefined;
export function parentOf(
  node: SyntaxNode | null | undefined,
): SyntaxNode | null | undefined {
  return node ? node.parent : undefined;
}
