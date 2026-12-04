// SPDX-License-Identifier: MIT
import { posix } from "node:path";
import ts from "typescript";
import { validSourceRange } from "../../identity.js";
import type {
  Diagnostic,
  Json,
  ParseResult,
  SourceRange,
} from "../../types.js";
import { compilerBaselineEmit } from "./compiler-baseline-emit.js";
import {
  closedEntry,
  sourceEndsOpen,
  transcriptSections,
} from "./compiler-baseline-sections.js";
import {
  lookupRisks,
  moduleLevel,
  type Risk,
  sectionScope,
  type SectionScope,
} from "./compiler-baseline-scope.js";
import { extractFile, type TargetFact } from "./extract.js";
import { nonReturningFlow } from "./flow.js";
import { libraryReader } from "./library.js";
import { heritageErrors } from "./project.js";
import {
  freshNames,
  renameShadowed,
  restoreNames,
  uncertainMessage,
} from "./rename.js";
import { keysOf } from "./symbols.js";

const outside = () => undefined;
class UnprovedSectionBoundary extends Error {}

/** A source section's facts, with what other sections can merge with. */
interface Analysed {
  result: ParseResult;
  /** Undefined when the compiler could not read the section's scope. */
  scope: SectionScope | undefined;
  /**
   * For each link, by index: what another section could declare that would
   * change its answer (compiler-baseline-scope.ts lookupRisks).
   */
  risks: readonly (readonly Risk[])[];
}

function sectionResult(
  path: string,
  name: string,
  occurrence: number,
  text: string,
  start: number,
  end: number,
): Analysed {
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
  // An open block comment, string, template or JSX text may contain a
  // delimiter-shaped line. Then the remaining physical text has no proved
  // section boundary.
  if (end < text.length && sourceEndsOpen(source, diagnostics, end))
    throw new UnprovedSectionBoundary();
  // Binding (by the checker) marks CommonJS files as modules.
  const checker = program.getTypeChecker();
  const restore = (name: string) => restoreNames(name, fresh);
  const scope = sectionScope(source, restore);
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
      risks: [],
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
  // After extraction: keys spell the source's names (setKeyNames).
  const declarations = new Map(
    [...keysOf(source)].map(([node, symbol]) => [symbol, node]),
  );
  const risks: Risk[][] = [];
  const links = result.links.map((link) => {
    const data = { ...(link.data as Record<string, Json> | undefined) };
    const targets = data.targets as unknown as TargetFact[] | undefined;
    const local = targets?.every(
      (target) => target.file === file && keys.has(target.key),
    );
    risks.push(
      local && link.kind !== "contains"
        ? targets!.flatMap((target) => {
            const declaration = declarations.get(target.key);
            if (!declaration)
              throw Error("the compiler returned invalid section facts");
            return lookupRisks(
              nodeAt(source, link.range),
              declaration,
              link.targetName.split("."),
              restore,
            );
          })
        : [],
    );
    if (local)
      data.targets = targets!.map((target) => ({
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
    risks,
  };
}

/** The innermost node that holds a range of its source. */
function nodeAt(source: ts.SourceFile, range: SourceRange): ts.Node {
  let node: ts.Node = source;
  for (;;) {
    const inner = ts.forEachChild(node, (child) =>
      child.getStart(source) <= range.start && range.end <= child.end
        ? child
        : undefined,
    );
    if (!inner) return node;
    node = inner;
  }
}

/**
 * Withholds answers that another section could merge with or shadow.
 * Harness input and emit use the same delimiters, so any section could
 * share the program (compiler-baseline-scope.ts).
 */
function withholdMergedAnswers(sections: readonly Analysed[]): void {
  for (const section of sections) {
    const others = sections.filter((other) => other !== section);
    // A section that failed before its scope was read may declare anything.
    const unknown = others.some((other) => !other.scope);
    const augmented = unknown || others.some((other) => other.scope!.augments);
    const declared = new Set(
      others.flatMap((other) => [...(other.scope?.declared ?? [])]),
    );
    const applies = (risk: Risk) =>
      (!moduleLevel(risk.scope) || augmented) &&
      (unknown ||
        risk.names.some((name) => declared.has(`${risk.scope}\0${name}`)));
    section.result.links.forEach((link, index) => {
      const data = link.data as { targets?: unknown; reason?: Json };
      if (!data.targets || !section.risks[index]!.some(applies)) return;
      delete data.targets;
      data.reason ??= "compiler-baseline-shared-scope";
    });
  }
}

export function recoverCompilerBaseline(
  path: string,
  text: string,
  capturedText: (path: string) => string | undefined = outside,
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
  const occurrences = new Map<string, number>();
  const result: ParseResult = {
    status: "clean",
    diagnostics: [],
    symbols: [],
    links: [],
  };
  const analysed: Analysed[] = [];
  for (const { name, start, end, source } of sections) {
    if (!source) continue;
    const occurrence = (occurrences.get(name) ?? 0) + 1;
    occurrences.set(name, occurrence);
    let section: Analysed;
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
        risks: [],
      };
    }
    analysed.push(section);
  }
  const emit = compilerBaselineEmit(path, text, sections, capturedText);
  if (!emit?.separated) withholdMergedAnswers(analysed);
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
        ...(emit && { witness: emit.witness }),
        ...(transcript.workspace ? { initialWorkspace: true } : {}),
      },
    },
  };
}
