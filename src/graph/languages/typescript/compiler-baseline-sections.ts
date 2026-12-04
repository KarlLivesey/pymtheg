// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { cssEndsOpen } from "./compiler-baseline-css.js";

/**
 * The layout of a compiler test transcript: where its entries are, and
 * whether each delimiter line after an entry is a proved boundary.
 */

// The compiler test harness writes the test path and each constituent file
// on its own delimiter line. Its baseline is a transcript, not one program.
const header = /^\uFEFF?\/\/\/\/ \[([^\]\r\n]+)\] \/\/\/\/[ \t]*(?:\r\n|\n)/;
const delimiter = /^\/\/\/\/ \[([^\]\r\n]+)\][ \t]*(?:\r\n|\n|$)/gm;
const transpileDelimiter =
  /^\uFEFF?\/\/\/\/ \[([^\]\r\n]+)\] \/\/\/\/[ \t]*(?:\r\n|\n|$)/gm;
const filenameDirective =
  /^[ \t]*\/\/[ \t]*@filename:[ \t]*([^\r\n]+?)[ \t]*(?:\r\n|\n|$)/gim;
const commandWorkspace =
  /^\uFEFF?currentDirectory::[^\r\n]+\r?\nuseCaseSensitiveFileNames::(?:true|false)\r?\nInput::\r?\n/;
const firstCommand =
  /^tsc(?:[ \t][^\r\n]*)?\r?\nExitStatus:: [a-z_]+\r?\nOutput::(?:\r\n|\n|$)/im;
const workspaceEntry =
  /^\/\/\/\/ \[([^\]\r\n]+)\] (?:(\*new\*)|-> [^\r\n]+ \*new\*)[ \t]*(?:\r\n|\n|$)/gm;
const sourceName = /\.(?:[cm]?[jt]s|[jt]sx)$/i;
const jsonName = /\.(?:jsonc?|tsbuildinfo)$/i;
// The compiler's codes for an unterminated string, block comment and template.
const unterminated = new Set([1002, 1010, 1160]);
const maxProjectedCharacters = 8_000_000;

export interface Section {
  name: string;
  start: number;
  end: number;
  /** Analysed as TypeScript or JavaScript. */
  source: boolean;
  /** A workspace symlink entry, which has no content of its own. */
  symlink: boolean;
}

/** Whether an unterminated string, block comment or template runs to `end`. */
const openAt = (diagnostics: readonly ts.Diagnostic[], end: number) =>
  diagnostics.some((item) => unterminated.has(item.code) && item.start === end);

/**
 * Whether a source section's own text ends where a delimiter-shaped line
 * would not be code: in an open block comment, string, template or JSX.
 * `diagnostics` are the parser's for `source`, which ends at `end`.
 */
export const sourceEndsOpen = (
  source: ts.SourceFile,
  diagnostics: readonly ts.Diagnostic[],
  end: number,
): boolean => openAt(diagnostics, end) || inJsxAt(source, end);

/**
 * Whether the parser left `end` inside JSX (an element's children or tags),
 * where a line is text, not code. Inside a `{}` expression it is code.
 */
function inJsxAt(source: ts.SourceFile, end: number): boolean {
  let jsx = false;
  for (let node: ts.Node | undefined = source; node; ) {
    if (ts.isJsxExpression(node)) jsx = false;
    else if (
      ts.isJsxElement(node) ||
      ts.isJsxFragment(node) ||
      ts.isJsxOpeningLikeElement(node) ||
      ts.isJsxClosingElement(node) ||
      ts.isJsxOpeningFragment(node) ||
      ts.isJsxClosingFragment(node) ||
      ts.isJsxText(node)
    )
      jsx = true;
    node = ts.forEachChild(node, (child) =>
      child.end >= end ? child : undefined,
    );
  }
  return jsx;
}

/**
 * Whether a non-source entry's own format ends it outside any comment or
 * string, so the delimiter line after it is a real boundary. A symlink has
 * no content. JSON and CSS are read; any other format proves nothing.
 */
export function closedEntry(section: Section, text: string): boolean {
  const content = text.slice(section.start, section.end);
  if (section.symlink) return !content.trim();
  if (jsonName.test(section.name)) {
    const json = ts.parseJsonText(
      section.name,
      content,
    ) as ts.JsonSourceFile & {
      parseDiagnostics: readonly ts.Diagnostic[];
    };
    return !openAt(json.parseDiagnostics, content.length);
  }
  if (/\.css$/i.test(section.name)) return !cssEndsOpen(content);
  return false;
}

/**
 * The transcript's entries, in one of three formats: a harness baseline
 * (a header line, then `//// [name]` delimiters), an authored test case
 * (`// @filename:` directives) or a command baseline (the workspace before
 * the first command). Undefined for any other text.
 */
export function transcriptSections(
  path: string,
  text: string,
): { sections: Section[]; harness: boolean; workspace: boolean } | undefined {
  const heading = header.exec(text);
  const workspace = commandWorkspace.exec(text);
  let markers: RegExpExecArray[];
  let endOfSources = text.length;
  if (workspace) {
    const command = firstCommand.exec(text);
    if (!command || command.index < workspace[0].length) return undefined;
    endOfSources = command.index;
    markers = [...text.slice(0, endOfSources).matchAll(workspaceEntry)];
    if (
      !markers.length ||
      text.slice(workspace[0].length, markers[0]!.index).trim()
    )
      return undefined;
  } else if (heading) {
    markers = [...text.matchAll(delimiter)];
    if (
      !markers.length ||
      text.slice(heading[0].length, markers[0]!.index).trim()
    )
      markers = [...text.matchAll(transpileDelimiter)];
    if (markers.length < 2) return undefined;
  } else {
    markers = [...text.matchAll(filenameDirective)];
    if (!markers.length) return undefined;
    const preamble = text
      .slice(0, markers[0]!.index)
      .split(/[\r\n\u2028\u2029]/);
    if (
      preamble.some((line) => {
        const content = line.trimStart();
        return content && !content.startsWith("//");
      })
    )
      return undefined;
    if (
      markers.length === 1 &&
      posix.extname(path) === posix.extname(markers[0]![1]!)
    )
      return undefined;
  }
  const sections = markers.map((marker, index) => {
    const symlink = !!workspace && marker[2] === undefined;
    return {
      name: marker[1]!,
      start: marker.index + marker[0].length,
      end: markers[index + 1]?.index ?? endOfSources,
      source: !symlink && sourceName.test(marker[1]!),
      symlink,
    };
  });
  if (
    (!workspace &&
      sections.some(
        ({ name, source }) => !source && !/\.jsonc?$/i.test(name),
      )) ||
    sections.reduce((total, section) => total + section.end, 0) >
      maxProjectedCharacters
  )
    return undefined;
  return { sections, harness: !!heading, workspace: !!workspace };
}
