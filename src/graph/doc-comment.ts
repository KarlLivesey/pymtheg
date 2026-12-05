// SPDX-License-Identifier: MIT
// A declaration's documentation comment: the comment written directly above
// it, with no blank line between. Language modules call this in their parse
// step with their own comment syntax and store the text as `data.doc`. The
// text is bounded so a long comment cannot grow the store or later reads.

import type { Json } from "./types.js";

export interface CommentSyntax {
  /** Line comment markers that document what follows, e.g. `//` or `///`. */
  line?: readonly string[];
  /** The opener of a C-style block comment that documents what follows, e.g. `/**`. */
  block?: string;
  /** Lines between a comment and its declaration that are neither (directives, attributes). */
  skip?: RegExp;
  /** A line that is itself documentation; its text is the first group. */
  docLine?: RegExp;
}

export const NOTE_LIMIT = 1500;
const LINE_LIMIT = 60;

/** The documentation comment above the line holding `start`, if any. */
export function docAbove(
  text: string,
  start: number,
  syntax: CommentSyntax,
): string | undefined {
  let end = text.lastIndexOf("\n", start - 1); // end of the previous line
  const lines: string[] = [];
  let block: string | undefined;
  for (let seen = 0; end >= 0 && seen < LINE_LIMIT; seen++) {
    const from = text.lastIndexOf("\n", end - 1) + 1;
    const lineEnd = end;
    const line = text.slice(from, lineEnd).trim();
    end = from - 1;
    const doc = syntax.docLine?.exec(line);
    if (doc) {
      lines.unshift(doc[1] ?? "");
      continue;
    }
    if (syntax.skip?.test(line)) continue;
    const marker = syntax.line?.find((m) => line.startsWith(m));
    if (marker) {
      lines.unshift(line.slice(marker.length));
      continue;
    }
    if (syntax.block && !lines.length && line.endsWith("*/"))
      block = blockAt(text, lineEnd, syntax.block);
    break;
  }
  return note(
    block !== undefined
      ? block.split("\n").map((l) => l.replace(/^\s*\*?/, ""))
      : lines,
  );
}

/** The text of the block comment that closes on the line ending at `lineEnd`, if it starts its own line. */
function blockAt(text: string, lineEnd: number, opener: string) {
  const end = text.lastIndexOf("*/", lineEnd);
  const open = text.lastIndexOf("/*", end - 1);
  return open >= 0 &&
    text.startsWith(opener, open) &&
    !text.slice(text.lastIndexOf("\n", open) + 1, open).trim()
    ? text.slice(open + opener.length, end)
    : undefined;
}

/**
 * The first run of `marker` lines at the start of a text (an inner doc
 * comment such as Rust's `//!`), after blank lines and lines `skip` matches.
 */
export function docAtStart(
  text: string,
  marker: string,
  skip?: RegExp,
): string | undefined {
  const lines: string[] = [];
  for (const raw of text.split("\n", LINE_LIMIT * 4)) {
    const line = raw.trim();
    if (!lines.length && (!line || skip?.test(line))) continue;
    if (!line.startsWith(marker)) break;
    lines.push(line.slice(marker.length));
  }
  return note(lines);
}

/** Lines of comment text as a note: common indent and blank edges removed, bounded. */
export function note(lines: readonly string[]): string | undefined {
  const indent = Math.min(
    ...lines
      .filter((l) => l.trim())
      .map((l) => l.length - l.trimStart().length),
  );
  const body = lines
    .map((l) => (Number.isFinite(indent) ? l.slice(indent) : l).trimEnd())
    .join("\n")
    .trim();
  if (!body) return undefined;
  return body.length > NOTE_LIMIT ? body.slice(0, NOTE_LIMIT - 1) + "…" : body;
}

/** Symbol data without its note: what resolution and change detection compare. */
export function withoutNote(data: Json | undefined): Json {
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) ||
    !("doc" in data)
  )
    return data ?? null;
  const rest = { ...data };
  delete rest.doc;
  return rest;
}
