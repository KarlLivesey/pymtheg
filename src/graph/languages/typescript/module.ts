// SPDX-License-Identifier: MIT
import ts from "typescript";
import { parseWithinLimit } from "./nesting-limit.js";
import { contentHash, parsedLinkIds } from "../../identity.js";
import type {
  AnalysisPath,
  AnalyzedFile,
  GraphFile,
  LanguageModule,
  LibraryTarget,
  LinkResolution,
  GraphLink,
  Json,
} from "../../types.js";
import { heldInputs } from "../../dependency-inputs.js";
import { InstallationError } from "../../own-files.js";
import { OPEN_REASONS } from "./handed-facts.js";
import { asAnalysed } from "./handed-decision.js";
import { joinHanded } from "./handed-join.js";
import { linkTargets } from "./link-targets.js";
import {
  projectModel,
  type ProjectModel,
  detachLibraryFiles,
  keptLibraryFiles,
  missingLibrary,
  releaseLibraryFiles,
  syntaxFailure,
  toVirtual,
  type ModelMemo,
} from "./project.js";
import { KEPT_PARSE_BYTES, type KeptParses } from "./project-parses.js";
import { checkSummaries, summarized } from "./stored-summary.js";
import { count, linkCheckProgress } from "../../work.js";

/** Complete records available to a scoped analysis with light input. */
const namedRecords = new WeakMap<object, Named>();

/**
 * Complete records are read only of the files that name one that still fails
 * to parse (`quiet`), or an edited one that lost a declaration. For other
 * paths they are undefined: a scoped edit that moves declaration keys falls
 * back to full analysis.
 */
async function linkedRecords(
  context: {
    files: readonly GraphFile[];
    changedFiles: readonly string[];
    previousFiles?: ReadonlyMap<string, GraphFile>;
    fullRecords?: (paths: readonly string[]) => Promise<GraphFile[]>;
  },
  paths: ReadonlySet<string>,
): Promise<Named> {
  // The paths `quiet` may read the namers' links for: as `quiet` decides,
  // a file failed as invalid code whose text still does not parse.
  const failing = new Set(
    context.files
      .filter(
        (file) =>
          file.result.status === "failed" &&
          (file.result.data as { invalid?: unknown } | undefined)?.invalid ===
            true &&
          syntaxFailure(file.path, file.text) !== undefined,
      )
      .map((file) => file.path),
  );
  if (process.env.PYMTHEG_TEST === "1") {
    // Check all edited and failed paths, even when no records are needed.
    const asked = new Set(context.changedFiles);
    for (const file of context.files)
      if (file.result.status === "failed") asked.add(file.path);
    checkSummaries(
      context.files.filter(
        (file) =>
          (file.result.data as { analyzer?: unknown } | undefined)?.analyzer ===
          MODULE_VERSION,
      ),
      await context.fullRecords!([...paths]),
      paths,
      asked,
    );
  }
  // An edited file that no longer has a declaration it had: whether others
  // name it is read of them.
  for (const path of context.changedFiles) {
    const before = context.previousFiles?.get(path);
    const file = context.files.find((item) => item.path === path);
    const source = before && file && surfaceSource(path, file.text);
    if (source && rekeyKept(before.result.symbols, declaredIn(source)).lost)
      failing.add(path);
  }
  if (!failing.size) {
    count("analyze.typescript.namedRecords", 0);
    return { records: () => undefined };
  }
  // A held record may have links instead of a stored summary.
  const namers = new Map<string, string[]>();
  const add = (path: string, namer: string) => {
    const list = namers.get(path);
    if (list) list.push(namer);
    else namers.set(path, [namer]);
  };
  for (const file of context.files) {
    const recorded = recordedPaths(file);
    if (recorded) {
      for (const path of recorded) if (failing.has(path)) add(path, file.path);
    } else if (file.result.links.length) {
      const links = JSON.stringify(file.result.links);
      for (const path of failing)
        if (links.includes(JSON.stringify(path))) add(path, file.path);
    }
  }
  const read = [
    ...new Set([...failing].flatMap((path) => namers.get(path) ?? [])),
  ];
  const whole = read.length ? await context.fullRecords!(read) : [];
  count("analyze.typescript.namedRecords", whole.length);
  const byPath = new Map(whole.map((file) => [file.path, file]));
  return {
    records: (path) =>
      failing.has(path)
        ? (namers.get(path) ?? []).map((namer) => byPath.get(namer)!)
        : undefined,
  };
}

/** A record's recorded `linkPaths` (stored-summary.ts), if it has them. */
const recordedPaths = (file: GraphFile): string[] | undefined => {
  const recorded = (file.result.data as { linkPaths?: unknown } | undefined)
    ?.linkPaths;
  return Array.isArray(recorded)
    ? recorded.filter((path): path is string => typeof path === "string")
    : undefined;
};

/** The kept state name of the project model's per-file memo. */
const MODEL_MEMO = "project-model-memo";
/** The kept state name of the last scoped run's parsed files. */
const KEPT_PARSES = "scoped-parses";
/** The kept state name of the parsed library files (keptLibraryFiles). */
const LIBRARY_FILES = "library-files";
/** Above this estimate (ModelMemo.bytes) the memo is not kept. */
export const MODEL_MEMO_BYTES = 64 * 1024 * 1024;
import { OUTLINED_NAMES } from "./module-claims.js";
import { receiverStatistics } from "./receiver-arms.js";
import type { ModuleNames } from "./rename.js";
import {
  MODULE_VERSION,
  statistics,
  type TypeScriptModuleOptions,
} from "./analysis-common.js";
import { failedDigest, invalidResult } from "./analysis-results.js";
import { analysisWorkers, runAnalysisInWorkers } from "./analysis-parallel.js";
import { collectGarbage } from "../../collect-garbage.js";
import { usableMemory } from "../../usable-memory.js";
import { endWorkers, type StartedWorker } from "./started-worker.js";
import { runAnalysis } from "./analysis-run.js";
import { rekeyKept, surfaceSource } from "./scoped.js";
import { declaredIn } from "./symbols.js";
import {
  OTHER_MEMBERS,
  OTHERS_READ_IT,
  retriedOnly,
  scopedAnalysis,
  scopedCandidate,
  type Named,
} from "./analysis-scoped.js";
import { forgetAsked, type Scope } from "./analysis-session.js";

// The module's analysis is split by responsibility into the analysis-*.ts
// files; these names are part of its interface.
export { mergeTied } from "./analysis-merge.js";
export { internalErrorMessage, invalidKeys } from "./analysis-results.js";

/**
 * TypeScript and JavaScript through the TypeScript compiler: the module's
 * analysis, which its entry (index.ts) loads on first use. Analyze-only: one
 * Program per owning config, built over the captured snapshot through a virtual
 * host. Analysis records each link's checker targets as (file, symbol key)
 * facts; resolve maps those facts to symbol IDs.
 */

/** The receiver walk's counters (C-41): member calls walked, expressions computed. */
export { receiverStatistics };

// Unreadable files keep their byte hash but have no text. The decoder
// preserves a UTF-16 byte-order mark, so either byte order can be verified
// against the original hash without adding an encoding field to the store.
function readable(file: GraphFile): boolean {
  if (contentHash(Buffer.from(file.text, "utf8")) === file.hash) return true;
  if (!file.text.startsWith("\uFEFF")) return false;
  const bytes = Buffer.from(file.text, "utf16le");
  return (
    contentHash(bytes) === file.hash ||
    contentHash(bytes.swap16()) === file.hash
  );
}

/**
 * The analysis of one module instance (index.ts `typescriptModule`); tests
 * pass `hooks` (see TypeScriptModuleOptions) to inject limits and faults
 * without changing any global state.
 */
export function typescriptAnalysis(
  hooks: TypeScriptModuleOptions,
): Required<Pick<LanguageModule, "analyze" | "resolve">> {
  const module: Required<Pick<LanguageModule, "analyze" | "resolve">> = {
    async analyze(context) {
      /** This analysis's decline reasons, in order, for its index report. */
      const declines: string[] = [];
      /** Counts why a scoped analysis was not used; the full analysis follows. */
      const declined = (reason: string): undefined => {
        statistics.declined[reason] = (statistics.declined[reason] ?? 0) + 1;
        declines.push(reason);
      };
      const firstIndex = context.firstIndex === true;
      const note = (path: AnalysisPath["path"]) =>
        context.notePath?.({
          path,
          ...(declines.length && { declined: [...declines] }),
          ...(firstIndex && { note: "no previous index" }),
        });
      let files = context.files.filter(readable);
      // Unchanged snapshot: stored facts came from a complete analysis of these
      // exact sources and contexts by this module version, so they are reused
      // without building a program. The core retries a failed file whose content
      // marker is absent; if every changed file is such a failed file with the
      // same content as recorded (`failedFilesDigest`), nothing else can
      // differ: only it is parsed again, for its diagnostics.
      const changed = new Set(context.changedFiles);
      const kept = files.filter((file) => !changed.has(file.path));
      const dataOf = (file: GraphFile) =>
        (file.result.data ?? {}) as {
          analyzer?: unknown;
          failedFilesDigest?: string;
          invalid?: boolean;
        };
      // A failure a sync keeps unchanged (#926: an internal error, a
      // compiler limit; retried by the next explicit index) carries no
      // analysis data: it stands as stored, and the others are checked.
      const analysed = kept.filter(
        (file) =>
          file.result.status !== "failed" ||
          dataOf(file).analyzer !== undefined,
      );
      const recorded = analysed[0] && dataOf(analysed[0]).failedFilesDigest;
      // The recorded failed files, if only their markers changed: the kept
      // files that failed as invalid code and every changed file, each with
      // its current content.
      const expected = failedDigest([
        ...kept
          .filter((file) => dataOf(file).invalid === true)
          .map((file) => [file.path, file.hash] as const),
        ...files
          .filter((file) => changed.has(file.path))
          .map((file) => [file.path, file.hash] as const),
      ]);
      if (
        !context.changedContextFiles.length &&
        analysed.length > 0 &&
        analysed.every(
          (file) =>
            dataOf(file).analyzer === MODULE_VERSION &&
            dataOf(file).failedFilesDigest === recorded,
        ) &&
        [...changed].every((path) =>
          files.some((item) => item.path === path),
        ) &&
        expected === recorded
      ) {
        const again = files
          .filter((file) => changed.has(file.path))
          .map((file) => [file, syntaxFailure(file.path, file.text)] as const);
        if (again.every(([, failure]) => failure)) {
          statistics.reused++;
          note("reused");
          const checked = again.map(([file, failure]) => ({
            path: file.path,
            result: {
              ...invalidResult(failure!, recorded),
              failureKind: "content" as const,
            },
          }));
          // Where the core accepts a scoped result, only the files parsed
          // again are decided again: the kept ones keep their stored
          // decisions, so another language's edit resolves nothing here.
          if (context.previousFiles)
            return {
              files: checked,
              resolutionFiles: checked.map((file) => file.path),
            };
          // A light input holds no links: the stored records are read whole.
          if (context.fullRecords)
            return context
              .fullRecords(kept.map((file) => file.path))
              .then((whole) => [
                ...whole.map((file) => ({
                  path: file.path,
                  result: file.result,
                })),
                ...checked,
              ]);
          return [
            ...kept.map((file) => ({ path: file.path, result: file.result })),
            ...checked,
          ];
        }
      }
      // Per-file results of the last scoped model (renames, import scans)
      // are kept between runs and reused where their inputs are the same
      // (ModelMemo). Taken, so only this analysis holds them: a scoped
      // model reuses them and records its own, kept if it succeeds; a full
      // analysis lets them go before it builds anything.
      // The parsed files of the last scoped run (KeptParses) likewise.
      const scoped: {
        memo: ModelMemo | undefined;
        parses: KeptParses | undefined;
        model: ProjectModel | undefined;
      } = {
        memo: context.kept?.take(MODEL_MEMO, MODULE_VERSION) as
          | ModelMemo
          | undefined,
        parses: context.kept?.take(KEPT_PARSES, MODULE_VERSION) as
          | KeptParses
          | undefined,
        model: undefined,
      };
      const buildModel = (
        inScope = false,
        names?: ReadonlyMap<string, ModuleNames>,
      ) => {
        const model = projectModel(
          files,
          context.contextFiles,
          context.dependencyInputs,
          hooks.programCharacters,
          undefined,
          inScope && context.kept ? { previous: scoped.memo } : undefined,
          inScope && context.kept ? { kept: scoped.parses } : undefined,
          names,
        );
        if (inScope) scoped.model = model;
        return model;
      };
      /**
       * A failed file (its own syntax errors) that declares nothing beyond itself
       * and that stored links name only as the specifier of an import with
       * no bindings (`import "./fixture"`). No name binds the failed file, so
       * no link rests on it (failed-dependence.ts).
       * Other failures in a loading program require the full analysis.
       */
      const quietFailures = new Map<string, boolean>();
      let storedResults: { item: GraphFile; links: string }[] | undefined;
      /** The complete records that name a path (light input), if known. */
      const named = namedRecords.get(context);
      // Undefined when the records naming `path` were not read (an edited
      // file that parses: `quiet` is not asked about it).
      const resultLinks = (path: string) => {
        if (!named)
          return (storedResults ??= [
            ...files,
            ...(context.previousFiles?.values() ?? []),
          ].map((item) => ({
            item,
            links: JSON.stringify(item.result.links),
          })));
        const records = named.records(path);
        return (
          records &&
          [...records, ...(context.previousFiles?.values() ?? [])].map(
            (item) => ({ item, links: JSON.stringify(item.result.links) }),
          )
        );
      };
      const sideEffectImport = (file: GraphFile, start: number) => {
        const parsed = parseWithinLimit(
          toVirtual(file.path),
          file.text,
          ts.ScriptTarget.Latest,
          true,
        );
        // Past the nesting limit: not read (nesting-limit.ts).
        if ("failure" in parsed) return false;
        const source = parsed.source;
        return source.statements.some(
          (statement) =>
            ts.isImportDeclaration(statement) &&
            !statement.importClause &&
            statement.moduleSpecifier.getStart(source) === start,
        );
      };
      const quiet = (path: string): boolean => {
        const known = quietFailures.get(path);
        if (known !== undefined) return known;
        const file = files.find((item) => item.path === path);
        const failure =
          file?.result.status === "failed" &&
          (file.result.data as { invalid?: unknown } | undefined)?.invalid ===
            true
            ? syntaxFailure(path, file.text)
            : undefined;
        const named = JSON.stringify(path);
        const linked =
          failure &&
          !failure.names.length &&
          !failure.merges.length &&
          resultLinks(path);
        const answer =
          !!linked &&
          linked.every(
            ({ item, links }) =>
              !links.includes(named) ||
              item.result.links.every(
                (link) =>
                  !JSON.stringify(link).includes(named) ||
                  (link.kind === "imports" &&
                    sideEffectImport(item, link.range.start)),
              ),
          );
        quietFailures.set(path, answer);
        return answer;
      };
      // A scoped attempt can decline or throw. Full analysis builds its own
      // model and programs in either case.
      const giveUp =
        context.dependencyInputs && heldInputs(context.dependencyInputs);
      /** Worker processes that compared the edit, for the full analysis. */
      const started: StartedWorker[] = [];
      const free = usableMemory();
      try {
        try {
          const attempt = {
            context,
            files,
            hooks,
            firstIndex,
            declined,
            quiet,
            buildModel: () => buildModel(true),
            run,
            workers: (model: ProjectModel) =>
              Object.keys(hooks).length
                ? 0
                : analysisWorkers(model, files.length, context.reservedMemory),
            started,
            ...(named ? { named } : {}),
          };
          const candidate = scopedCandidate(attempt);
          if (candidate) {
            const analysed = (dependents: typeof candidate.dependents) =>
              scopedAnalysis(
                attempt,
                candidate.path,
                candidate.previous,
                candidate.retried,
                candidate.sharedReceiverPrograms,
                candidate.sameSyntax,
                candidate.outside,
                candidate.walkers,
                dependents,
                candidate.contained,
              );
            let result = candidate.retriedOnly
              ? retriedOnly(attempt, candidate.retried)
              : await analysed(candidate.dependents);
            if (
              !result &&
              candidate.otherwise &&
              OTHERS_READ_IT.has(declines.at(-1))
            ) {
              const scanned = declines.pop() === OTHER_MEMBERS;
              result = await analysed(
                scanned ? { scanned } : candidate.otherwise,
              );
            }
            if (result) {
              note(candidate.retriedOnly ? "reused" : "scoped");
              const memo = scoped.model?.memo;
              if (memo && memo.bytes <= MODEL_MEMO_BYTES)
                context.kept?.set(MODEL_MEMO, MODULE_VERSION, memo);
              const parses = scoped.model?.keptParses(
                // A worker that is ended when it rests with too much keeps less.
                context.kept?.programBytes === undefined
                  ? KEPT_PARSE_BYTES / 2
                  : KEPT_PARSE_BYTES,
              );
              if (parses)
                context.kept?.set(KEPT_PARSES, MODULE_VERSION, parses);
              return result;
            }
          }
        } catch {
          context.signal?.throwIfAborted();
          declined("an exception");
        }
        // Cancelled while it was compared, whatever that found.
        context.signal?.throwIfAborted();
        // The full analysis must not grow over what the session kept: let it
        // go. A declined scoped attempt's programs are reachable from the
        // cached library files and the last node asked about (C-40), and
        // through them its host and the kept state.
        const held = !!(scoped.memo ?? scoped.parses ?? scoped.model);
        scoped.memo = undefined;
        scoped.parses = undefined;
        scoped.model = undefined;
        if (held) {
          detachLibraryFiles();
          forgetAsked();
        }
        // The full analysis reads the installed declarations afresh.
        giveUp?.();
        if (context.dependencyInputs) context.dependencyInputs.refreshed = true;
        note("full");
        if (context.releaseStoredResults) {
          storedResults = undefined;
          kept.length = 0;
          files.length = 0;
          context.releaseStoredResults();
          files = context.files.filter(readable);
        }
        // Held until the model has them, no longer.
        const names = context.runState?.get(OUTLINED_NAMES) as
          | ReadonlyMap<string, ModuleNames>
          | undefined;
        context.runState?.delete(OUTLINED_NAMES);
        const model = buildModel(false, names);
        // Collected before the analysis begins, once the model is built: until
        // then an optimizing compile of the declined attempt's checker code
        // can still hold its closures, and through them its program (V8).
        if (held) context.kept?.release();
        if (started.length && !context.kept) collectGarbage();
        const sink = sinkOf();
        // Project groups are independent programs: a full analysis spreads
        // them over worker threads when free memory holds more than one
        // worker's heap (analysis-parallel.ts). Test hooks run in this thread.
        // What was free before the attempt is again: its programs are let go,
        // and what the started workers hold is theirs.
        const reserved =
          (context.reservedMemory ?? 0) +
          (started.length ? usableMemory() - free : 0);
        const workers = analysisWorkers(
          model,
          files.length,
          reserved,
          context.notice,
        );
        if (workers && sink && !Object.keys(hooks).length)
          return await runAnalysisInWorkers(
            inputsOf(),
            context.contextFiles,
            context.dependencyInputs,
            model,
            sink,
            workers,
            context.signal,
            reserved,
            started,
          );
        return run(model);
      } finally {
        endWorkers(started);
      }
      function sinkOf() {
        const { emit, reviseEmitted } = context;
        return emit && reviseEmitted ? { emit, reviseEmitted } : undefined;
      }
      function inputsOf() {
        return {
          files,
          dependencyInputs: context.dependencyInputs,
          hooks,
          quiet,
          progress: context.progress,
        };
      }
      function run(model: ProjectModel, scope?: Scope): AnalyzedFile[] {
        return runAnalysis(inputsOf(), model, scope, sinkOf());
      }
    },
    async resolve(
      { symbols, links, stored, resolutionFiles, projectId },
      linkProgress,
    ) {
      const byKey = new Map<string, string>();
      for (const symbol of symbols)
        if (symbol.module === "typescript")
          byKey.set(`${symbol.file}\0${symbol.key}`, symbol.id);
      // What callers hand over settles calls that no program could.
      const open = new Map<string, GraphLink>();
      if (stored)
        for (const link of links) {
          const { callers, reason } = (link.data ?? {}) as {
            callers?: Json;
            reason?: string;
          };
          if (callers || OPEN_REASONS.has(reason!)) open.set(link.id, link);
        }
      const settled = stored
        ? await joinHanded({
            stored,
            reasons: OPEN_REASONS,
            ...(resolutionFiles && { files: resolutionFiles }),
            linkAt: (file, place) =>
              open.get(parsedLinkIds(projectId, "typescript", file)(place)),
          })
        : new Map<string, LinkResolution>();
      const resolutions: LinkResolution[] = [];
      const report = linkCheckProgress(links.length, linkProgress);
      let checked = 0;
      for (const link of links) {
        report?.(checked++);
        const decided = settled.get(link.id);
        if (decided) {
          resolutions.push(decided);
          continue;
        }
        const analysed = asAnalysed(link.data);
        if (analysed !== link.data) {
          // Settled before, by callers that are gone.
          resolutions.push({
            linkId: link.id,
            targetId: null,
            data: analysed ?? null,
          });
          continue;
        }
        const data = link.data as
          | {
              libraryFacts?: LibraryTarget[];
              reason?: string;
            }
          | undefined;
        // Only these places' symbols are read (`targetFiles`).
        const facts = linkTargets(link);
        const ids = [
          ...new Set(
            facts
              .map((fact) => byKey.get(`${fact.file}\0${fact.key}`))
              .filter((id): id is string => id !== undefined),
          ),
        ];
        // Never a guess: a set with a lost target (failed file) or a possible
        // declaration outside the project (`reason`) is not narrowed, neither to
        // one definite target nor to a candidate set that omits a possibility.
        const complete = ids.length === facts.length && !data?.reason;
        if (!complete) continue;
        const libraries = data?.libraryFacts ?? [];
        if (libraries.length) {
          if (ids.length + libraries.length === 1)
            resolutions.push({ linkId: link.id, library: libraries[0]! });
          else
            resolutions.push({ linkId: link.id, candidateIds: ids, libraries });
        } else if (ids.length === 1)
          resolutions.push({ linkId: link.id, targetId: ids[0]! });
        else if (ids.length >= 2)
          resolutions.push({ linkId: link.id, candidateIds: ids });
      }
      report?.(checked);
      return resolutions;
    },
  };
  // C-40: an analysis leaves no program behind (see releaseLibraryFiles),
  // nor the last node a checker was asked about, which holds its file.
  // An analysis that completes in a session (auto-sync, the daemon) keeps
  // the parsed library files for the session's next run, as a kept value
  // the session disposes when it lets it go (keptLibraryFiles): parsing them
  // again cost each edit's sync a quarter of a second.
  const analyze = module.analyze;
  module.analyze = (given) => {
    // Taken: unless this analysis keeps them again, they are let go on
    // every way out of it (`release`).
    given.kept?.take(LIBRARY_FILES, MODULE_VERSION);
    const release = (completed: boolean) => {
      const libraries = completed && given.kept && keptLibraryFiles();
      if (libraries) given.kept!.set(LIBRARY_FILES, MODULE_VERSION, libraries);
      else releaseLibraryFiles();
      forgetAsked();
    };
    // Each result records what other files' analyses read of its links
    // (stored-summary.ts), so a later scoped run reads light records.
    const paths = new Set(given.files.map((file) => file.path));
    const summary = (file: AnalyzedFile): AnalyzedFile => {
      const result = summarized(file.result, paths);
      return result === file.result ? file : { ...file, result };
    };
    const { emit, reviseEmitted } = given;
    const context: typeof given = {
      ...given,
      ...(emit && { emit: (file) => emit(summary(file)) }),
      ...(reviseEmitted && {
        reviseEmitted: (revise) =>
          reviseEmitted((file) => summary(revise(file))),
      }),
    };
    const summarizedOutput = (output: Awaited<ReturnType<typeof analyze>>) =>
      "files" in output
        ? { ...output, files: output.files.map(summary) }
        : output.map(summary);
    const finished = (output: Awaited<ReturnType<typeof analyze>>) => {
      const missing = missingLibrary();
      release(!missing);
      if (missing) throw new InstallationError(missing.file, missing.reason);
      return summarizedOutput(output);
    };
    const start = async () => {
      let output: Awaited<ReturnType<typeof analyze>>;
      try {
        output = await analyze(context);
      } catch (error) {
        release(false);
        throw error;
      }
      return finished(output);
    };
    // Only a scoped analysis reads other files' links (it needs the
    // previous records the core hands when it can reuse the analysis).
    if (!given.fullRecords || !given.previousFiles) return start();
    // A read that fails or is cancelled before the analysis starts lets the
    // taken library files go as well.
    return linkedRecords(given, paths).then(
      (named) => {
        namedRecords.set(context, named);
        return start();
      },
      (error: unknown) => {
        release(false);
        throw error;
      },
    );
  };
  return module;
}
