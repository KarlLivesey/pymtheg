// SPDX-License-Identifier: MIT
// One project's extraction: each file once, with the session rebuilt after
// checker overflows and compiler exceptions, and the failed files its
// program would include.
import { endlessTypes } from "./endless-types.js";
import type { ReadPlace } from "./function-bodies.js";
import {
  collectLooked,
  OUTSIDE,
  RETURNS,
  type LookedPlace,
} from "./looked-bodies.js";
import { absentBaseAssumption } from "./absent-base.js";
import ts from "typescript";
import { validSourceRange } from "../../identity.js";
import type { Diagnostic, GraphFile, Json, ParseResult } from "../../types.js";
import { CheckerLimit, extractFile, type RenameContext } from "./extract.js";
import type { libraryReader } from "./library.js";
import { producerStatistics } from "./object-producers.js";
import {
  fromVirtual,
  relativeSpecifier,
  toVirtual,
  type ProjectGroup,
  type ProjectModel,
} from "./project.js";
import { withItsExtension } from "./project-resolution.js";
import { receiverStatistics } from "./receiver-arms.js";
import { collectReads } from "./receiver-arms-walk.js";
import type { Renamed } from "./rename.js";
import type { FailedMerge } from "./failed-bindings.js";
import { entryProvenance } from "./workspace-entries.js";
import { assumedReaches, namesOfReaches } from "./assumption-reach.js";
import {
  COMPILER_FAILURE,
  compilerFailure,
  injectedExtractionFaults,
  isCompilerAssertion,
  MAX_LIMIT_RETRIES,
  MAX_PROGRAM_REBUILDS,
  statistics,
} from "./analysis-common.js";
import {
  failed,
  internalErrorMessage,
  invalidKeys,
  operationalFailure,
} from "./analysis-results.js";
import { isNestingFailure, isStackLimit } from "./nesting-limit.js";
import type { SourceOrderCheck } from "./analysis-source-order.js";
import { askedFile, forgetAsked, type Session } from "./analysis-session.js";

/** The key of a stack overflow met outside a guarded checker lookup. */
const UNATTRIBUTED_LIMIT = "\u0000stack";

/** What one project's extraction reads of its project's analysis. */
export interface GroupExtraction {
  readonly checkInOrder: SourceOrderCheck;
  readonly model: ProjectModel;
  readonly group: ProjectGroup;
  readonly captured: ReadonlySet<string>;
  readonly byPath: ReadonlyMap<string, GraphFile>;
  readonly libraries: ReturnType<typeof libraryReader>;
  /** The files the project's program asked for when it was opened. */
  readonly latestRequested: ReadonlySet<string> | undefined;
  /** Fails a file the compiler threw on after others read it. */
  readonly retract: (path: string, message: string) => void;
}

/**
 * The files that a file's lookups of object producers come to, but for itself,
 * sorted; and of each, in the same order, what they rest on in its function
 * bodies: each body's number, and there the names and "" for what is returned.
 * Under -1 the variables of the module whose writes count.
 */
function lookedPlaces(looked: ReadonlySet<LookedPlace>, path: string) {
  const byPath = new Map<string, Map<number, string[]>>();
  for (const { file, body, item } of looked) {
    const read = fromVirtual(file.fileName);
    if (read === undefined || read === path) continue;
    const bodies = byPath.get(read) ?? new Map<number, string[]>();
    byPath.set(read, bodies);
    if (body !== OUTSIDE || item !== RETURNS)
      bodies.set(body, [...(bodies.get(body) ?? []), item]);
  }
  const lookedInto = [...byPath.keys()].sort();
  return {
    lookedInto,
    lookedFor: lookedInto.map((read) =>
      [...byPath.get(read)!]
        .sort(([a], [b]) => a - b)
        .map(([body, items]) => [body, ...items.sort()]),
    ),
  };
}
/**
 * The project files that a file's receiver walks read, other than the file
 * itself, sorted; and of each, in the same order, the numbers of the function
 * bodies they read there, or null for the whole file.
 * Library and default-library files are not project files.
 */
function readPlaces(reads: ReadonlySet<ReadPlace>, path: string) {
  const byPath = new Map<string, Set<number> | null>();
  const namesBy = new Map<string, Set<string>>();
  for (const { file, body } of reads) {
    const read = fromVirtual(file.fileName);
    if (read === undefined || read === path) continue;
    if (typeof body === "object") {
      const names = namesBy.get(read) ?? new Set<string>();
      namesBy.set(read, names.add(body.name));
      if (!byPath.has(read)) byPath.set(read, new Set());
      continue;
    }
    const bodies = byPath.get(read);
    if (body === "whole" || bodies === null) byPath.set(read, null);
    else {
      const known = bodies ?? new Set<number>();
      if (body !== "outside") known.add(body);
      byPath.set(read, known);
    }
  }
  const followedInto = [...byPath.keys()].sort();
  return {
    followedInto,
    followedBodies: followedInto.map((read) => {
      const bodies = byPath.get(read);
      return bodies ? [...bodies].sort((a, b) => a - b) : null;
    }),
    // What each was searched for; nothing where the whole file counts.
    followedNames: followedInto.map((read) =>
      byPath.get(read) ? [...(namesBy.get(read) ?? [])].sort() : [],
    ),
  };
}

/**
 * Extraction for one project: `extractWith` extracts one file, and `unseen`
 * holds the failed files the project's program would include, growing when
 * the compiler throws on a file while extracting.
 */
export function groupExtractor(env: GroupExtraction) {
  const {
    model,
    group,
    captured,
    byPath,
    libraries,
    latestRequested,
    retract,
  } = env;
  // program-reader: module-resolution (scoped-readers.ts PROGRAM_READERS)
  const provenance = new WeakMap<
    ts.Program,
    Pick<RenameContext, "unbuilt" | "assumed" | "assumedOutside">
  >();
  const resolveModule = (
    session: Session,
    specifier: ts.StringLiteralLike,
  ): ReturnType<RenameContext["resolveModule"]> => {
    const source = specifier.getSourceFile();
    const from = fromVirtual(source.fileName);
    if (from === undefined) return undefined;
    const selfExport = model.denoSelfExport(specifier, from);
    if (selfExport !== undefined) return { path: selfExport };
    const selected = model.selectSpecifier(specifier.text, from);
    if (selected === undefined) return undefined;
    const { host, program } = session;
    const mode = relativeSpecifier(selected)
      ? program.getModeForUsageLocation(source, specifier)
      : undefined;
    const resolved =
      ts.resolveModuleName(
        selected,
        source.fileName,
        group.options,
        host,
        undefined,
        undefined,
        mode,
      ).resolvedModule ??
      (mode === ts.ModuleKind.ESNext
        ? withItsExtension(selected, source.fileName, group.options, host)
        : undefined);
    if (resolved === "directory")
      return { reason: "directory-import-not-allowed-in-esm" };
    const path =
      resolved &&
      fromVirtual(
        host.realpath?.(resolved.resolvedFileName) ?? resolved.resolvedFileName,
      );
    return path === undefined
      ? undefined
      : { path, withoutExtension: "withoutExtension" in resolved! };
  };
  /**
   * What a captured target file is. `script` means only: analysed, no
   * syntax errors, and no ES or CommonJS exports. A file that failed to
   * parse or bind is `unavailable`; one with syntax errors and no exports
   * found is `partial` (its exports cannot be ruled out).
   */
  const moduleKind = (
    session: Session,
    path: string,
  ): "module" | "script" | "invalid" | "unavailable" => {
    if (model.syntaxFailures.has(path)) return "invalid";
    if (model.parseFailures.has(path) || model.failures.has(path))
      return "unavailable";
    const source =
      session.program.getSourceFile(toVirtual(path)) ??
      session.host.getSourceFile(toVirtual(path), ts.ScriptTarget.Latest);
    // Parsing it just now may have found a syntax error.
    if (model.syntaxFailures.has(path)) return "invalid";
    if (!source) return "unavailable";
    const flags = source as ts.SourceFile & {
      externalModuleIndicator?: unknown;
      commonJsModuleIndicator?: unknown;
    };
    if (
      !!flags.externalModuleIndicator ||
      !!flags.commonJsModuleIndicator ||
      /(^|[^.\w$])(module\.exports|exports\.[\w$]+)\s*=/.test(source.text)
    )
      return "module";
    return "script";
  };
  /**
   * One extraction attempt. An exception becomes plain data: it holds
   * the compiler's stack frames and through them the checker, which a
   * rebuild must be free to release.
   */
  const extractOnce = (
    session: Session,
    path: string,
    data: { [key: string]: Json },
    diagnostics: Diagnostic[],
    renamed: Renamed | undefined,
    skip: Set<string>,
  ):
    | { result: ParseResult }
    | { limit: string }
    | { drop: string; blame: string | undefined }
    | { internal: string } => {
    forgetAsked();
    try {
      if (injectedExtractionFaults.has(path))
        throw new TypeError("injected internal fault (test)");
      const source = session.program.getSourceFile(toVirtual(path));
      if (!source) {
        const failure = session.failures.get(path);
        // The parser or binder exhausted its stack on this file: an
        // environment limit, like the checker's, not invalid code.
        if (failure?.includes("exhausted its stack"))
          return {
            result: operationalFailure(
              `${failure} (a resource limit of the TypeScript compiler in this environment, not a defect in the file; it is retried on the next index)`,
            ),
          };
        // Nested past this index's limits: failed, the same on every run.
        if (failure && isNestingFailure(failure))
          return { result: failed(failure) };
        // The compiler threw on it, or its project is too large: a
        // failed file with that reason.
        if (failure?.startsWith(COMPILER_FAILURE) || model.omitted.has(path))
          return { result: failed(failure!) };
        const refused = model.refusedIn(group, path);
        if (refused) return { result: failed(refused) };
        // Anything else the compiler threw is an internal error.
        throw Error(failure ?? "The compiler did not load this source");
      }
      // The rebuilt program has its own source file: start again.
      if (!env.checkInOrder(session.checker, source)) {
        session.renew();
        return extractOnce(session, path, data, diagnostics, renamed, skip);
      }
      if (!provenance.has(session.program))
        provenance.set(session.program, {
          unbuilt: entryProvenance(
            session.program,
            model.unbuiltEntries(session.host),
            captured,
          ),
          assumed: assumedReaches(session.program, session.host, model, group),
          assumedOutside: group.absentBases.map(absentBaseAssumption),
        });
      const lookups = producerStatistics.lookups;
      const receiverCalls = receiverStatistics.calls;
      // What its receiver walks (receiver-arms-walk.ts) read of other files, and
      // what its lookups of object producers (object-producers.ts) rest on.
      const {
        value: { value: extracted, reads },
        looked,
      } = collectLooked(() =>
        collectReads(() =>
          extractFile(
            source,
            session.checker,
            session.program,
            captured,
            diagnostics.map((item) => ({ ...item })),
            { ...data },
            // Settings from an uncaptured base are missing: see extract.ts.
            group.limitations.length > 0,
            {
              fresh: model.fresh,
              explicitTypes: group.explicitTypes === true,
              nodeGlobals: group.nodeGlobals,
              ...(renamed ? { renamed } : {}),
              resolveModule: (specifier) => resolveModule(session, specifier),
              hasDenoImports: model.hasDenoImports,
              selectSpecifier: model.selectSpecifier,
              workspaceReason: model.workspaceReason,
              ...provenance.get(session.program)!,
              workspaceBoundaryKnown: model.workspaceBoundaryKnown,
              entrySource: model.entrySource,
              isEntrySource: model.isEntrySource,
              skip,
              moduleKind: (target) => moduleKind(session, target),
              anyFailed: unseen.size > 0,
              unread: unseen,
              failedNames,
              failedMerges,
            },
            libraries,
          ),
        ),
      );
      // The core validates the batch as a whole. Check this file's
      // positions here so bad compiler facts can use the same drop
      // and rebuild path as a compiler exception.
      const length = byPath.get(path)!.text.length;
      if (
        source.text.length !== length ||
        extracted.symbols.some(
          ({ range }) => !validSourceRange(range, length),
        ) ||
        extracted.links.some(({ range }) => !validSourceRange(range, length)) ||
        extracted.diagnostics.some(
          ({ range }) => range && !validSourceRange(range, length),
        )
      )
        return {
          drop: `${COMPILER_FAILURE}: Invalid UTF-16 range in the extracted facts for ${path}`,
          blame: path,
        };
      // Keys the core would refuse (empty, duplicated, or a link
      // source that is no symbol) fail this file alone, as this
      // module's own fault: the core refuses a module's whole output
      // for one invalid file.
      const keyFault = invalidKeys(extracted);
      if (keyFault)
        return {
          result: operationalFailure(
            `${internalErrorMessage(path, Error(keyFault))} (only this file is affected)`,
          ),
        };
      statistics.extracted++;
      // Record calls into caches shared across files.
      const objectProducers = producerStatistics.lookups !== lookups;
      // A name in a function that another file calls is noted without a walk
      // (extract-checked.ts `record`).
      const places = readPlaces(reads, path);
      const receiverWalk =
        receiverStatistics.calls !== receiverCalls ||
        places.followedInto.length > 0;
      const result =
        objectProducers || receiverWalk
          ? {
              ...extracted,
              data: {
                ...(extracted.data as { [key: string]: Json }),
                ...(objectProducers && {
                  objectProducers: true,
                  ...lookedPlaces(looked, path),
                }),
                ...(receiverWalk && { receiverWalk: true }),
                ...places,
              },
            }
          : extracted;
      return { result };
    } catch (error) {
      if (error instanceof CheckerLimit) return { limit: error.key };
      if (isCompilerAssertion(error))
        return { drop: compilerFailure(error), blame: askedFile() };
      // Out of stack outside a guarded lookup: the checker's limit, taken
      // as one (rebuilt and retried); no lookup has this key to omit.
      if (isStackLimit(error)) return { limit: UNATTRIBUTED_LIMIT };
      return { internal: internalErrorMessage(path, error) };
    }
  };
  /** Extracts one file, rebuilding the session after checker overflows. */
  const extractWith = (
    session: Session,
    path: string,
    data: { [key: string]: Json },
    diagnostics: Diagnostic[],
    renamed: Renamed | undefined,
  ): ParseResult => {
    if (session.rebuilds > MAX_PROGRAM_REBUILDS)
      return operationalFailure(
        `The TypeScript checker overflowed so often in this project (${session.rebuilds} rebuilds) that the remaining files were not analysed`,
      );
    const skip = new Set<string>();
    for (let attempt = 0; ; attempt++) {
      const endless = endlessTypes.files;
      const outcome = extractOnce(
        session,
        path,
        data,
        diagnostics,
        renamed,
        skip,
      );
      if (endlessTypes.files > endless) session.release();
      if ("result" in outcome) return outcome.result;
      if ("limit" in outcome) {
        if (
          attempt < MAX_LIMIT_RETRIES &&
          session.rebuilds <= MAX_PROGRAM_REBUILDS
        ) {
          // The checker's state is untrustworthy after an overflow: retry
          // on a fresh one, without the lookup that overflowed.
          session.rebuild();
          skip.add(outcome.limit);
          continue;
        }
        // Never leave an overflowed checker in use for the next file.
        session.rebuild();
        return operationalFailure(
          `The TypeScript checker exhausted its stack more than ${MAX_LIMIT_RETRIES} times in this file`,
        );
      }
      if ("drop" in outcome) {
        // A compiler assertion or invalid range makes the file's facts
        // unavailable. Rebuild without it before extracting other files.
        const blamed =
          outcome.blame !== undefined && captured.has(outcome.blame)
            ? outcome.blame
            : path;
        session.drop(blamed, outcome.drop);
        markUnseen(blamed);
        retract(blamed, outcome.drop);
        if (blamed !== path) continue;
        return failed(outcome.drop);
      }
      return operationalFailure(outcome.internal);
    }
  };
  // Failed files this program would include (roots, or imported): any of
  // them might have declared something that changes a link.
  const unseen = new Set([
    ...(latestRequested ?? []),
    ...group.roots
      .map((root) => root.slice(1))
      .filter((path) => model.parseFailures.has(path)),
  ]);
  const failedNames = new Map<string, string[]>();
  const failedMerges = new Map<string, FailedMerge[]>();
  /**
   * What a failed file declares beyond itself: as far as the parser read
   * it, or, for a readable file left out (the compiler threw on it, or its
   * project is too large), all of it.
   */
  const globalsOf = (path: string) =>
    model.syntaxFailures.get(path) ??
    (model.omitted.has(path) ||
    model.refusedIn(group, path) !== undefined ||
    model.parseFailures.get(path)?.startsWith(COMPILER_FAILURE)
      ? model.declaredGlobals(path)
      : undefined);
  const noteGlobals = (path: string) => {
    const { names = [], merges = [] } = globalsOf(path) ?? {};
    for (const name of names)
      failedNames.set(name, [...(failedNames.get(name) ?? []), path].sort());
    for (const merge of merges)
      failedMerges.set(merge.name, [
        ...(failedMerges.get(merge.name) ?? []),
        { ...merge, file: path },
      ]);
  };
  // program-reader: failed-files (scoped-readers.ts PROGRAM_READERS)
  for (const path of [...unseen].sort()) noteGlobals(path);
  /** A file the compiler threw on while extracting: unseen from now on. */
  const markUnseen = (path: string) => {
    if (unseen.has(path)) return;
    unseen.add(path);
    noteGlobals(path);
  };
  /** The names by which the program's assumptions reach files. */
  const reachingNames = (session: Session) =>
    namesOfReaches(
      provenance.get(session.program)?.assumed ??
        assumedReaches(session.program, session.host, model, group),
    );
  return { extractWith, unseen, reachingNames };
}
