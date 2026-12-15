// SPDX-License-Identifier: MIT
import type { Span } from "../shared/identity.js";
import { lineOf, lineStarts } from "../shared/lines.js";
import type { Report } from "./report.js";

type Files = Report["snapshot"]["files"];

// Published snapshot files are immutable. Share a lazy lookup across Studio
// views and MCP reads without keeping an evicted snapshot alive.
const lookups = new WeakMap<Files, ReturnType<typeof sourceLookup>>();

export function snapshotSources(files: Files) {
  let lookup = lookups.get(files);
  if (!lookup) {
    lookup = sourceLookup(files);
    lookups.set(files, lookup);
  }
  return lookup;
}

function indexFiles(files: Files) {
  const sources = new Map<string, { text: string; starts?: number[] } | null>();
  for (const { file, text } of files)
    sources.set(file, sources.has(file) ? null : { text });
  return sources;
}

/** Resolve spans only against a unique, non-empty file in the recorded run. */
function sourceLookup(files: Files) {
  let sources: ReturnType<typeof indexFiles> | undefined;
  return (span: Span) => {
    sources ??= indexFiles(files);
    const source = sources.get(span.file);
    if (
      !source?.text ||
      !Number.isSafeInteger(span.start) ||
      !Number.isSafeInteger(span.end) ||
      span.start < 0 ||
      span.end < span.start ||
      span.end > source.text.length
    )
      return undefined;
    return source;
  };
}

export function snapshotPosition(
  sourceAt: ReturnType<typeof snapshotSources>,
  span: Span,
) {
  const source = sourceAt(span);
  if (!source) return undefined;
  // Index only files reached by a displayed page, within this snapshot.
  const starts = (source.starts ??= lineStarts(source.text));
  const line = lineOf(starts, span.start);
  return { line, column: span.start - starts[line - 1]! + 1 };
}
