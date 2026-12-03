// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { validSourceRange } from "../../identity.js";
import type { Diagnostic, Json, ParseResult } from "../../types.js";
import {
  mayMerge,
  programOf,
  sectionScope,
  type SectionScope,
} from "./compiler-baseline-scope.js";
import { extractFile, type TargetFact } from "./extract.js";
import { nonReturningFlow } from "./flow.js";
import { libraryReader } from "./library.js";
import { heritageErrors } from "./project.js";
import { freshNames, renameShadowed, uncertainMessage } from "./rename.js";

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
const outside = () => undefined;
class UnprovedSectionBoundary extends Error {}

interface Section {
  name: string;
  start: number;
  end: number;
  /** Analysed as TypeScript or JavaScript. */
  source: boolean;
  /** A workspace symlink entry, which has no content of its own. */
  symlink: boolean;
}

/** A source section's facts, with what other sections can merge with. */
interface Analysed {
  program: string;
  result: ParseResult;
  /** Undefined when the compiler could not read the section's scope. */
  scope: SectionScope | undefined;
  /** Identity (symbols.ts identityOf) of each symbol, by its key. */
  identities: ReadonlyMap<string, string>;
}

/** Whether an unterminated string, block comment or template runs to `end`. */
const openAt = (diagnostics: readonly ts.Diagnostic[], end: number) =>
  diagnostics.some((item) => unterminated.has(item.code) && item.start === end);

/** Whether CSS ends inside a comment or a string continued over a line. */
function cssOpenAtEnd(css: string): boolean {
  // CSS Syntax 3.3: CR LF, CR and FF are newlines.
  const text = css.replace(/\r\n?|\f/g, "\n");
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === "/" && text[at + 1] === "*") {
      const close = text.indexOf("*/", at + 2);
      if (close < 0) return true;
      at = close + 1;
    } else if (char === '"' || char === "'") {
      // An escaped newline continues a string; any other ends it (4.3.5).
      for (at++; at < text.length && text[at] !== char; at++)
        if (text[at] === "\\") at++;
        else if (text[at] === "\n") break;
      if (at >= text.length) return true;
    }
  }
  return false;
}

/**
 * Whether a non-source entry's own format ends it outside any comment or
 * string, so the delimiter line after it is a real boundary. A symlink has
 * no content. JSON and CSS are read; any other format proves nothing.
 */
function closedEntry(section: Section, text: string): boolean {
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
  if (/\.css$/i.test(section.name)) return !cssOpenAtEnd(content);
  return false;
}

/**
 * The transcript's entries, in one of three formats: a harness baseline
 * (a header line, then `//// [name]` delimiters), an authored test case
 * (`// @filename:` directives) or a command baseline (the workspace before
 * the first command). Undefined for any other text.
 */
function transcriptSections(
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

function sectionResult(
  path: string,
  name: string,
  occurrence: number,
  text: string,
  start: number,
  end: number,
): Omit<Analysed, "program"> {
  const file = posix.basename(name.replaceAll("\\", "/"));
  const filename = `/${file}`;
  // Keep source positions on the original transcript, including positions
  // embedded in declaration evidence such as local bindings.
  const projected =
    text.slice(0, start).replace(/[^\r\n\u2028\u2029]/g, " ") +
    text.slice(start, end);
  // Locally bound require/module/exports reach the compiler renamed, as in
  // ordinary analysis (rename.ts). Offsets are unchanged.
  const fresh = freshNames([projected]);
  const renamed = renameShadowed(filename, projected, fresh);
  const compiled = renamed.error ? projected : renamed.text;
  const source = ts.createSourceFile(
    filename,
    compiled,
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
      readFile: (name) => (name === filename ? compiled : undefined),
      directoryExists: (name) => name === "/",
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => "\n",
    },
  });
  const diagnostics = program.getSyntacticDiagnostics(source);
  // An open block comment, string or template may contain a delimiter-shaped
  // line. Then the remaining physical text has no proved section boundary.
  if (end < text.length && openAt(diagnostics, end))
    throw new UnprovedSectionBoundary();
  // Binding (by the checker) marks CommonJS files as modules.
  const checker = program.getTypeChecker();
  const scope = sectionScope(source);
  const syntax = [
    ...diagnostics.map((item) => ({
      start: item.start ?? start,
      length: item.length ?? 0,
      message: ts.flattenDiagnosticMessageText(item.messageText, " "),
    })),
    ...heritageErrors(source),
    ...(renamed.error ? [{ start, length: 0, message: renamed.error }] : []),
  ];
  if (syntax.length)
    return {
      result: {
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
      },
      scope,
      identities: new Map(),
    };
  if (nonReturningFlow(source, new WeakMap()))
    throw Error(
      "the compiler's flow analysis would not return for this section",
    );
  const result = extractFile(
    source,
    checker,
    program,
    new Set([file]),
    renamed.uncertain.length
      ? [{ message: `${name}: ${uncertainMessage(renamed)}` }]
      : [],
    {},
    false,
    {
      fresh,
      explicitTypes: true,
      renamed:
        renamed.renamed.length || renamed.assumed.length ? renamed : undefined,
      resolveModule: outside,
      hasDenoImports: false,
      selectSpecifier: (name) => name,
      workspaceReason: outside,
      workspaceBoundaryKnown: () => false,
      skip: new Set(),
      moduleKind: () => "unavailable",
      anyFailed: false,
      failedNames: new Map(),
      failedFileSummary: [],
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
  return {
    result: { ...result, symbols, links },
    scope,
    identities: new Map(
      result.symbols.map((symbol) => [key(symbol.key), symbol.identity]),
    ),
  };
}

/**
 * Withholds each answer that rests on a declaration another section of the
 * same program can merge with or shadow (compiler-baseline-scope.ts).
 */
function withholdMergedAnswers(sections: readonly Analysed[]): void {
  for (const section of sections) {
    const others = sections.filter(
      (other) => other !== section && other.program === section.program,
    );
    if (
      !section.scope?.exposed &&
      !others.some((other) => !other.scope || other.scope.augments)
    )
      continue;
    const names = others.some((other) => !other.scope)
      ? "any"
      : new Set(others.flatMap((other) => [...other.scope!.names]));
    for (const link of section.result.links) {
      const data = link.data as
        | { targets?: TargetFact[]; reason?: Json }
        | undefined;
      if (
        link.kind === "contains" ||
        !data?.targets?.some((target) =>
          mayMerge(section.identities.get(target.key) ?? "", names),
        )
      )
        continue;
      delete data.targets;
      data.reason ??= "compiler-baseline-shared-scope";
    }
  }
}

export function recoverCompilerBaseline(
  path: string,
  text: string,
): ParseResult | undefined {
  const transcript = transcriptSections(path, text);
  if (!transcript) return undefined;
  const { sections } = transcript;
  // The delimiter after an entry that is not analysed rests on its format.
  if (
    sections.some(
      (section, index) =>
        !section.source &&
        index < sections.length - 1 &&
        !closedEntry(section, text),
    )
  )
    return undefined;
  const programs = programOf(
    sections.map((section) => section.name),
    transcript.harness && !transcript.workspace,
  );
  const occurrences = new Map<string, number>();
  const result: ParseResult = {
    status: "clean",
    diagnostics: [],
    symbols: [],
    links: [],
  };
  const analysed: Analysed[] = [];
  for (const [index, { name, start, end, source }] of sections.entries()) {
    if (!source) continue;
    const occurrence = (occurrences.get(name) ?? 0) + 1;
    occurrences.set(name, occurrence);
    let section: Omit<Analysed, "program">;
    try {
      section = sectionResult(path, name, occurrence, text, start, end);
    } catch (error) {
      if (error instanceof UnprovedSectionBoundary) return undefined;
      section = {
        result: {
          status: "failed",
          symbols: [],
          links: [],
          diagnostics: [
            {
              message: `The TypeScript compiler could not analyse baseline section ${name}: ${error instanceof Error ? error.message : String(error)}`,
              range: { start, end },
            },
          ],
        },
        scope: undefined,
        identities: new Map(),
      };
    }
    analysed.push({ program: programs[index]!, ...section });
  }
  withholdMergedAnswers(analysed);
  for (const { result: section } of analysed) {
    if (section.status !== "clean") result.status = "partial";
    result.symbols.push(...section.symbols);
    result.links.push(...section.links);
    result.diagnostics.push(...section.diagnostics);
  }
  const recovered = analysed.filter(
    ({ result }) => result.status !== "failed",
  ).length;
  if (!recovered) return undefined;
  return {
    ...result,
    data: {
      compilerBaseline: {
        analysed: recovered,
        sections: sections.length,
        ...(transcript.workspace ? { initialWorkspace: true } : {}),
      },
    },
  };
}
