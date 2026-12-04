// SPDX-License-Identifier: MIT
// Shared fixtures for the compiler transcript recovery tests: transcript
// builders, recovered links by line and an ordinary index through the
// normal entry point.
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  indexProject,
  LanguageRegistry,
  SqliteGraphStore,
} from "../dist/graph/index.js";
import typescript from "../dist/graph/languages/typescript/index.js";

export const lines = (...rows) => rows.join("\n");
export const heading = (...rows) =>
  lines("//// [tests/cases/compiler/case.ts] ////", "", ...rows);
export const workspace = (...rows) =>
  lines(
    "currentDirectory::/fixture",
    "useCaseSensitiveFileNames::true",
    "Input::",
    ...rows,
    "",
    "tsc",
    "ExitStatus:: Success",
    "Output::",
  );

/** Each recovered link on the line holding `marker`: [kind, text, outcome]. */
export function linksOn(result, text, marker) {
  const start = text.indexOf(marker);
  const lineStart = text.lastIndexOf("\n", start) + 1;
  const lineEnd = text.indexOf("\n", start);
  return result.links
    .filter(
      (link) =>
        link.kind !== "contains" &&
        link.range.start >= lineStart &&
        link.range.end <= (lineEnd < 0 ? text.length : lineEnd),
    )
    .map((link) => [
      link.kind,
      text.slice(link.range.start, link.range.end),
      link.data?.targets?.length === 1 ? "definite" : link.data?.reason,
    ]);
}

/**
 * The stored links of an ordinary index, with their source text and line,
 * and the file and identity of a resolved target.
 */
export async function indexLinks(files) {
  const scratch = await mkdtemp(join(tmpdir(), "pymtheg-baseline-"));
  const root = join(scratch, "project");
  const store = new SqliteGraphStore(join(scratch, "graph.sqlite"), "base");
  try {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await indexProject(root, new LanguageRegistry([typescript]), store);
    const texts = new Map(store.files().map((file) => [file.path, file]));
    const symbols = new Map(
      store.findSymbols().map((symbol) => [symbol.id, symbol]),
    );
    return store.links().map((link) => {
      const text = texts.get(link.file).text;
      const lineStart = text.lastIndexOf("\n", link.range.start - 1) + 1;
      const lineEnd = text.indexOf("\n", link.range.start);
      const target = symbols.get(link.targetId);
      return {
        ...link,
        status: texts.get(link.file).result?.status,
        text: text.slice(link.range.start, link.range.end),
        line: text.slice(lineStart, lineEnd < 0 ? undefined : lineEnd),
        target: target && `${target.file}#${target.identity}`,
      };
    });
  } finally {
    store.close();
    await rm(scratch, { recursive: true, force: true });
  }
}
