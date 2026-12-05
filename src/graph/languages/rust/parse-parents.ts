// SPDX-License-Identifier: MIT
// Parent lookups for the Rust parse. web-tree-sitter's `node.parent` searches
// down from the root on every call, so the parse's many upward walks cost
// their depth times the width of each level they cross. The parse records
// every node's parent once, in the walk it already makes over the whole
// tree (parse.ts), and asks this index instead.
import type { Node, Tree } from "web-tree-sitter";

/** The tree being parsed and each of its nodes' parents, by node id. */
let indexed: { tree: Tree; parents: Map<number, Node | null> } | undefined;

/** Starts the parent index of `tree`, the tree now being parsed. */
export function startParents(tree: Tree): void {
  indexed = { tree, parents: new Map([[tree.rootNode.id, null]]) };
}

/** Records `parent` as the parent of each of its children. */
export function recordChildren(parent: Node, children: readonly Node[]): void {
  for (const child of children) indexed!.parents.set(child.id, parent);
}

/** Ends the parse's parent index (the tree is deleted after the parse). */
export function endParents(): void {
  indexed = undefined;
}

/**
 * `node.parent`, from the index while its tree is being parsed. Optional
 * like `node?.parent`: undefined for a missing node.
 */
export function parentOf(node: Node): Node | null;
export function parentOf(
  node: Node | null | undefined,
): Node | null | undefined;
export function parentOf(
  node: Node | null | undefined,
): Node | null | undefined {
  if (!node) return undefined;
  if (indexed?.tree === node.tree) {
    const parent = indexed.parents.get(node.id);
    if (parent !== undefined) return parent;
  }
  return node.parent;
}
