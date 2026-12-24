// SPDX-License-Identifier: MIT
/** Whitespace-normalised source fingerprints of linked symbols, including the
 * attributes and directives attached above them. */
import { createHash } from "node:crypto";
import { codeRange, madeByCall } from "../graph/symbol-code.js";
import type { GraphSymbol } from "../graph/types.js";
import type { CodeFingerprint } from "./code-links-types.js";

export const sha = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Pin the exact source a reviewer saw, including directives outside the range. */
export const reviewSourceDigest = (
  graphId: string,
  text: string,
  attributes: string | undefined,
) => sha(JSON.stringify([graphId, text, attributes ?? ""]));

const normalise = (text: string) =>
  text.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "");
/** Exact rule: CRLF becomes LF and spaces/tabs at the end of each line are
 * dropped; every other character is significant (reformatting reads as
 * `changed`; a whitespace change inside a literal is never `ok`). The
 * signature/body split is at the first `{` of the symbol's text. `attributes`
 * is the attribute/directive text found above the symbol (see
 * `attachedAttributes`), hashed separately; "" when there is none. */
export function fingerprintText(
  text: string,
  attributes = "",
): CodeFingerprint {
  const normal = normalise(text);
  const brace = normal.indexOf("{");
  return {
    signature: sha(brace < 0 ? normal : normal.slice(0, brace)),
    body: brace < 0 ? "" : sha(normal.slice(brace)),
    attributes: attributes ? sha(normalise(attributes)) : "",
  };
}

/** Rust: the outer attributes (`#[...]`) between the previous item boundary
 * (`from`) and the symbol start (`to`) that are attached to the symbol — i.e.
 * not followed by any other token except comments and further attributes.
 * Doc comments (`///` and block doc comments) and other comments are not included; an
 * inner attribute (`#![...]`) or any other token resets the collection.
 * Returns null when the text cannot be scanned confidently. */
export function rustOuterAttributes(
  text: string,
  from: number,
  to: number,
): string[] | null {
  let i = from;
  let attached: string[] = [];
  const skipString = (at: number): number | null => {
    // at: index of opening quote of a normal string.
    for (let j = at + 1; j < to; j++) {
      if (text[j] === "\\") j++;
      else if (text[j] === '"') return j + 1;
    }
    return null;
  };
  const skipRaw = (at: number): number | null => {
    // at: index of `r` in r"..", r#".."#, or br/cr variants handled by caller.
    let j = at + 1,
      hashes = 0;
    while (text[j] === "#") {
      hashes++;
      j++;
    }
    if (text[j] !== '"') return null;
    const close = '"' + "#".repeat(hashes);
    const end = text.indexOf(close, j + 1);
    return end < 0 || end + close.length > to ? null : end + close.length;
  };
  const skipBlockComment = (at: number): number | null => {
    let depth = 0;
    for (let j = at; j < to - 1; j++) {
      if (text[j] === "/" && text[j + 1] === "*") {
        depth++;
        j++;
      } else if (text[j] === "*" && text[j + 1] === "/") {
        depth--;
        j++;
        if (depth === 0) return j + 1;
      }
    }
    return null;
  };
  const skipLineComment = (at: number) => {
    const end = text.indexOf("\n", at);
    return end < 0 || end > to ? to : end + 1;
  };
  const rawStart = (j: number) => {
    if ((text[j] === "b" || text[j] === "c") && text[j + 1] === "r") j++;
    if (text[j++] !== "r") return false;
    while (text[j] === "#") j++;
    // r#ident is an identifier, not an unterminated raw string.
    return text[j] === '"';
  };
  const identifierBefore = (j: number) => j > 0 && /[\w]/.test(text[j - 1]!);
  /** Balanced `[...]` from `open`, skipping strings, chars and comments. */
  const skipBrackets = (open: number): number | null => {
    let depth = 0;
    for (let j = open; j < to; ) {
      const c = text[j]!;
      if (c === "/" && text[j + 1] === "/") j = skipLineComment(j);
      else if (c === "/" && text[j + 1] === "*") {
        const end = skipBlockComment(j);
        if (end === null) return null;
        j = end;
      } else if (c === '"') {
        const end = skipString(j);
        if (end === null) return null;
        j = end;
      } else if (rawStart(j) && !identifierBefore(j)) {
        const end = skipRaw(text[j] === "r" ? j : j + 1);
        if (end === null) return null;
        j = end;
      } else if (c === "'") {
        const m = /^'(?:\\.[^']*|[^'\\])'/.exec(text.slice(j, j + 12));
        j += m ? m[0].length : 1;
      } else if (c === "[" || c === "(" || c === "{") {
        depth++;
        j++;
      } else if (c === "]" || c === ")" || c === "}") {
        depth--;
        j++;
        if (depth === 0) return c === "]" ? j : null;
        if (depth < 0) return null;
      } else j++;
    }
    return null;
  };
  while (i < to) {
    const c = text[i]!;
    if (/\s/.test(c)) i++;
    else if (c === "/" && text[i + 1] === "/") i = skipLineComment(i);
    else if (c === "/" && text[i + 1] === "*") {
      const end = skipBlockComment(i);
      if (end === null) return null;
      i = end;
    } else if (c === "#") {
      let j = i + 1;
      const inner = text[j] === "!";
      if (inner) j++;
      while (j < to && /\s/.test(text[j]!)) j++;
      if (text[j] !== "[") {
        attached = [];
        i++;
        continue;
      }
      const end = skipBrackets(j);
      if (end === null) return null;
      if (inner) attached = [];
      else attached.push(text.slice(i, end));
      i = end;
    } else if (c === '"') {
      const end = skipString(i);
      if (end === null) return null;
      attached = [];
      i = end;
    } else if (rawStart(i) && !identifierBefore(i)) {
      const end = skipRaw(text[i] === "r" ? i : i + 1);
      if (end === null) return null;
      attached = [];
      i = end;
    } else if (c === "'") {
      const m = /^'(?:\\.[^']*|[^'\\])'/.exec(text.slice(i, i + 12));
      attached = [];
      i += m ? m[0].length : 1;
    } else {
      attached = [];
      i++;
    }
  }
  return attached;
}

/** Go directives in the comment/blank-line block above this declaration,
 * bounded by the previous declaration. Ordinary doc comments are not included. */
export function goDirectives(text: string, start: number, from = 0): string[] {
  let lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const found: string[] = [];
  while (lineStart > 0) {
    const previousStart = text.lastIndexOf("\n", lineStart - 2) + 1;
    const line = text.slice(previousStart, lineStart - 1).replace(/\r$/, "");
    const trimmed = line.trim();
    if (previousStart < from || (trimmed && !trimmed.startsWith("//"))) break;
    if (/^\/\/(go:|export\s)/.test(trimmed)) found.unshift(trimmed);
    lineStart = previousStart;
  }
  return found;
}

/** Text of the attributes attached above a symbol, per language; "" if none. */
export function attachedAttributes(
  text: string,
  symbol: GraphSymbol,
  fileSymbols: readonly GraphSymbol[],
): string {
  const own = codeRange(symbol);
  const start = own.start;
  if (symbol.module !== "go" && symbol.module !== "rust") return "";
  // Previous item boundary: the latest end of a symbol before this one, or the
  // start of the innermost symbol containing it.
  let from = 0;
  for (const s of fileSymbols) {
    if (s.id === symbol.id || madeByCall(s)) continue;
    if (s.range.end <= start) from = Math.max(from, s.range.end);
    else if (s.range.start < start && s.range.end >= own.end)
      from = Math.max(from, s.range.start);
  }
  if (symbol.module === "go") return goDirectives(text, start, from).join("\n");
  // A container's own header (e.g. `impl X {`) starts at `from`; scanning from
  // there resets on its tokens, so only attributes after it are kept.
  const scanned = rustOuterAttributes(text, from, start);
  if (scanned) return scanned.join("\n");
  // Not scannable: the contiguous non-blank lines above, back to `from`.
  let blockStart = text.lastIndexOf("\n", start - 1) + 1;
  while (blockStart > from) {
    const previousStart = text.lastIndexOf("\n", blockStart - 2) + 1;
    if (!text.slice(previousStart, blockStart - 1).trim()) break;
    blockStart = Math.max(from, previousStart);
  }
  return "unscanned:" + text.slice(blockStart, start);
}

/** `reviewSourceDigest` of a symbol in its file's text, as a link to it has
 * it: whoever shows that source can tell whether it is what is reviewed. */
export function sourceDigestOf(
  symbol: GraphSymbol,
  file: string,
  fileSymbols: readonly GraphSymbol[],
): string {
  const { start, end } = codeRange(symbol);
  const text = file.slice(start, end);
  const above = attachedAttributes(file, symbol, fileSymbols);
  return reviewSourceDigest(
    symbol.id,
    text,
    fingerprintText(text, above).attributes,
  );
}
