// SPDX-License-Identifier: MIT
// One project's extraction: each file once, with the session rebuilt after
// checker overflows and compiler exceptions, and the failed files its
// program would include.
import { posix } from "node:path";
import ts from "typescript";
import { validSourceRange } from "../../identity.js";
import type { Diagnostic, GraphFile, Json, ParseResult } from "../../types.js";
import {
  CheckerInstantiationLimit,
  type CheckerStopSite,
  flowLimit,
} from "./checker-bound.js";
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
import { receiverStatistics } from "./receiver-arms.js";
import { collectReads } from "./receiver-arms-walk.js";
import type { Renamed } from "./rename.js";
import { CAUSE_CAP, markTaintExhausted, taintExhausted } from "./taint.js";
import { rememberTaintStop, setTaintRetrySites } from "./taint-retry.js";
import { entryProvenance } from "./workspace-entries.js";
import {
  COMPILER_FAILURE,
  compilerFailure,
  exhaustedSessions,
  injectedExtractionFaults,
  isCompilerAssertion,
  MAX_LIMIT_RETRIES,
  MAX_PROGRAM_REBUILDS,
  noteExhausted,
  sharedBudgetQueries,
  statistics,
} from "./analysis-common.js";
import {
  failed,
  internalErrorMessage,
  invalidKeys,
  operationalFailure,
  withoutTaint,
  withoutUnknownCauses,
} from "./analysis-results.js";
import { isNestingFailure, isStackLimit } from "./nesting-limit.js";
import { askedFile, forgetAsked, type Session } from "./analysis-session.js";

/** The key of a stack overflow met outside a guarded checker lookup. */
const UNATTRIBUTED_LIMIT = "\u0000stack";

/** What one project's extraction reads of its project's analysis. */
export interface GroupExtraction {
  readonly model: ProjectModel;
  readonly group: ProjectGroup;
  readonly captured: ReadonlySet<string>;
  readonly byPath: ReadonlyMap<string, GraphFile>;
  readonly libraries: ReturnType<typeof libraryReader>;
  /** The files the project's program asked for when it was opened. */
  readonly latestRequested: ReadonlySet<string> | undefined;
  /** Whether `session` is the project's own program (not a neutral one). */
  readonly isNormal: (session: Session) => boolean;
  /** Fails a file the compiler threw on after others read it. */
  readonly retract: (path: string, message: string) => void;
}

/**
 * The project files a file's receiver walks read, other than the file
 * itself, sorted. Library and default-library files are not project files.
 */
function readPaths(reads: ReadonlySet<ts.SourceFile>, path: string): string[] {
  const paths = new Set<string>();
  for (const file of reads) {
    const read = fromVirtual(file.fileName);
    if (read !== undefined && read !== path) paths.add(read);
  }
  return [...paths].sort();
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
    isNormal,
    retract,
  } = env;
  // program-reader: module-resolution (scoped-readers.ts PROGRAM_READERS)
  const provenance = new WeakMap<
    ts.Program,
    ReturnType<typeof entryProvenance>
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
    const resolve = (
      text: string,
      resolutionMode: ts.ResolutionMode,
      resolutionHost = host,
    ) =>
      ts.resolveModuleName(
        text,
        source.fileName,
        group.options,
        resolutionHost,
        undefined,
        undefined,
        resolutionMode,
      ).resolvedModule;
    let resolved = resolve(selected, mode);
    if (!resolved && mode === ts.ModuleKind.ESNext) {
      // Preserve the legacy extension-only edge when adding a file
      // extension would reach that same file in the real mode. A
      // permissive lookup can also find an index or a package entry,
      // which an ESM directory import must never target.
      const fallback = resolve(selected, undefined);
      if (!fallback) return undefined;
      const candidate = posix.resolve(posix.dirname(source.fileName), selected);
      const withoutDirectory = {
        ...host,
        directoryExists: (name: string) =>
          name !== candidate &&
          name !== candidate + "/" &&
          (host.directoryExists?.(name) ?? true),
      };
      // A permissive result proves a directory edge when the literal
      // requests a directory, or withholding that directory changes
      // the compiler's selection. An empty directory proves nothing.
      if (
        /(?:\/|(?:^|\/)\.\.?)$/.test(selected) ||
        (host.directoryExists?.(candidate) &&
          resolve(selected, undefined, withoutDirectory)?.resolvedFileName !==
            fallback.resolvedFileName)
      )
        return { reason: "directory-import-not-allowed-in-esm" };
      if (
        // With rootDirs, a directory entry and an explicitly
        // extended file in another overlay can select the same path.
        posix.dirname(fallback.resolvedFileName) === posix.dirname(candidate) &&
        resolve(selected + fallback.extension, mode)?.resolvedFileName ===
          fallback.resolvedFileName
      )
        resolved = fallback;
    }
    const path =
      resolved &&
      fromVirtual(
        host.realpath?.(resolved.resolvedFileName) ?? resolved.resolvedFileName,
      );
    return path === undefined ? undefined : { path };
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
   * Set by the first renewal (`checkInOrder`): this project's later files,
   * in every session, are extracted without the source-order check, so a
   * project builds its program at most once more for it.
   */
  let checksOff = false;
  /**
   * The checker's own check of a JavaScript file, in source order, before
   * extraction asks about it. A JavaScript file's declared types come from
   * flow analysis (untyped `var`s, IIFE parameters, assignments), and the
   * checker keeps those answers when it meets them in source order, as tsc
   * does; extraction's lookups, out of that order, repeat long flow walks
   * (swc's 11 MB checked-in bundle: over 25 minutes against seconds for
   * tsc). Only the order the checker computes its answers in changes.
   *
   * The check may leave the checker in a state extraction would not have
   * produced: it threw, or it turned the checker's flow analysis off for
   * every later question (TS2563, `flowLimit`). Then the session is renewed
   * (not charged as an overflow rebuild), false is returned, and this file
   * and the project's later files are extracted without the check, as
   * before. Without a way to see that report, no file is checked.
   */
  const checkInOrder = (session: Session, source: ts.SourceFile): boolean => {
    if (
      !flowLimit.watched ||
      checksOff ||
      !(source.flags & ts.NodeFlags.JavaScriptFile)
    )
      return true;
    const reports = flowLimit.reports;
    let threw = false;
    try {
      (
        session.checker as ts.TypeChecker & {
          getDiagnostics(file: ts.SourceFile): readonly ts.Diagnostic[];
        }
      ).getDiagnostics(source);
    } catch {
      threw = true;
    }
    if (!threw && flowLimit.reports === reports) return true;
    checksOff = true;
    statistics.renewals++;
    session.renew();
    return false;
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
    | { taintStop: CheckerStopSite | undefined }
    | { drop: string; blame: string | undefined }
    | { internal: string } => {
    forgetAsked();
    if (exhaustedSessions.has(session)) markTaintExhausted(session.checker);
    else setTaintRetrySites(session, session.checker);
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
      if (!checkInOrder(session, source))
        return extractOnce(session, path, data, diagnostics, renamed, skip);
      if (!provenance.has(session.program))
        provenance.set(
          session.program,
          entryProvenance(
            session.program,
            model.unbuiltEntries(session.host),
            captured,
          ),
        );
      const lookups = producerStatistics.lookups;
      const budgetQueries = sharedBudgetQueries();
      const receiverCalls = receiverStatistics.calls;
      // The files this file's receiver walks read (receiver-arms-walk.ts).
      const { value: extracted, reads } = collectReads(() =>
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
            unbuilt: provenance.get(session.program),
            workspaceBoundaryKnown: model.workspaceBoundaryKnown,
            skip,
            moduleKind: (target) => moduleKind(session, target),
            anyFailed: unseen.size > 0,
            failedNames,
            failedFileSummary,
          },
          libraries,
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
      // Record calls into caches and budgets shared across files.
      const objectProducers = producerStatistics.lookups !== lookups;
      const sharedDependenceBudget = sharedBudgetQueries() !== budgetQueries;
      const receiverWalk = receiverStatistics.calls !== receiverCalls;
      const result =
        objectProducers || sharedDependenceBudget || receiverWalk
          ? {
              ...extracted,
              data: {
                ...(extracted.data as { [key: string]: Json }),
                ...(objectProducers && { objectProducers: true }),
                ...(receiverWalk && {
                  receiverWalk: true,
                  receiverReads: readPaths(reads, path),
                }),
                ...(sharedDependenceBudget && {
                  sharedDependenceBudget: true,
                }),
              },
            }
          : extracted;
      if (taintExhausted(session.checker)) {
        // Later checkers of this session (rebuilt from this program,
        // one file fewer at most) skip the walk: a rebuild per failing
        // file would otherwise repeat it to the budget each time.
        exhaustedSessions.add(session);
        return { result: withoutTaint(result) };
      }
      return { result: withoutUnknownCauses(result) };
    } catch (error) {
      if (error instanceof CheckerInstantiationLimit)
        return { taintStop: error.site };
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
      const outcome = extractOnce(
        session,
        path,
        data,
        diagnostics,
        renamed,
        skip,
      );
      if ("result" in outcome) return outcome.result;
      // A rebuild below inherits a walk that reached its budget.
      noteExhausted(session);
      if ("taintStop" in outcome) {
        if (
          attempt >= MAX_LIMIT_RETRIES ||
          session.rebuilds >= MAX_PROGRAM_REBUILDS ||
          !outcome.taintStop ||
          !rememberTaintStop(session, outcome.taintStop)
        )
          exhaustedSessions.add(session);
        session.rebuild();
        continue;
      }
      if ("limit" in outcome) {
        if (
          attempt < MAX_LIMIT_RETRIES &&
          session.rebuilds <= MAX_PROGRAM_REBUILDS
        ) {
          // The checker's state is untrustworthy after an overflow:
          // retry with dependencies warmed before omitting a lookup.
          if (!session.rebuild()) skip.add(outcome.limit);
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
        if (isNormal(session)) {
          markUnseen(blamed);
          retract(blamed, outcome.drop);
        }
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
  // The global names a failed file declares: as far as the parser read
  // it, or, for a readable file left out (the compiler threw on it, or
  // its project is too large), all of them.
  const namesOf = (path: string): readonly string[] =>
    model.syntaxFailures.get(path)?.names ??
    (model.omitted.has(path) ||
    model.refusedIn(group, path) !== undefined ||
    model.parseFailures.get(path)?.startsWith(COMPILER_FAILURE)
      ? model.globalNames(path)
      : []);
  // program-reader: failed-file-walk (scoped-readers.ts PROGRAM_READERS)
  const orderedUnseen = [...unseen].sort();
  let failedFileSummary = orderedUnseen.slice(0, CAUSE_CAP);
  for (const path of orderedUnseen)
    for (const name of namesOf(path))
      failedNames.set(name, [...(failedNames.get(name) ?? []), path]);
  /** A file the compiler threw on while extracting: unseen from now on. */
  const markUnseen = (path: string) => {
    if (unseen.has(path)) return;
    unseen.add(path);
    failedFileSummary = [...failedFileSummary, path].sort().slice(0, CAUSE_CAP);
    for (const name of namesOf(path))
      failedNames.set(name, [...(failedNames.get(name) ?? []), path].sort());
  };
  return { extractWith, unseen };
}
