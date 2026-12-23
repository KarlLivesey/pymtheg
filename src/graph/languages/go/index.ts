// SPDX-License-Identifier: MIT
import claims from "./claims.js";
import { parseInThreads } from "../../parse-pool.js";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { docBlockAbove } from "../../doc-comment.js";
import { synchronousStretch } from "../../sections.js";
import { syntaxTokens, syntaxTree } from "../../syntax-tree.js";
import { createTagsParser } from "../../tree-sitter.js";
import type {
  AnalyzedFile,
  Diagnostic,
  Json,
  LanguageModule,
  ParseResult,
  ProjectAnalysisContext,
  ResolvedAnalysis,
  ScopedAnalysis,
  SourceInput,
  SymbolDraft,
} from "../../types.js";
import { count, stage } from "../../work.js";
import { retryNextRun } from "../../dependency-inputs.js";
import { InstallationError } from "../../installation-error.js";
import { readDeclarations } from "./compiled-reader.js";
import { dependencyReadsFolder, type FailedRead } from "./dependency-cache.js";
import type { DependencySource } from "./dependency-table.js";
import { createGoExtractor, extractGoFile } from "./extract.js";
import { syntaxFailure } from "./failure.js";
import { directoryOf, importPathOf, readLayout } from "./gomod.js";
import { affectedFiles, surface } from "./incremental.js";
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
 * The vendored, patched grammar (grammars/go: upstream v0.25.0 + PRs #202 and
 * #198, see its manifest.json). Resolved from this
 * file so it works from dist/ and from the installed package alike.
 */
const GRAMMAR = fileURLToPath(
  new URL("../../../../grammars/go/tree-sitter-go.wasm", import.meta.url),
);

type Helper = { parse(text: string): ParseResult };
let helper: Promise<Helper> | undefined;
let pending: SourceInput | undefined;

/**
 * One reusable Tree-sitter parser for the process. The extraction walks the
 * whole tree, read as plain data, in the helper's second pass.
 */
function parser(): Promise<Helper> {
  helper ??= (async () => {
    return createTagsParser({
      wasmPath: GRAMMAR,
      secondPass({ tree, result }) {
        const source = pending!;
        // A file that cannot be read is not valid code: it has failed and
        // contributes nothing (see W2-B.md, "Failed files").
        const fail = (diagnostic: Diagnostic): void => {
          result.status = "failed";
          result.symbols = [];
          result.links = [];
          result.diagnostics = [diagnostic];
          delete result.data;
        };
        const failure = syntaxFailure(tree.rootNode, source.text);
        if (failure) return fail(failure);
        const extractor = createGoExtractor(source.path, source.text);
        const root = syntaxTree(tree.rootNode, source.text);
        extractGoFile(extractor, root);
        if (extractor.truncated) return fail(extractor.truncated);
        result.status = "clean";
        result.symbols = extractor.symbols;
        result.links = extractor.links;
        result.diagnostics = [...extractor.diagnostics];
        result.data = {
          go: extractor.fact as unknown as Json,
          surface: surface(result, extractor.fact),
          bodies: extractor.bodies,
        };
        // After the surface: a note never changes what other files resolve.
        addNotes(extractor.symbols, source.text, extractor.fact.packageRange);
        return syntaxTokens(root);
      },
    });
  })().catch((error: unknown) => {
    helper = undefined;
    throw error;
  });
  return helper;
}

/** Go doc comments: line or block comments directly above, without directives. */
const GO_DOC = {
  line: ["//"],
  skip: /^\/\/(?:line |extern |export |[a-z0-9]+:[a-z0-9])/,
  block: "/*",
};
/**
 * Each declaration's doc comment as `data.doc`, and the package comment (above
 * the package clause) on the file. Declarations inside a body are skipped.
 */
function addNotes(
  symbols: SymbolDraft[],
  text: string,
  packageRange: { start: number } | undefined,
): void {
  for (const symbol of symbols) {
    const data = symbol.data as { [key: string]: Json } | undefined;
    if (data?.scoped) continue;
    const at = symbol.key === "file" ? packageRange?.start : symbol.range.start;
    const found =
      at === undefined ? undefined : docBlockAbove(text, at, GO_DOC);
    if (found) symbol.data = { ...data, doc: found.doc, docLines: found.lines };
  }
}

/**
 * How the resolver reads a dependency's file (dependency-table.ts), when
 * the snapshot has a go.sum whose modules' source may be read.
 */
async function dependencyParser({
  contextFiles,
  root,
}: ProjectAnalysisContext): Promise<
  (DependencySource & { broken?: InstallationError }) | undefined
> {
  if (!contextFiles.some((file) => file.path.endsWith("go.sum")))
    return undefined;
  const source: DependencySource & { broken?: InstallationError } = {
    parse(path, text) {
      if (source.broken) throw source.broken;
      try {
        return readDeclarations(path, text);
      } catch (error) {
        // The resolver leaves the one link open and goes on, so the analysis
        // looks here when it is done.
        if (error instanceof InstallationError) source.broken = error;
        throw error;
      }
    },
    readsFolder: await dependencyReadsFolder(root),
    unreadable: new Map(),
  };
  return source;
}

/**
 * Warns of each dependency file that could not be read. One that may be read
 * another time is recorded, so that the next index run tries it again; a run
 * after such a record analyses everything, so its own records are complete.
 */
function reportUnreadable(
  { notice, dependencyInputs }: ProjectAnalysisContext,
  unreadable: Iterable<readonly [string, FailedRead]>,
): void {
  if (dependencyInputs?.previous.size) dependencyInputs.refreshed = true;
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

/** A file's parse; exported for parse-pool.ts workers (`parseMany`). */
export async function parseGo(source: SourceInput): Promise<ParseResult> {
  const tags = await parser();
  pending = source;
  try {
    // C-50: synchronous work after an await is inside the module call.
    return synchronousStretch(() => tags.parse(source.text));
  } finally {
    pending = undefined;
  }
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
  const { files, contextFiles, toolchain } = context;
  // The opt-in toolchain route (W3-L): its facts on each file and link, read
  // by the resolver.
  const facts = toolchain
    ? await toolchainFacts(toolchain, files, contextFiles)
    : undefined;
  // With the route on, the source rules' scope holds only together with
  // every file whose toolchain facts changed (added below); without facts
  // (the route unavailable), every file is analysed again.
  let scope = toolchain
    ? facts && affectedFiles(context, true)
    : affectedFiles(context);
  if (!toolchain && scope?.size === 0)
    return { files: [], resolutionFiles: [] };
  const layout = readLayout(contextFiles);
  // Package-level names, to decide whether a predeclared identifier is shadowed.
  // A `_test.go` declaration shadows only for that package's test files.
  const packages = new Map<
    string,
    {
      plain: Set<string>;
      test: Set<string>;
      host?: { path: string; rank: number };
    }
  >();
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
    // Choose the package symbol's host without keeping or sorting its files.
    // Prefer non-test files, then clean parses, then the earliest path.
    if (fact.packageRange) {
      const rank =
        (file.path.endsWith("_test.go") ? 2 : 0) +
        (file.result.status === "clean" ? 0 : 1);
      const current = names.host;
      if (
        !current ||
        rank < current.rank ||
        (rank === current.rank && file.path < current.path)
      )
        names.host = { path: file.path, rank };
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
  // Recompute every file's facts from its parse facts: drop the previous host symbol and overflow notes.
  const next = new Map<string, ParseResult>();
  for (const file of files) {
    if (
      file.result.status === "failed" ||
      (!toolchain && scope && !scope.has(file.path))
    )
      continue;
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
      packageScope?.host?.path === file.path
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
    // A previous run's toolchain record is recomputed too.
    const { toolchain: _fileToolchain, ...fileData } = (file.result.data ??
      {}) as { [key: string]: Json };
    void _fileToolchain;
    next.set(file.path, {
      ...file.result,
      ...(file.result.data === undefined ? {} : { data: fileData }),
      symbols,
      links,
    });
  }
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
    for (const path of [...next.keys()])
      if (!grown.has(path)) next.delete(path);
    scope = grown;
  }
  // The links are resolved here, once, and the resolution handed to the
  // indexer: over-cap candidate sets (left unresolved), real builtin calls and
  // why a link stays open are known only then, and are recorded on the links.
  count("analyze.go.decisionFiles", scope?.size ?? files.length);
  count(scope ? "analyze.go.scoped" : "analyze.go.fullPass");
  // C-50: project-wide synchronous work after the toolchain's await is
  // inside the module call, so a cancel can end it.
  const dependencySource = await dependencyParser(context);
  const { notes, resolution } = await stage("analyze.go.resolve", () =>
    synchronousStretch(() =>
      resolveWithNotes(
        context,
        ID,
        files.map((file) =>
          next.has(file.path)
            ? { ...file, result: next.get(file.path)! }
            : file,
        ),
        scope,
        dependencySource,
      ),
    ),
  );
  if (dependencySource?.broken) throw dependencySource.broken;
  reportUnreadable(context, dependencySource?.unreadable ?? []);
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
  const output: AnalyzedFile[] = [];
  for (const file of files) {
    const result = next.get(file.path);
    if (result && JSON.stringify(result) !== JSON.stringify(file.result))
      output.push({ path: file.path, result });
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
  // C-55: in a session the indexer keeps the decoded inputs.
  keepsInput: true,
  parse: parseGo,
  dependencyInputs: true,
  // Each file's parse reads that file alone, so many are spread over worker
  // threads (parse-pool.ts), with the outcomes a parse here gives.
  parseMany: (sources, signal) =>
    parseInThreads(
      new URL("./index.js", import.meta.url),
      "parseGo",
      sources,
      signal,
    ),
  // It resolves its links too: the module has no resolve phase.
  analyze,
};
export default go;
