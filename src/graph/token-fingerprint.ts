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
import { hash } from "node:crypto";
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

const digest = (tokens: string) => hash("sha256", tokens, "hex").slice(0, 32);

/** Adds `tokenHash` to each symbol whose data is absent or a plain object:
 * the stream entries inside its range, split at the first `{` entry. */
export function addTokenHashes(
  stream: TokenStream,
  symbols: SymbolDraft[],
): void {
  const { starts, ends, values } = stream;
  // Every value followed by "\0"; entry `i` begins at `offsets[i]`. A run of
  // entries is then one slice, however many symbols nest around it.
  const text = values.join("\0") + "\0";
  const offsets = [0];
  for (const value of values) offsets.push(offsets.at(-1)! + value.length + 1);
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
    // `tokens` holds the entries kept so far, `from` starts the next run.
    let tokens = "",
      signature: string | undefined,
      from = low,
      i = low;
    for (; i < starts.length && starts[i]! < symbol.range.end; i++) {
      const outside = ends[i]! > symbol.range.end;
      const opens = signature === undefined && !outside && values[i] === "{";
      if (!outside && !opens) continue;
      tokens += text.slice(offsets[from], offsets[i]);
      from = outside ? i + 1 : i;
      if (opens) {
        signature = tokens;
        tokens = "";
      }
    }
    tokens += text.slice(offsets[from], offsets[i]);
    symbol.data = {
      ...(data ?? {}),
      tokenHash:
        signature === undefined
          ? [digest(tokens), ""]
          : [digest(signature), digest(tokens)],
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
