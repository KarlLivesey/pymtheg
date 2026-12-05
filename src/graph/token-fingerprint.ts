// SPDX-License-Identifier: MIT
/** Formatting-insensitive symbol fingerprints from a parse tree.
 *
 * One generic rule: a symbol's tokens are the leaf nodes of the parse tree
 * inside its range, skipping extra nodes (comments, doc comments included)
 * with everything under them. Whitespace is never a node, so it is dropped;
 * string and character contents are leaves, so a change inside a literal
 * still counts. The signature/body split is at the first `{` token. The
 * result is stored in the symbol's data as `tokenHash: [signature, body]`
 * (body "" when there is no `{`), which requirement links compare. */
import { createHash } from "node:crypto";
import type { Node } from "web-tree-sitter";
import type { SymbolDraft } from "./types.js";

/** Leaf token start/end offsets of a tree, in source order, extras skipped. */
function leafTokens(root: Node): number[] {
  const offsets: number[] = [];
  const extra = new Map<number, boolean>();
  const cursor = root.walk();
  try {
    for (;;) {
      const typeId = cursor.nodeTypeId;
      let isExtra = extra.get(typeId);
      if (isExtra === undefined) {
        isExtra = cursor.currentNode.isExtra;
        extra.set(typeId, isExtra);
      }
      if (!isExtra && cursor.gotoFirstChild()) continue;
      if (!isExtra && cursor.startIndex < cursor.endIndex)
        offsets.push(cursor.startIndex, cursor.endIndex);
      while (!cursor.gotoNextSibling())
        if (!cursor.gotoParent()) return offsets;
    }
  } finally {
    cursor.delete();
  }
}

const digest = (hash: ReturnType<typeof createHash>) =>
  hash.digest("hex").slice(0, 32);

/** Adds `tokenHash` to each symbol whose data is absent or a plain object. */
export function addTokenFingerprints(
  root: Node,
  text: string,
  symbols: SymbolDraft[],
): void {
  if (!symbols.length) return;
  const offsets = leafTokens(root);
  const tokens = offsets.length / 2;
  for (const symbol of symbols) {
    const data = symbol.data;
    if (
      data !== undefined &&
      (data === null || typeof data !== "object" || Array.isArray(data))
    )
      continue;
    // First token starting at or after the symbol's start.
    let low = 0,
      high = tokens;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (offsets[mid * 2]! < symbol.range.start) low = mid + 1;
      else high = mid;
    }
    const signature = createHash("sha256");
    let body: ReturnType<typeof createHash> | null = null;
    for (let i = low; i < tokens; i++) {
      const start = offsets[i * 2]!,
        end = offsets[i * 2 + 1]!;
      if (end > symbol.range.end) break;
      const token = text.slice(start, end);
      if (!body && token === "{") body = createHash("sha256");
      (body ?? signature).update(token).update("\0");
    }
    symbol.data = {
      ...(data ?? {}),
      tokenHash: [digest(signature), body ? digest(body) : ""],
    };
  }
}
