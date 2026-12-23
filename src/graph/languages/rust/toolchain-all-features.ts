// SPDX-License-Identifier: MIT
/**
 * The Rust route's second pass. rust-analyzer compiles one configuration,
 * default features, so code behind another feature gets no answer. After the
 * default answers are stored the route runs again with the features that
 * code waits for (toolchain-features.ts), or with every one
 * (`graph.rustAllFeatures`), and fills in what the first pass did not index
 * or had switched off, each answer recording that configuration (D17
 * clarified: an answer holds for the configuration it records). Features
 * that cannot be on together may make a build script fail; that withholds
 * only what depends on it (#349), and anything else that makes this pass
 * partial leaves that code without an answer.
 */
import type { GraphFile, Json, ToolchainRequest } from "../../types.js";
import { fileFacts } from "../../identity.js";
import type { LibraryImpls } from "./library-impls.js";
import { joinScip, type JoinOutcome } from "./toolchain-join.js";
import { macroItems, withMacroItems } from "./toolchain-macro-items.js";
import { gapOf, withoutScriptOutputs } from "./toolchain-script-gaps.js";
import {
  runAnalyzer,
  type AnalyzerRun,
  type RunControls,
  type RustInstallation,
} from "./toolchain.js";
import type { routeKey } from "./toolchain-key.js";
import { packageOf } from "./toolchain-inactive.js";
import { noteSnapshot, passBeforeEdit } from "./toolchain-kept.js";

type Files = readonly GraphFile[];

/** One pass's answers for `files`, withholding what its gaps reach. */
export function joinPass(
  run: AnalyzerRun,
  files: Files,
  projectId: string,
  libraryImpls: LibraryImpls,
  missingSites?: Map<string, number[]>,
) {
  const withheld = { ...run.withheld };
  const gapSymbols = new Set<string>();
  for (const file of files) {
    const gap = gapOf(run.scriptGaps, file.path);
    if (!gap) continue;
    withheld[file.path] ??= `build script of ${gap.package} did not finish`;
    for (const symbol of fileFacts(projectId, file).symbols)
      gapSymbols.add(symbol.id);
  }
  const answering = files.filter(
    (file) =>
      file.result.status !== "failed" &&
      !(file.path in withheld) &&
      (!run.facts.selected || file.path === run.facts.selected.source),
  );
  const items = macroItems(run.documents, answering);
  const joined = joinScip(
    run.documents,
    answering
      .map((file) => withMacroItems(file, items))
      .map((file) => ({
        path: file.path,
        text: file.text,
        result: file.result,
        symbolIds: fileFacts(projectId, file).symbols.map((s) => s.id),
      })),
    { ...run.facts, libraryImpls, expansions: run.expansions.files },
    false,
    missingSites,
  );
  const scriptWithheld = withoutScriptOutputs(
    joined,
    run.scriptGaps,
    gapSymbols,
  );
  return { joined, items, withheld, scriptWithheld };
}

function group<T>(groups: Map<string, T>, file: string, create: () => T): T {
  let value = groups.get(file);
  if (value === undefined) groups.set(file, (value = create()));
  return value;
}

/**
 * Takes out the pass's answers that name a macro call's item written
 * elsewhere than the one of that identity which is kept: with other
 * features on, another call can declare it.
 */
function dropOtherVersions(
  pass: ReturnType<typeof joinPass>,
  kept: ReturnType<typeof macroItems>,
  files: Files,
  projectId: string,
) {
  const places = (items: ReturnType<typeof macroItems>) =>
    new Map(
      files
        .filter(({ path }) => pass.items.has(path))
        .flatMap((file) =>
          fileFacts(projectId, withMacroItems(file, items)).symbols.map(
            ({ id, key }) => [id, key] as const,
          ),
        ),
    );
  const here = places(pass.items);
  const there = places(kept);
  for (const group of pass.joined.answers.values())
    for (const [index, id] of group)
      if (here.get(id) !== there.get(id)) group.delete(index);
}

/**
 * Takes out the pass's answers that name an item it also names, in code both
 * runs have, where the first run names another: which of the two is meant
 * there depends on the features, so nothing says it for the rest. An item
 * that has conditions of its own is left to the analysis, which asks if they
 * hold for the code that names it (index-builds.ts, `narrowBuilds`).
 */
function dropWhatDiffers(
  pass: JoinOutcome,
  joined: JoinOutcome,
  files: Files,
  projectId: string,
  /** Those found before an edit. */
  before: readonly string[] = [],
): { differs: Set<string>; dropped: number } {
  const named = (from: JoinOutcome, file: string, index: number) => {
    const library = from.libraryAnswers.get(file)?.get(index);
    return library
      ? `${library.unit} ${library.symbol}`
      : from.answers.get(file)?.get(index);
  };
  const differs = new Set<string>(before);
  const groups = [pass.answers, pass.libraryAnswers];
  for (const [file, group] of groups.flatMap((answers) => [...answers]))
    for (const index of group.keys()) {
      const first = named(joined, file, index);
      const second = named(pass, file, index);
      if (first && second && first !== second) differs.add(second);
    }
  if (differs.size)
    for (const file of files)
      fileFacts(projectId, file).symbols.forEach(({ id }, index) => {
        const { conditions } = (file.result.symbols[index]?.data ?? {}) as {
          conditions?: string[];
        };
        if (conditions?.length) differs.delete(id);
      });
  let dropped = 0;
  if (differs.size)
    for (const [file, group] of groups.flatMap((answers) => [...answers]))
      for (const index of [...group.keys()])
        if (differs.has(named(pass, file, index)!)) {
          group.delete(index);
          dropped++;
        }
  return { differs, dropped };
}

/** Only absent occurrences qualify. A rejected or ambiguous occurrence stays
 * rejected and an existing answer keeps the default pass's trace. */
function fillMissingSites(
  joined: JoinOutcome,
  extra: JoinOutcome,
  missing: ReadonlyMap<string, readonly number[]>,
  configuration: (file: string) => string,
  links: ReadonlyMap<string, GraphFile["result"]["links"]>,
) {
  for (const [file, indices] of missing) {
    if (extra.duplicateDocuments.has(file)) continue;
    const off = extra.switchedOff.get(file) ?? [];
    for (const index of indices) {
      // This pass has the code off too: it knows no better than the first.
      const { start, end } = links.get(file)![index]!.range;
      if (off.some(([from, to]) => from <= start && end <= to)) continue;
      const trace = extra.traces.get(file)?.get(index);
      if (!trace) continue;
      const target = extra.answers.get(file)?.get(index);
      const library = extra.libraryAnswers.get(file)?.get(index);
      if (target || library) {
        // An answer the default pass read from switched-off code goes.
        joined.answers.get(file)?.delete(index);
        joined.localAnswers.get(file)?.delete(index);
        joined.libraryAnswers.get(file)?.delete(index);
      }
      if (target) {
        group(joined.answers, file, () => new Map()).set(index, target);
        if (extra.localAnswers.get(file)?.has(index))
          group(joined.localAnswers, file, () => new Set<number>()).add(index);
      } else if (library) {
        group(joined.libraryAnswers, file, () => new Map()).set(index, library);
      } else continue;
      // Different sites in one function can use different compiler traces.
      // Keep the graph id for selection checks and use a separate lookup key.
      const fn = trace.enclosing && extra.functionTraces.get(trace.enclosing);
      const functionKey = fn && `all-features:${trace.enclosing}`;
      if (fn && functionKey) joined.functionTraces.set(functionKey, fn);
      group(joined.traces, file, () => new Map()).set(index, {
        ...trace,
        configuration: configuration(file),
        ...(functionKey ? { functionKey } : {}),
      });
    }
  }
}

/** The `degraded` report entries of a pass. */
export const degraded = (run: AnalyzerRun) => [
  ...run.scriptGaps.map(
    (gap) => `build script of ${gap.package} did not finish`,
  ),
  ...Object.entries(run.withheld).map(([file, why]) => `${file}: ${why}`),
];

/**
 * Runs the second pass for `files` (those the default pass did not index)
 * and merges its answers into `joined`. Returns the report note's entry.
 */
export async function allFeaturesPass(
  request: ToolchainRequest,
  args: {
    root: string;
    install: RustInstallation;
    rust: Files;
    files: Files;
    missingSites: ReadonlyMap<string, readonly number[]>;
    /** Only what these packages wait for; every feature when absent. */
    waiting: RunControls["waiting"];
    contexts: readonly { path: string; text?: string | undefined }[];
    workDir: string;
    base: Awaited<ReturnType<typeof routeKey>>;
    controls: RunControls;
    /** A run that leaves this pass to the next one loads a kept one only. */
    cacheOnly: boolean;
    projectId: string;
    libraryImpls: LibraryImpls;
    configuration: (run: AnalyzerRun, features: string) => string;
  },
  joined: JoinOutcome,
  /** The default pass's; this one adds those of the files it answers. */
  items: ReturnType<typeof macroItems>,
  configurations: Map<string, string>,
  /** Takes how Cargo builds each package with every feature on. */
  noteBuilds: (builds: AnalyzerRun["builds"]) => void,
): Promise<Record<string, Json>> {
  const { files } = args;
  const entry: Record<string, Json> = { files: files.length };
  let run: Awaited<ReturnType<typeof runAnalyzer>>;
  const controls: RunControls = {
    ...args.controls,
    ...(args.waiting ? { waiting: args.waiting } : { allFeatures: true }),
  };
  try {
    run = await runAnalyzer(
      args.root,
      args.install,
      args.rust.map(({ path, text, hash, result }) => ({
        path,
        text,
        hash,
        result,
      })),
      args.contexts,
      args.workDir,
      args.base,
      request.signal,
      controls,
      undefined,
      undefined,
      args.cacheOnly,
    );
  } catch (error) {
    if (request.signal?.aborted) throw error;
    return {
      ...entry,
      state: "unavailable",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
  // An edit leaves what it cannot have changed; the rest waits.
  const before =
    "pending" in run
      ? await passBeforeEdit(
          args.workDir,
          args.base,
          controls,
          args.rust,
          request.signal,
        )
      : undefined;
  if ("pending" in run) {
    if (!before?.run)
      return { ...entry, state: "pending", ...(before ? { edited: 0 } : {}) };
    run = before.run;
  }
  if ("unavailable" in run)
    return { ...entry, state: "unavailable", reason: run.unavailable };
  const { choice } = run;
  const configuration = (file: string) => {
    const pkg = choice && packageOf(choice.taken, file);
    return args.configuration(
      run,
      pkg
        ? `default features and ${pkg.features.join(", ")} of ${pkg.name}`
        : choice
          ? "default features and those other packages need"
          : "all features",
    );
  };
  if (choice) {
    entry.features = choice.taken.map(
      ({ name, features }) => `${name}: ${features.join(", ")}`,
    );
    entry.left = choice.left;
    if (!choice.taken.length) return { ...entry, state: "none" };
  }
  const indexed = new Set(run.documents.map((doc) => doc.path));
  const partial = [
    ...run.partial,
    ...run.facts.libraryRoots
      .filter((path) => !indexed.has(path) && (before?.files.has(path) ?? true))
      .map((path) => `crate root ${path} is not in the index`),
  ];
  const common = {
    ...entry,
    cached: run.cached,
    ...(degraded(run).length ? { degraded: degraded(run) } : {}),
  };
  if (partial.length)
    return {
      ...common,
      state: "partial",
      reason: partial[0]!,
      partial: partial.slice(0, 20),
    };
  // Every file supplies definitions. Take whole files skipped in the default pass.
  const rust = before
    ? args.rust.filter(({ path }) => before.files.has(path))
    : args.rust;
  const pass = joinPass(run, rust, args.projectId, args.libraryImpls);
  const answered = new Set(
    files.flatMap(({ path }) =>
      before && !before.files.has(path) ? [] : [path],
    ),
  );
  for (const [file, own] of pass.items)
    if (answered.has(file)) items.set(file, own);
  dropOtherVersions(pass, items, rust, args.projectId);
  const { differs, dropped } = dropWhatDiffers(
    pass.joined,
    joined,
    rust,
    args.projectId,
    before?.differs,
  );
  if (!before && !run.cached)
    await noteSnapshot(
      args.workDir,
      args.base,
      controls,
      args.rust,
      differs,
    );
  for (const [file, group] of pass.joined.answers)
    if (answered.has(file)) {
      joined.answers.set(file, group);
      configurations.set(file, configuration(file));
    }
  for (const [file, group] of pass.joined.libraryAnswers)
    if (answered.has(file)) {
      joined.libraryAnswers.set(file, group);
      configurations.set(file, configuration(file));
    }
  for (const [file, set] of pass.joined.localAnswers)
    if (answered.has(file)) joined.localAnswers.set(file, set);
  for (const [file, group] of pass.joined.traces)
    if (answered.has(file)) joined.traces.set(file, group);
  for (const file of answered) {
    const off = pass.joined.switchedOff.get(file);
    if (off) joined.switchedOff.set(file, off);
  }
  // A receiver's trace is its enclosing function's, kept by function id.
  for (const [id, trace] of pass.joined.functionTraces)
    if (!joined.functionTraces.has(id)) joined.functionTraces.set(id, trace);
  fillMissingSites(
    joined,
    pass.joined,
    args.missingSites,
    configuration,
    new Map(args.rust.map((file) => [file.path, file.result.links])),
  );
  noteBuilds(run.builds);
  return {
    ...common,
    ...(before
      ? { state: "pending", edited: before.files.size }
      : { state: "used" }),
    documents: pass.joined.documents,
    answeredFiles: answered.size,
    buildScriptWithheld: pass.scriptWithheld,
    ...(dropped ? { differs: dropped } : {}),
    join: pass.joined.counts as unknown as Json,
  };
}
