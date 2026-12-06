// SPDX-License-Identifier: MIT
import type { SqliteGraphStore } from "./store.js";
import type { SourceRange } from "./types.js";
import * as graphStore from "./store.js";
export interface Located {
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
  locationSource: "stored-snapshot";
  snapshotHash: string;
}
/** Load only source snapshots needed by returned facts/selectors, once per answer. */
export interface GraphLocations {
  readonly store: SqliteGraphStore;
  readonly files: Map<
    string,
    { text: string; hash: string; starts: number[] } | null
  >;
}
export function graphLocations(store: SqliteGraphStore): GraphLocations {
  return { store, files: new Map() };
}
function locationFile(locations: GraphLocations, path: string) {
  if (!locations.files.has(path)) {
    const snapshot = graphStore.fileSnapshot(locations.store, path);
    if (!snapshot) locations.files.set(path, null);
    else {
      // Editors/tooling count LF (including CRLF), not CR or Unicode separators.
      // A leading BOM occupies an offset but not a visible first-line column.
      const starts = [snapshot.text.charCodeAt(0) === 0xfeff ? 1 : 0];
      for (let i = 0; i < snapshot.text.length; i++)
        if (snapshot.text.charCodeAt(i) === 10) starts.push(i + 1);
      locations.files.set(path, { ...snapshot, starts });
    }
  }
  return locations.files.get(path) ?? null;
}
export function lineRange(
  locations: GraphLocations,
  path: string,
  line: number,
): SourceRange | null {
  const file = locationFile(locations, path);
  if (!file || line > file.starts.length) return null;
  const start = file.starts[line - 1]!;
  let end = file.starts[line] ?? file.text.length;
  if (file.text[end - 1] === "\n") {
    end--;
    if (file.text[end - 1] === "\r") end--;
  }
  return { start, end };
}
export function lineOffset(
  locations: GraphLocations,
  path: string,
  line: number,
  column: number,
): number | null {
  const range = lineRange(locations, path, line);
  return range && column <= range.end - range.start + 1
    ? range.start + column - 1
    : null;
}
export function locate(
  locations: GraphLocations,
  path: string,
  range: SourceRange,
): Located {
  const file = locationFile(locations, path);
  if (
    !file ||
    !Number.isInteger(range.start) ||
    !Number.isInteger(range.end) ||
    range.start < 0 ||
    range.end < range.start ||
    range.end > file.text.length
  )
    throw Error(`Indexed source range unavailable for ${path}`);
  const position = (offset: number) => {
    let low = 0,
      high = file.starts.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (file.starts[middle]! <= offset) low = middle;
      else high = middle;
    }
    return {
      line: low + 1,
      column: Math.max(1, offset - file.starts[low]! + 1),
    };
  };
  const start = position(range.start),
    end = position(range.end);
  return {
    ...start,
    endLine: end.line,
    endColumn: end.column,
    locationSource: "stored-snapshot",
    snapshotHash: file.hash,
  };
}
