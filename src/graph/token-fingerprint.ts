// SPDX-License-Identifier: MIT
/** Formatting-insensitive symbol fingerprints from a parse tree.
 *
 * One generic rule: a symbol's tokens are the leaf nodes of the parse tree
 * inside its range, skipping extra nodes (comments, doc comments included)
 * with everything under them. Whitespace is never a node, so it is dropped;
 * string and character contents are leaves, so a change inside a literal
 * still counts. The signature/body split is at the first `{` token. The
 * result is stored in the symbol's data as `tokenHash: [signature, body]`
 * (body "" when there is no `{`), which requirement links compare.
 *
 * Tree-sitter trees (Go, Rust) give their leaves. The TypeScript module gives
 * the compiler tree's node kinds and leaf values instead (see its
 * token-stream.ts), so semicolons, trailing commas and quote style, which
 * the compiler tree does not hold, do not count either. */
import { createHash } from "node:crypto";
import type { Node } from "web-tree-sitter";
import type { SymbolDraft } from "./types.js";

/** A symbol-independent stream of a file's tokens: entry `i` covers
 * `starts[i]`..`ends[i]` and hashes as `values[i]`. Sorted by start; entries
 * may nest (a node before the nodes inside it). */
export interface TokenStream {
  starts: number[];
  ends: number[];
  values: string[];
}

/** Tree-sitter leaves in source order, extra nodes and their subtrees skipped. */
export function treeSitterTokens(root: Node, text: string): TokenStream {
  const stream: TokenStream = { starts: [], ends: [], values: [] };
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
      if (!isExtra && cursor.startIndex < cursor.endIndex) {
        stream.starts.push(cursor.startIndex);
        stream.ends.push(cursor.endIndex);
        stream.values.push(text.slice(cursor.startIndex, cursor.endIndex));
      }
      while (!cursor.gotoNextSibling()) if (!cursor.gotoParent()) return stream;
    }
  } finally {
    cursor.delete();
  }
}

const digest = (hash: ReturnType<typeof createHash>) =>
  hash.digest("hex").slice(0, 32);

/** Adds `tokenHash` to each symbol whose data is absent or a plain object:
 * the stream entries inside its range, split at the first `{` entry. */
export function addTokenHashes(
  stream: TokenStream,
  symbols: SymbolDraft[],
): void {
  const { starts, ends, values } = stream;
  for (const symbol of symbols) {
    const data = symbol.data;
    if (
      data !== undefined &&
      (data === null || typeof data !== "object" || Array.isArray(data))
    )
      continue;
    // First entry starting at or after the symbol's start.
    let low = 0,
      high = starts.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (starts[mid]! < symbol.range.start) low = mid + 1;
      else high = mid;
    }
    const signature = createHash("sha256");
    let body: ReturnType<typeof createHash> | null = null;
    for (let i = low; i < starts.length; i++) {
      if (starts[i]! >= symbol.range.end) break;
      if (ends[i]! > symbol.range.end) continue;
      const value = values[i]!;
      if (!body && value === "{") body = createHash("sha256");
      (body ?? signature).update(value).update("\0");
    }
    symbol.data = {
      ...(data ?? {}),
      tokenHash: [digest(signature), body ? digest(body) : ""],
    };
  }
}

/** Go and Rust: token hashes from the tree-sitter tree. */
export function addTokenFingerprints(
  root: Node,
  text: string,
  symbols: SymbolDraft[],
): void {
  if (symbols.length) addTokenHashes(treeSitterTokens(root, text), symbols);
}

/** A symbol's data with the body half of its `tokenHash` emptied: what is
 * left changes only with the symbol's signature tokens. */
export function withoutBodyDigest<T extends { data?: unknown }>(symbol: T): T {
  const data = symbol.data as { tokenHash?: unknown } | undefined;
  if (!Array.isArray(data?.tokenHash) || data.tokenHash.length !== 2)
    return symbol;
  return { ...symbol, data: { ...data, tokenHash: [data.tokenHash[0], ""] } };
}
