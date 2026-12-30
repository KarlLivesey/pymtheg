// SPDX-License-Identifier: MIT
// What a file's page says of its code: the text as it was indexed, and each
// declaration with its lines and who uses it.
import type { CodeOfFile, FileText, NameInFile } from "../shared/code-file.js";
import { lineOf } from "../shared/lines.js";
import { checkedPath } from "../graph/store-folders.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import { isTestPath } from "../graph/test-paths.js";
import { placeOfName } from "./name-place.js";
import {
  byPlace,
  fileSource,
  sourceLines,
  type SourceCache,
} from "./code-graph.js";

/** Files named as its users. */
const USERS = 2;
/** What a declaration holds for itself: nobody looks for the line of one. */
const innerKinds = new Set(["parameter", "variable", "constant", "property"]);

const nobody = { first: null, files: 0, tests: 0, isHere: false };

export function textOfFile(
  store: SqliteGraphStore,
  asked: string,
  cache?: SourceCache,
): Omit<FileText, "now"> {
  const path = checkedPath(asked);
  const kept = graphStore.fileSnapshot(store, path),
    state = graphStore.fileState(store, path);
  if (!kept || !state) return { path, text: null, hash: "", fault: null };
  const start = state.diagnosticStart;
  return {
    path,
    ...kept,
    fault:
      state.status === "failed" || state.status === "partial"
        ? {
            isFailed: state.status === "failed",
            said: state.diagnostic,
            line:
              start === null
                ? null
                : lineOf(
                    sourceLines(fileSource(store, path, cache), start),
                    start,
                  ),
          }
        : null,
  };
}

export function namesOfFile(
  store: SqliteGraphStore,
  asked: string,
  cache?: SourceCache,
): CodeOfFile {
  const path = checkedPath(asked);
  const source = fileSource(store, path, cache),
    starts = sourceLines(source);
  const users = graphStore.usersOfNames(store, path);
  const around: { id: string; end: number }[] = [];
  const names = graphStore
    .fileDeclarations(store, path)
    .sort(byPlace)
    .map(({ id, name, kind, scoped, start, end }): NameInFile => {
      while (around.length && around.at(-1)!.end <= start) around.pop();
      const holder = around.at(-1)?.id ?? null;
      around.push({ id, end });
      const { isHere, ...outside } = users.get(id) ?? nobody;
      const line = lineOf(starts, start),
        // Without the line break it may end with.
        endLine = lineOf(starts, Math.max(start, end - 1));
      const isInner = kind === "parameter" || (scoped && innerKinds.has(kind)),
        place = isInner ? null : placeOfName(source.text, { start, end, name }),
        nameLine = place === null ? 0 : lineOf(starts, place);
      return {
        id,
        name,
        kind,
        line,
        endLine,
        column: start - starts[line - 1]!,
        endColumn: end - starts[endLine - 1]!,
        holder,
        ...(place === null
          ? {}
          : {
              named: { line: nameLine, column: place - starts[nameLine - 1]! },
            }),
        ...(isInner ? { isInner: true as const } : {}),
        ...(outside.files || outside.tests ? { users: outside } : {}),
        ...(isHere ? { isUsedHere: true as const } : {}),
      };
    });
  const files = graphStore.tiedFiles(store, path, "in"),
    code = files.filter((file) => !isTestPath(file.path));
  return {
    path,
    hash: graphStore.fileSnapshot(store, path)?.hash ?? "",
    early: graphStore.atSyntaxLevel(store),
    names,
    usedBy: code.slice(0, USERS).map((file) => file.path),
    usedByTotal: code.length,
    tests: files.length - code.length,
  };
}
