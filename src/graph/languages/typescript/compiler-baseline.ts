// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { parsedWithinLimit } from "./nesting-limit.js";
import { validSourceRange } from "../../identity.js";
import type { Diagnostic, Json, ParseResult } from "../../types.js";
import { extractFile, type TargetFact } from "./extract.js";
import { nonReturningFlow } from "./flow.js";
import { libraryReader } from "./library.js";
import { heritageErrors } from "./project.js";
import { freshNames } from "./rename.js";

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
const maxProjectedCharacters = 8_000_000;
const outside = () => undefined;
class UnprovedSectionBoundary extends Error {}

function sectionResult(
  path: string,
  name: string,
  occurrence: number,
  text: string,
  start: number,
  end: number,
): ParseResult {
  const file = posix.basename(name.replaceAll("\\", "/"));
  const filename = `/${file}`;
  // Keep source positions on the original transcript, including positions
  // embedded in declaration evidence such as local bindings.
  const projected =
    text.slice(0, start).replace(/[^\r\n\u2028\u2029]/g, " ") +
    text.slice(start, end);
  const source = parsedWithinLimit(
    filename,
    projected,
    ts.ScriptTarget.Latest,
    true,
  );
  const program = ts.createProgram({
    rootNames: [filename],
    options: {
      allowJs: true,
      checkJs: true,
      noLib: true,
      noResolve: true,
      types: [],
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.Latest,
    },
    host: {
      getSourceFile: (name) => (name === filename ? source : undefined),
      getDefaultLibFileName: () => "/lib.d.ts",
      writeFile: () => {},
      getCurrentDirectory: () => "/",
      getDirectories: () => [],
      fileExists: (name) => name === filename,
      readFile: (name) => (name === filename ? projected : undefined),
      directoryExists: (name) => name === "/",
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    },
  });
  const diagnostics = program.getSyntacticDiagnostics(source);
  // An open block comment or template may contain a delimiter-shaped line.
  // In that case the remaining physical text has no proved section boundary.
  if (
    end < text.length &&
    diagnostics.some((item) => item.code === 1010 || item.code === 1160)
  )
    throw new UnprovedSectionBoundary();
  const syntax = [
    ...diagnostics.map((item) => ({
      start: item.start ?? start,
      length: item.length ?? 0,
      message: ts.flattenDiagnosticMessageText(item.messageText, " "),
    })),
    ...heritageErrors(source),
  ];
  if (syntax.length)
    return {
      status: "failed",
      symbols: [],
      links: [],
      diagnostics: syntax.map(
        (item): Diagnostic => ({
          message: `${name}: ${item.message}`,
          range: {
            start: item.start,
            end: Math.min(end, item.start + item.length),
          },
        }),
      ),
    };
  const checker = program.getTypeChecker();
  if (nonReturningFlow(source, new WeakMap()))
    throw Error(
      "the compiler's flow analysis would not return for this section",
    );
  const result = extractFile(
    source,
    checker,
    program,
    new Set([file]),
    [],
    {},
    false,
    {
      fresh: freshNames([projected]),
      explicitTypes: true,
      resolveModule: outside,
      hasDenoImports: false,
      assumed: [],
      assumedOutside: [],
      selectSpecifier: (name) => name,
      workspaceReason: outside,
      workspaceBoundaryKnown: () => false,
      entrySource: () => undefined,
      isEntrySource: () => false,
      skip: new Set(),
      moduleKind: () => "unavailable",
      anyFailed: false,
      unread: new Set(),
      failedNames: new Map(),
      failedMerges: new Map(),
    },
    libraryReader([], [], new Set(), new Set(), new Map()),
  );
  const key = (key: string) => JSON.stringify([name, occurrence, key]);
  const keys = new Set(result.symbols.map((symbol) => symbol.key));
  const symbols = result.symbols.map((symbol) => ({
    ...symbol,
    key: key(symbol.key),
    identity: `[${name} #${occurrence}].${symbol.identity}`,
    // The compiler's file symbol spans the projected padding as well.
    range: {
      start: Math.max(start, symbol.range.start),
      end: symbol.range.end,
    },
  }));
  const links = result.links.map((link) => {
    const data = { ...(link.data as Record<string, Json> | undefined) };
    const targets = data.targets as unknown as TargetFact[] | undefined;
    if (
      targets?.every((target) => target.file === file && keys.has(target.key))
    )
      data.targets = targets.map((target) => ({
        file: path,
        key: key(target.key),
      }));
    else if (targets?.length) {
      delete data.targets;
      data.reason ??= "compiler-baseline-section-boundary";
    }
    if (data.libraryFacts !== undefined) {
      delete data.libraryFacts;
      delete data.mergedGlobal;
      data.reason ??= "compiler-baseline-section-boundary";
    }
    return {
      ...link,
      sourceKey: link.sourceKey === null ? null : key(link.sourceKey),
      data,
    };
  });
  if (
    keys.size !== symbols.length ||
    [...symbols, ...links].some(
      ({ range }) => range.start < start || !validSourceRange(range, end),
    ) ||
    result.links.some(
      (link) => link.sourceKey !== null && !keys.has(link.sourceKey),
    )
  )
    throw Error("the compiler returned invalid section facts");
  return { ...result, symbols, links };
}

export function recoverCompilerBaseline(
  path: string,
  text: string,
): ParseResult | undefined {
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
  const sections = markers.map((marker, index) => ({
    name: marker[1]!,
    start: marker.index + marker[0].length,
    end: markers[index + 1]?.index ?? endOfSources,
    source:
      (!workspace || marker[2] !== undefined) && sourceName.test(marker[1]!),
  }));
  if (
    (!workspace &&
      sections.some(
        ({ name, source }) => !source && !/\.jsonc?$/i.test(name),
      )) ||
    sections.reduce((total, section) => total + section.end, 0) >
      maxProjectedCharacters
  )
    return undefined;
  const occurrences = new Map<string, number>();
  const result: ParseResult = {
    status: "clean",
    diagnostics: [],
    symbols: [],
    links: [],
  };
  let analysed = 0;
  for (const { name, start, end, source } of sections) {
    if (!source) continue;
    const occurrence = (occurrences.get(name) ?? 0) + 1;
    occurrences.set(name, occurrence);
    try {
      const section = sectionResult(path, name, occurrence, text, start, end);
      if (section.status !== "failed") analysed++;
      if (section.status !== "clean") result.status = "partial";
      result.symbols.push(...section.symbols);
      result.links.push(...section.links);
      result.diagnostics.push(...section.diagnostics);
    } catch (error) {
      if (error instanceof UnprovedSectionBoundary) return undefined;
      result.status = "partial";
      result.diagnostics.push({
        message: `The TypeScript compiler could not analyse baseline section ${name}: ${error instanceof Error ? error.message : String(error)}`,
        range: { start, end },
      });
    }
  }
  if (!analysed) return undefined;
  return {
    ...result,
    data: {
      compilerBaseline: {
        analysed,
        sections: sections.length,
        ...(workspace ? { initialWorkspace: true } : {}),
      },
    },
  };
}
