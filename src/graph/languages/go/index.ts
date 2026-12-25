// SPDX-License-Identifier: MIT
import claims from "./claims.js";
import { realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  AnalyzedFile,
  GraphFile,
  Json,
  LanguageModule,
  ParseResult,
  ProjectAnalysisContext,
  ResolvedAnalysis,
  ScopedAnalysis,
  SourceInput,
} from "../../types.js";
import { count, stage } from "../../work.js";
import {
  absentInput,
  keepAbsentInputs,
  retryNextRun,
} from "../../dependency-inputs.js";
import { compare } from "../../identity.js";
import { readGoFile } from "./compiled-reader.js";
import { dependencyReadsFolder } from "./dependency-cache.js";
import { goModCache } from "./dependency-names.js";
import type { DependencySource } from "./dependency-table.js";
import { directoryOf, importPathOf, readLayout } from "./gomod.js";
import { packageHosts } from "./file-changes.js";
import { affectedFiles, wholeRecords } from "./incremental.js";
import { GO_MODULE_VERSION, type FileFact } from "./model.js";
import { resolveWithNotes } from "./link-notes.js";
import { installation, runHelper } from "./toolchain.js";
import {
  factFor,
  fileStatus,
  parseFacts,
  type ToolchainFacts,
} from "./toolchain-facts.js";

const ID = claims.id;
/** Key of the one package symbol hosted per directory package (added by analyze). */
const PACKAGE_KEY = "package";

/**
 * How the resolver reads a dependency's file (dependency-table.ts), when
 * the snapshot has a go.sum whose modules' source may be read.
 */
async function dependencyParser({
  contextFiles,
  root,
}: ProjectAnalysisContext): Promise<DependencySource | undefined> {
  if (!contextFiles.some((file) => file.path.endsWith("go.sum")))
    return undefined;
  return {
    parse: (path, text) => readGoFile(path, text, true),
    readsFolder: await dependencyReadsFolder(root),
    unreadable: new Map(),
    absent: new Set(),
  };
}

/**
 * Warns of each dependency file that could not be read. One that may be read
 * another time is recorded, so that the next index run tries it again, and so
 * is each path that is not in the module cache, for the run after a download.
 * Either makes that run analyse everything: until then a `scoped` one keeps
 * what is still absent.
 */
function recordDependencies(
  { notice, dependencyInputs }: ProjectAnalysisContext,
  source: DependencySource | undefined,
  scoped: boolean,
): void {
  if (dependencyInputs?.previous.size) dependencyInputs.refreshed = true;
  if (dependencyInputs && scoped) keepAbsentInputs(dependencyInputs);
  if (!source) return;
  const { unreadable, absent } = source;
  const cache = goModCache(process.env);
  if (dependencyInputs && cache)
    for (const path of [...absent].sort(compare))
      absentInput(
        dependencyInputs,
        `go-module-cache:${path}`,
        join(cache, path),
      );
  for (const [file, { failed, transient }] of unreadable) {
    notice?.({
      code: "go-dependency-unreadable",
      message: `Links to a dependency's package have no target, because ${file} cannot be read: ${failed}`,
      files: [],
    });
    if (transient && dependencyInputs)
      retryNextRun(dependencyInputs, `${file}#go-reader`);
  }
}

function parseGo({ path, text }: SourceInput): ParseResult {
  return readGoFile(path, text);
}

/**
 * The opt-in toolchain route's facts for this snapshot (W3-L), or undefined
 * with a report note saying why they are not available. Source-only links
 * stand wherever there is no fact.
 */
async function toolchainFacts(
  request: NonNullable<
    Parameters<NonNullable<LanguageModule["analyze"]>>[0]["toolchain"]
  >,
  files: Parameters<NonNullable<LanguageModule["analyze"]>>[0]["files"],
  contextFiles: Parameters<
    NonNullable<LanguageModule["analyze"]>
  >[0]["contextFiles"],
): Promise<ToolchainFacts | undefined> {
  const unavailable = (reason: string) => {
    request.note({ status: "unavailable", reason });
    return undefined;
  };
  if (!contextFiles.some((file) => file.path === "go.mod"))
    return unavailable("no go.mod at the project root");
  if (contextFiles.some((file) => file.path === "go.work"))
    return unavailable("go.work workspaces are not supported yet");
  const workDir = resolve(request.workDir, "go");
  const install = await installation(
    request.setting,
    request.environment,
    workDir,
    request.root,
    request.signal,
  );
  if ("unavailable" in install) return unavailable(install.unavailable);
  const sources = files
    .filter((file) => file.path.endsWith(".go"))
    .map((file) => ({ path: file.path, text: file.text, hash: file.hash }));
  // An absolute, symlink-free root: go reports file paths under it, and the
  // overlay of the snapshot's files is keyed by the same paths.
  let root: string;
  try {
    root = await realpath(resolve(request.root));
  } catch {
    return unavailable(`the project root ${request.root} cannot be read`);
  }
  const run = await runHelper(
    root,
    install,
    sources,
    workDir,
    request.signal,
    {},
    request.toolsDir ? resolve(request.toolsDir, "go") : workDir,
  );
  if ("unavailable" in run) return unavailable(run.unavailable);
  const facts = parseFacts(
    run.output,
    new Map(files.map((file) => [file.path, file.text])),
  );
  // The configuration as the installation reports it, on every record.
  facts.configuration = install.configuration;
  if (facts.listFailed)
    return unavailable(`go list failed: ${facts.errors[0] ?? "no output"}`);
  request.note({
    status: "available",
    go: install.go,
    version: facts.goVersion,
    configuration: install.configuration,
    cached: run.cached,
    key: run.key,
    // An observation only; nothing depends on it.
    helperMs: Math.round(run.elapsedMs),
    packages: facts.packages,
    universeClean: facts.universe,
    errors: facts.errors.slice(0, 20),
  });
  return facts;
}

/** Whether two results of one file carry the same toolchain facts. */
function sameFacts(stored: ParseResult, now: ParseResult): boolean {
  const toolchainOf = (result: ParseResult) =>
    JSON.stringify([
      (result.data as { toolchain?: Json } | undefined)?.toolchain ?? null,
      result.links.map(
        (link) => (link.data as { tc?: Json } | undefined)?.tc ?? null,
      ),
    ]);
  return toolchainOf(stored) === toolchainOf(now);
}

async function analyze(
  context: Parameters<NonNullable<LanguageModule["analyze"]>>[0],
): Promise<ResolvedAnalysis | ScopedAnalysis> {
  const { contextFiles, toolchain } = context;
  let { files } = context;
  // The opt-in toolchain route (W3-L): its facts on each file and link, read
  // by the resolver.
  const facts = toolchain
    ? await toolchainFacts(toolchain, files, contextFiles)
    : undefined;
  // With the route on, the source rules' scope holds only together with
  // every file whose toolchain facts changed (added below); without facts
  // (the route unavailable), every file is analysed again.
  const affected = toolchain
    ? facts && (await affectedFiles(context, true))
    : await affectedFiles(context);
  let scope = affected && new Set(affected);
  // No Go file was edited, came or went. One that is gone leaves nothing in
  // scope, and yet types that implemented its interfaces.
  if (!toolchain && scope?.size === 0 && !context.removedFiles?.length)
    return { files: [], resolutionFiles: [] };
  const again = scope && files.filter((file) => scope!.has(file.path));
  const whole = await wholeRecords(context, again ?? files);
  const wholeByPath = new Map(whole.map((file) => [file.path, file]));
  files = files.map((file) => wholeByPath.get(file.path) ?? file);
  const layout = readLayout(contextFiles);
  // Package-level names, to decide whether a predeclared identifier is shadowed.
  // A `_test.go` declaration shadows only for that package's test files.
  const packages = new Map<
    string,
    {
      plain: Set<string>;
      test: Set<string>;
    }
  >();
  const hosts = packageHosts(files);
  for (const file of files) {
    if (file.result.status === "failed") continue;
    const fact = (file.result.data as unknown as { go?: FileFact } | undefined)
      ?.go;
    if (fact?.package === undefined) continue;
    const key = `${directoryOf(file.path)}\u0000${fact.package}`;
    let names = packages.get(key);
    if (!names) {
      names = { plain: new Set(), test: new Set() };
      packages.set(key, names);
    }
    for (const symbol of file.result.symbols)
      if (
        [
          "function",
          "var",
          "const",
          "struct",
          "interface",
          "type",
          "alias",
        ].includes(symbol.kind) &&
        !(symbol.kind === "function" && symbol.name === "init")
      )
        (fact.test ? names.test : names.plain).add(symbol.name);
  }
  // A file's facts again from its parse facts: without the previous host symbol and overflow notes.
  const afresh = (file: GraphFile): ParseResult => {
    const symbols = file.result.symbols.filter(
      (symbol) => symbol.key !== PACKAGE_KEY,
    );
    const directory = directoryOf(file.path);
    const fact = (file.result.data as unknown as { go?: FileFact } | undefined)
      ?.go;
    const packageScope =
      fact?.package === undefined
        ? undefined
        : packages.get(`${directory}\u0000${fact.package}`);
    if (
      fact?.package !== undefined &&
      fact.packageRange &&
      hosts.get(`${directory}\u0000${fact.package}`) === file.path
    ) {
      const importPath = fact.package.endsWith("_test")
        ? undefined
        : importPathOf(layout, directory);
      symbols.unshift({
        key: PACKAGE_KEY,
        name: fact.package,
        kind: "package",
        identity: fact.package,
        range: fact.packageRange,
        data: {
          directory,
          ...(importPath === undefined ? {} : { importPath }),
        },
      });
    }
    // Notes and shadowed-predeclared links from a previous analyze are recomputed.
    const parsed = file.result.links.filter(
      (link) =>
        !(link.data as { predeclaredName?: boolean } | undefined)
          ?.predeclaredName,
    );
    for (const use of fact?.predeclared ?? []) {
      const shadowed =
        packageScope?.plain.has(use.n) ||
        (file.path.endsWith("_test.go") && packageScope?.test.has(use.n));
      if (!shadowed) continue;
      parsed.push({
        sourceKey: use.src,
        kind: use.k === "call" ? "calls" : "references",
        targetName: use.n,
        range: { start: use.s, end: use.e },
        data:
          use.k === "type"
            ? { t: { n: use.n }, predeclaredName: true }
            : { expr: { k: "name", n: use.n }, predeclaredName: true },
      });
    }
    const links = parsed.map((link) => {
      const data = link.data as { [key: string]: Json } | undefined;
      if (
        !data ||
        !(
          "overflow" in data ||
          "builtin" in data ||
          "open" in data ||
          "targets" in data ||
          "reason" in data ||
          "cause" in data ||
          "tc" in data ||
          "toolchain" in data ||
          "uncertainty" in data ||
          "closure" in data
        )
      )
        return link;
      const {
        overflow: _overflow,
        builtin: _builtin,
        open: _open,
        targets: _targets,
        reason: _reason,
        cause: _cause,
        tc: _tc,
        toolchain: _toolchain,
        uncertainty: _uncertainty,
        closure: _closure,
        ...rest
      } = data;
      void _overflow;
      void _builtin;
      void _open;
      void _targets;
      void _reason;
      void _cause;
      void _tc;
      void _toolchain;
      void _uncertainty;
      void _closure;
      return { ...link, data: rest };
    });
    // A previous run's toolchain record is recomputed too, and what the
    // file's types implement.
    const {
      toolchain: _fileToolchain,
      implementers: _implementers,
      ...fileData
    } = (file.result.data ?? {}) as { [key: string]: Json };
    void _fileToolchain;
    void _implementers;
    return {
      ...file.result,
      ...(file.result.data === undefined ? {} : { data: fileData }),
      symbols,
      links,
    };
  };
  const next = new Map<string, ParseResult>();
  /** With the toolchain route, made for its facts but not to be decided. */
  const unscoped = new Map<string, ParseResult>();
  for (const file of files)
    if (
      file.result.status !== "failed" &&
      (toolchain || !scope || scope.has(file.path))
    )
      next.set(file.path, afresh(file));
  if (facts)
    for (const [path, result] of next) {
      const status = fileStatus(facts, path);
      result.data = {
        ...((result.data as { [key: string]: Json } | undefined) ?? {}),
        toolchain: status,
      };
      if (status.status !== "in-configuration") continue;
      result.links = result.links.map((link) => {
        const fact = factFor(facts, path, link);
        return fact
          ? {
              ...link,
              data: {
                ...((link.data as { [key: string]: Json } | undefined) ?? {}),
                tc: fact as unknown as Json,
              },
            }
          : link;
      });
    }
  // A file whose toolchain record or link facts differ from its stored
  // ones is decided again, as is everything the source rules name; the
  // rest keep their stored analysis.
  if (toolchain && scope) {
    const grown = new Set(scope);
    for (const file of files) {
      const result = next.get(file.path);
      if (result && !grown.has(file.path) && !sameFacts(file.result, result))
        grown.add(file.path);
    }
    for (const [path, result] of [...next])
      if (!grown.has(path)) {
        unscoped.set(path, result);
        next.delete(path);
      }
    scope = grown;
  }
  // The links are resolved here, once, and the resolution handed to the
  // indexer: over-cap candidate sets (left unresolved), real builtin calls and
  // why a link stays open are known only then, and are recorded on the links.
  count("analyze.go.decisionFiles", scope?.size ?? files.length);
  count(scope ? "analyze.go.scoped" : "analyze.go.fullPass");
  let implementers: ReadonlyMap<string, string> = new Map();
  const implementersFound = async (found: ReadonlyMap<string, string>) => {
    implementers = found;
    if (!scope) return [];
    const changed: GraphFile[] = [];
    const others = files.filter((file) => {
      if (scope.has(file.path) || file.result.status === "failed") return false;
      const stored = file.result.data as { implementers?: string } | undefined;
      return stored?.implementers !== found.get(file.path);
    });
    for (const file of await wholeRecords(context, others)) {
      const result = unscoped.get(file.path) ?? afresh(file);
      next.set(file.path, result);
      changed.push({ ...file, result });
    }
    count("analyze.go.implementersChanged", changed.length);
    return changed;
  };
  // C-50: project-wide synchronous work after the toolchain's await is
  // inside the module call, so a cancel can end it.
  const dependencySource = await dependencyParser(context);
  const { notes, resolution } = await stage("analyze.go.resolve", () =>
    resolveWithNotes(
      context,
      ID,
      files.map((file) =>
        next.has(file.path) ? { ...file, result: next.get(file.path)! } : file,
      ),
      scope,
      dependencySource,
      implementersFound,
    ),
  );
  recordDependencies(context, dependencySource, scope !== undefined);
  for (const [path, result] of next) {
    const found = implementers.get(path);
    if (found !== undefined)
      result.data = {
        ...(result.data as { [key: string]: Json }),
        implementers: found,
      };
  }
  for (const [path, group] of notes) {
    const result = next.get(path)!;
    result.links = result.links.map((link, index) => {
      const note = group.get(index);
      if (!note) return link;
      if (note.unresolved === "local") count("analyze.go.localParameterCalls");
      return {
        ...link,
        data: {
          ...((link.data as { [key: string]: Json } | undefined) ?? {}),
          ...(note.builtin ? { builtin: true } : {}),
          // A member on a library-typed value: its declaring owner is not
          // provable from the checkout (C-14).
          ...(note.library ? { uncertainty: note.library } : {}),
          // A failed link: the code it needs is in failed files (named, never
          // targets).
          ...(note.invalid
            ? { reason: "invalid-code", cause: { files: note.invalid } }
            : {}),
          // Why a call with none of these has no target.
          ...(note.unresolved ? { reason: note.unresolved } : {}),
          // The target returned the func literal that is called.
          ...(note.closure ? { closure: true } : {}),
          ...(note.open
            ? {
                open: {
                  reason: note.open[0]!,
                  // Every reason that applies, when there is more than one.
                  ...(note.open.length > 1 ? { reasons: note.open } : {}),
                },
              }
            : {}),
          // Unverified would-be targets of an open set, as Rust records them.
          ...(note.targets ? { targets: note.targets } : {}),
          ...(note.overflow
            ? {
                overflow: {
                  candidates: note.overflow.candidates,
                  cap: note.overflow.cap,
                },
              }
            : {}),
          // Where a toolchain fact decided the link: its origin, and what the
          // source-only route said when it named another definite target.
          ...(note.toolchain && facts
            ? {
                toolchain: {
                  origin: "toolchain",
                  go: facts.goVersion,
                  configuration: facts.configuration,
                  upgrade: note.toolchain.upgrade,
                  from: note.toolchain.from,
                  ...(note.toolchain.sourceOnly
                    ? { sourceOnly: note.toolchain.sourceOnly }
                    : {}),
                },
              }
            : {}),
        },
      };
    });
  }
  if (facts && toolchain) {
    // Over every file as stored after this run: decided again here, or kept.
    const counts: Record<string, number> = {};
    const disagreements: Json[] = [];
    let outside = 0;
    for (const file of files) {
      if (file.result.status === "failed") continue;
      const result = next.get(file.path) ?? file.result;
      const status = (result.data as { toolchain?: { status?: string } })
        .toolchain?.status;
      if (status !== "in-configuration") outside += result.links.length;
      for (const link of result.links) {
        const decided = (
          link.data as
            | {
                toolchain?: {
                  upgrade: string;
                  from: string;
                  sourceOnly?: Json;
                };
              }
            | undefined
        )?.toolchain;
        if (!decided) continue;
        const key = `${decided.upgrade}:${decided.from}`;
        counts[key] = (counts[key] ?? 0) + 1;
        if (decided.sourceOnly)
          disagreements.push({
            file: file.path,
            range: [link.range.start, link.range.end],
            kind: link.kind,
            name: link.targetName,
            sourceOnly: decided.sourceOnly,
          });
      }
    }
    toolchain.note({
      status: "merged",
      decided: counts,
      disagreements,
      sourceOnlyLinks: outside,
    });
  }
  // A first index writes every file; later one that is as stored is left out.
  const output: AnalyzedFile[] = [];
  for (const { path, result: stored } of files) {
    const result = next.get(path);
    if (
      result &&
      (context.firstIndex || JSON.stringify(result) !== JSON.stringify(stored))
    )
      output.push({ path, result });
  }
  return scope
    ? { files: output, resolutionFiles: [...scope], resolution }
    : { files: output, resolution };
}

const go: LanguageModule = {
  ...claims,
  version: GO_MODULE_VERSION,
  // The go tool builds a `_test.go` file only into a package's tests.
  testFile: (path) => path.endsWith("_test.go"),
  incrementalAnalysis: true,
  scopesFileChanges: true,
  // C-55: in a session the indexer keeps the decoded inputs.
  keepsInput: true,
  // What a type embeds says what other files' types have. Any other link is
  // read only where it is decided.
  analysisLinkKinds: ["embeds"],
  parse: parseGo,
  dependencyInputs: true,
  // It resolves its links too: the module has no resolve phase.
  analyze,
};
export default go;
