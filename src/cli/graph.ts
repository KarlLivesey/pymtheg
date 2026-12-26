// SPDX-License-Identifier: MIT
import { absentBaseAssumptionText } from "../graph/languages/typescript/absent-base.js";
import { shownName } from "../shared/symbol-names.js";
import { knownCallers } from "../graph/known-callers.js";
import { unwrittenText } from "../graph/link-kinds.js";
import {
  type GraphCommand,
  type GraphProgress,
  type GraphRequest,
  type GraphResponse,
} from "../graph/commands.js";
import {
  withoutExtensionAssumption,
  withoutExtensionText,
} from "../graph/languages/typescript/import-extension.js";
import { graphWaits, sayWaiting } from "./waiting.js";
import { firstPassWaits, rustRouteWaits } from "../graph/rust-route-waits.js";
import {
  endWithStarter,
  ONE_RUST_PASS,
  upgradeTurn,
} from "../mcp/rust-upgrade.js";
import { RUST_SECOND_RUN } from "../mcp/rust-second-run.js";
import { secondRustRun } from "./rust-second-run.js";
import { cancel } from "./signals.js";
import { runGraphInWorker } from "./graph-runner.js";
import type { Settle } from "./graph-worker.js";
import { graphActionNames } from "./help.js";
import { identity } from "../shared/identity.js";
import type { Located } from "../graph/command-locations.js";
import type { GraphLibrary, GraphLink, GraphSymbol } from "../graph/types.js";
const quote = (value: unknown) => JSON.stringify(value);
type DisplaySymbol = GraphSymbol & Partial<Located>;
/** `file:line:column`; verbose adds the end and the stored UTF-16 offsets. */
function locationText(
  file: string,
  value: Partial<Located> & { range: { start: number; end: number } },
  verbose: boolean,
) {
  const offsets = `UTF-16 ${value.range.start}..${value.range.end}`;
  if (typeof value.line !== "number" || typeof value.column !== "number")
    return `${file}${verbose ? ` [${offsets}; line unavailable]` : ""}`;
  const start = `${file}:${value.line}:${value.column}`;
  if (!verbose) return start;
  return `${start}${typeof value.endLine === "number" && typeof value.endColumn === "number" ? `-${value.endLine}:${value.endColumn}` : ""} [${offsets}]`;
}
/** A library target is outside this project, never a local symbol. */
function libraryText(library: GraphLibrary) {
  return `library ${library.ecosystem} ${quote(library.unit)}${library.symbol === undefined ? "" : ` symbol ${quote(library.symbol)}`}${library.version === undefined ? "" : ` version ${quote(library.version)} from ${quote(library.versionSource)}`} (outside this project; ${library.evidence})`;
}
/** Name, identity, kind and place; verbose adds the symbol ref. */
function symbolText(symbol: DisplaySymbol, verbose: boolean) {
  const shown = shownName(symbol);
  return `${quote(symbol.name)}${shown !== symbol.name ? " [" + shown + "]" : ""} (${symbol.kind}) ${locationText(symbol.file, symbol, verbose)}${verbose ? " " + symbol.id : ""}`;
}
function writeProgress(progress: GraphProgress) {
  if (progress.message) return graphWaits("graph")(progress);
  process.stderr.write(
    `graph ${progress.phase}${progress.module ? " " + progress.module : ""}: ${progress.done}/${progress.total}${progress.path ? " " + quote(progress.path) : ""}\n`,
  );
}

/** Frontier rows and observed links a path that found no route prints. */
const shownFrontiers = 10;

/** Text for a person. Verbose adds offsets, symbol refs and stored link details (all in --json). */
export function formatGraph(response: GraphResponse, verbose = false): string {
  /** Its first index has not finished. */
  const early = !!response.syntaxOnly;
  const symbolLine = (symbol: DisplaySymbol) => symbolText(symbol, verbose);
  const lines = [
    `Graph ${response.command}: ${response.status}${response.indexExists ? "" : " (no index)"}`,
    `${response.counts.files} files, ${response.counts.symbols} symbols, ${response.counts.links} links${early ? " not checked yet" : `; ${response.counts.unresolved} unresolved, ${response.counts.library} to libraries outside the project`}`,
    `Sync: ${early ? "the first index has not finished" : response.sync.mode}${response.sync.durationMs === null ? "" : `; ${response.sync.durationMs.toFixed(1)} ms (observation)`}`,
  ];
  if (response.sync.report)
    lines.push(
      `Indexed ${response.sync.report.indexed}; unchanged ${response.sync.report.unchanged}; removed ${response.sync.report.removed}`,
    );
  // D22: the trust that applies on this machine (never prompted here).
  if (response.trust)
    lines.push(
      response.trust === "trusted"
        ? "Trust: trusted on this machine (build tools may run on this project)"
        : response.trust === "source-only"
          ? "Trust: source only (none of the repository's code or Git runs; its declared dependencies may be fetched into the package cache, as your download answer allows)"
          : `Trust: unanswered. ${response.trustAnswer ?? ""}`,
    );
  // Which analysis path each module took (C-38A).
  for (const path of response.sync.report?.analysisPaths ?? [])
    lines.push(
      `Analysis ${path.module}: ${path.path}${path.note ? ` (${path.note})` : ""}${path.declined?.length ? ` (scoped declined: ${path.declined.join("; ")})` : ""}`,
    );
  // The opt-in toolchain route (absent when off).
  const toolchain = response.toolchain?.go;
  if (toolchain)
    lines.push(
      toolchain.state === "used"
        ? `Toolchain go: used (${toolchain.version}; ${toolchain.configuration}); ${toolchain.upgradedLinks} links upgraded, ${toolchain.confirmedLinks} confirmed, ${toolchain.disagreements} disagreements; ${toolchain.packages?.clean}/${toolchain.packages?.total} packages clean${toolchain.universeClean ? "" : " (implements pairs off: a loaded package has errors)"}`
        : toolchain.state === "unavailable"
          ? `Toolchain go: unavailable, source-only links: ${toolchain.reason}`
          : "Toolchain go: on, not indexed yet",
    );
  // C-43: the Rust route (absent when off).
  const rust = response.toolchain?.rust;
  if (rust)
    lines.push(
      rust.state === "used"
        ? `Toolchain rust: used (${rust.version}; ${rust.configuration}); ${rust.upgradedLinks} links upgraded (${rust.upgradedSeen ?? 0} labelled seen, ${rust.upgradedNoneSeen ?? 0} none-seen), ${rust.confirmedLinks} confirmed, ${rust.disagreements} kept where source-only differs, ${Object.values(rust.withheld ?? {}).reduce((a, b) => a + b, 0)} withheld by gates, ${rust.libraryOffered ?? 0} library answers offered where source-only stays open`
        : rust.state === "partial"
          ? `Toolchain rust: partial (${rust.version}), source-only links: ${rust.reason}`
          : rust.state === "unavailable"
            ? `Toolchain rust: unavailable, source-only links: ${rust.reason}`
            : rust.state === "stale"
              ? `Toolchain rust: stale (${rust.reason}). Run graph index to refresh.`
              : "Toolchain rust: on, not indexed yet",
    );
  const second = rust?.allFeatures;
  if (second)
    lines.push(
      `  Code behind features: ${second.state}${second.reason ? ` (${second.reason})` : ""}`,
    );
  if (rust?.state === "used" && rust.gapNote) lines.push(`  ${rust.gapNote}`);
  if (rust?.secondRunNote) lines.push(`  ${rust.secondRunNote}`);
  if (rust?.nestedNote) lines.push(`  ${rust.nestedNote}`);
  // C-109: the declared compiler inputs the route verified and used.
  const declared = rust?.inputs as { gitlinks?: unknown[] } | undefined;
  if (declared)
    lines.push(
      `  Declared compiler inputs: ${declared.gitlinks?.length ?? 0} Git link(s) verified against their recorded commits`,
    );
  lines.push(`Failed files (${response.failedFiles.length}):`);
  for (const file of response.failedFiles)
    lines.push(
      `  ${quote(file.path)} [${file.language ?? "context/claim"}]: ${quote(file.reason)}`,
    );
  if (response.command === "status")
    for (const module of response.modules)
      lines.push(
        `  Module ${module.id}: current ${module.version}; indexed ${module.indexedVersions.join(", ") || "none"}; ${module.files} files`,
      );
  // File lists in text are bounded; --json has every path.
  const shown = 20;
  const stale = response.staleFiles.filter(
    ({ change }) => !early || change !== "added",
  );
  for (const file of stale.slice(0, shown))
    lines.push(`  Stale ${file.change}: ${quote(file.path)}`);
  if (stale.length > shown)
    lines.push(
      `  ${stale.length - shown} more stale files; use --json for every path.`,
    );
  for (const warning of response.warnings) {
    const files = warning.files.slice(0, shown).map(quote);
    if (warning.files.length > shown)
      files.push(`and ${warning.files.length - shown} more (--json)`);
    lines.push(
      `Warning [${warning.code}]: ${warning.message}${files.length ? " " + files.join(", ") : ""}`,
    );
  }
  const data = response.data;
  /** Symbol lines; `withDoc` adds each one's doc comment under it. */
  const showSymbols = (items: unknown, withDoc = false) => {
    for (const symbol of (items ?? []) as DisplaySymbol[]) {
      lines.push(`  ${symbolLine(symbol)}`);
      const doc = (symbol.data as { doc?: unknown } | undefined)?.doc;
      if (withDoc && typeof doc === "string")
        lines.push(`    Doc: ${doc.split("\n").join("\n         ")}`);
    }
  };
  const showLinks = (items: unknown) => {
    for (const link of (items ?? []) as (Omit<GraphLink, "candidates"> & {
      source: DisplaySymbol | null;
      target: DisplaySymbol | null;
      certainty: string;
      decidedBy?: string;
      derivedFor?: string;
      unwrittenMethod?: string;
      local?: { name: string; through: string };
      line: number;
      column: number;
      endLine: number;
      endColumn: number;
      targets: (GraphLink["candidates"][number] & {
        symbol: DisplaySymbol | null;
      })[];
    })[]) {
      lines.push(
        `  ${early ? `${link.kind}, not checked yet` : `${link.certainty}${link.decidedBy === "toolchain" ? " (toolchain)" : ""} ${link.local ? "calls" : link.kind}`}: ${link.source ? symbolLine(link.source) : quote(link.file)} -> ${link.local ? `${quote(link.local.name)} (a ${link.local.through})` : link.target ? symbolLine(link.target) + (link.unwrittenMethod ? `, method ${quote(link.unwrittenMethod)} (${unwrittenText})` : "") : link.resolution === "library" ? libraryText(link.libraries![0]!) + (link.derivedFor ? `, derived for ${quote(link.derivedFor)}` : "") : link.resolution === "resolved" ? "all of [" + [...link.targets.map((item) => (item.symbol ? symbolLine(item.symbol) : item.id)), ...(link.libraries ?? []).map(libraryText)].join("; ") + "]" : quote(link.targetName)} at ${locationText(link.file, link, verbose)}`,
      );
      const known = knownCallers(link.data);
      if (known) lines.push(`    ${known}`);
      const { assumes } = (link.data ?? {}) as { assumes?: string[] };
      if (assumes?.includes(withoutExtensionAssumption))
        lines.push(`    ${withoutExtensionText}`);
      for (const assumption of assumes ?? []) {
        const text = absentBaseAssumptionText(assumption);
        if (text) lines.push(`    ${text}`);
      }
      if (verbose && link.data !== undefined)
        lines.push(`    Stored details: ${quote(link.data)}`);
    }
  };
  if (data) {
    // The scalar fields the graph queries report (graph/command-queries.ts).
    const query = data as {
      countBound?: number;
      certainty?: string | null;
      depth?: number;
      maxNodes?: number;
      maxEdges?: number;
    };
    if (data.inputs)
      for (const input of data.inputs as {
        input: string;
        matches: DisplaySymbol[];
        nearMatches?: DisplaySymbol[];
      }[]) {
        lines.push(`Matches for ${quote(input.input)}:`);
        showSymbols(input.matches, true);
        if (input.nearMatches?.length) {
          lines.push("  None. Near matches (not selected):");
          showSymbols(input.nearMatches);
        } else if (!input.matches.length) lines.push("  None.");
      }
    if (data.library) {
      const library = data.library as {
        unit: string;
        symbol?: string;
        declaredBy?: { unit: string; symbol: string };
      };
      lines.push(
        `Uses of library ${quote(library.unit)}${library.symbol === undefined ? "" : ` symbol ${quote(library.symbol)}`}${library.declaredBy ? `, declared by ${quote(library.declaredBy.unit)} symbol ${quote(library.declaredBy.symbol)}` : ""} (outside this project): ${quote(data.classCounts)}`,
      );
    }
    if (data.symbol) showSymbols([data.symbol]);
    showSymbols(data.matches);
    showSymbols(data.symbols);
    showLinks(data.links);
    // A path that was found prints the route alone; the possible-caller
    // frontier and observed links only explain a route not found.
    const routeFound = data.found === true;
    for (const item of (data.implementers ?? []) as {
      symbol: DisplaySymbol;
      certainty: string;
      distance: number;
    }[])
      lines.push(
        `  ${item.certainty} implementer at distance ${item.distance}: ${symbolLine(item.symbol)}`,
      );
    for (const item of (data.overrides ?? []) as {
      symbol: DisplaySymbol;
      certainty?: string;
      via: { certainty: string; source: DisplaySymbol | null };
    }[])
      lines.push(
        `  ${item.certainty ?? item.via.certainty} override: ${symbolLine(item.symbol)}${item.via.source ? ` in ${symbolLine(item.via.source)}` : ""}`,
      );
    if (data.kindCounts)
      lines.push(`Link kinds (totals): ${quote(data.kindCounts)}`);
    // callers and path find calls; references and implementations any link.
    const calls = !["references", "implementations"].includes(response.command);
    if (data.hasPossibleCallers !== undefined && !routeFound) {
      const named = data.classCounts as { unresolved?: number } | undefined;
      if (early && named)
        lines.push(
          `${named.unresolved}${data.countsTruncated ? " or more" : ""} ${calls ? "calls" : "links"} of this name, not checked yet:`,
        );
      else
        lines.push(
          `Possible ${calls ? "callers" : "links"} (unresolved): ${data.hasPossibleCallers ? `present; suggestions only, not definite ${calls ? "calls" : "links"}` : "none matched within reported bounds"}`,
        );
      if (data.classCounts && !early)
        lines.push(
          query.countBound === undefined
            ? `Call classes (returned): ${quote(data.classCounts)}`
            : `${calls ? "Call" : "Link"} classes (totals${data.countsTruncated ? `; possible ${calls ? "callers" : "links"} counted up to ${query.countBound}, so unresolved is at least that` : ""}): ${quote(data.classCounts)}`,
        );
      const possible = (data.possibleCallers ?? []) as {
        symbol?: DisplaySymbol;
        links?: unknown[];
        matchKind?: string;
      }[];
      // A path's frontier can name every function the walk met: the first ones.
      const frontiers = response.command === "path" ? shownFrontiers : Infinity;
      for (const item of possible.slice(0, frontiers)) {
        if (item.symbol)
          lines.push(
            `  Possible frontier: ${symbolLine(item.symbol)} ${(item as { classCounts?: unknown }).classCounts ? quote((item as { classCounts?: unknown }).classCounts) : ""}`,
          );
        for (const link of (item.links ?? [item]) as { matchKind: string }[]) {
          if (!early) lines.push(`  Possible match: ${link.matchKind}`);
          showLinks([link]);
        }
      }
      if (possible.length > frontiers)
        lines.push(
          `  ${possible.length - frontiers} more possible frontiers; use --json for all.`,
        );
      if (data.possiblePath) {
        const path = data.possiblePath as { links: unknown[] };
        lines.push("Possible call path (unresolved; not a proven path):");
        showLinks(path.links);
      }
    }
    if (
      data.possibleTraversalLinks &&
      (data.possibleTraversalLinks as unknown[]).length
    ) {
      lines.push("Traversed possible calls (unresolved; opt-in):");
      showLinks(data.possibleTraversalLinks);
    }
    if (data.callers)
      for (const item of data.callers as {
        symbol: DisplaySymbol;
        certainty: string;
        distance: number;
      }[])
        lines.push(
          `  ${item.certainty} caller at depth ${item.distance}: ${symbolLine(item.symbol)}`,
        );
    if (data.searchIncomplete)
      lines.push(
        "Call path: search incomplete at the link or symbol limit. A path may still exist.",
        query.maxEdges && query.maxEdges < 10000
          ? `Try --limit above ${query.maxEdges} or trace via an intermediate symbol.`
          : "Try tracing via an intermediate symbol.",
      );
    else if (data.found !== undefined)
      lines.push(
        routeFound
          ? `Call path: ${query.certainty}, ${(data.links as unknown[]).length === 1 ? "1 call" : `${(data.links as unknown[]).length} calls`} (a shortest route; others may exist)`
          : "Call path: not found within bounds",
      );
    if (query.depth !== undefined && !routeFound)
      lines.push(
        `Bounds: depth ${query.depth}, maximum ${query.maxNodes} nodes and ${query.maxEdges} edges; truncated ${response.truncated}`,
      );
    if (data.observedLinks && !(data.links as unknown[])?.length) {
      const observed = data.observedLinks as unknown[];
      lines.push("Observed links (not a proven path):");
      showLinks(observed.slice(0, shownFrontiers));
      if (observed.length > shownFrontiers)
        lines.push(
          `  ${observed.length - shownFrontiers} more observed links; use --json for all.`,
        );
    }
  }
  if (response.truncated && data?.found !== true) {
    const counts = response.resultCounts;
    lines.push(
      `Truncated: returned ${counts.matches} matches, ${counts.symbols} symbols, ${counts.links} links, ${counts.callers} callers, ${counts.observedLinks} observed links (limit ${response.limit}; traversal bounds above).`,
    );
  }
  return lines.join("\n") + "\n";
}

/** Own error rendering keeps --json failures machine-readable without changing the global CLI report. */
export async function graphCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  try {
    const positional: string[] = [];
    const values = new Map<string, string>();
    const flags = new Set<string>();
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]!;
      if (
        [
          "--json",
          "--no-sync",
          "--full",
          "--case-sensitive",
          "--include-possible",
          "--verbose",
        ].includes(arg)
      ) {
        if (flags.has(arg)) throw Error("Duplicate " + arg);
        flags.add(arg);
      } else if (["--root", "--depth", "--limit"].includes(arg)) {
        if (values.has(arg) || !args[i + 1] || args[i + 1]!.startsWith("--"))
          throw Error("Missing or duplicate " + arg);
        values.set(arg, args[++i]!);
      } else if (arg.startsWith("--"))
        throw Error("Unknown graph option " + arg);
      else positional.push(arg);
    }
    if (!graphActionNames.includes(positional[0] ?? ""))
      throw Error(
        `${positional.length ? `Unknown graph action ${quote(positional[0])}` : "No graph action"}. Actions: ${graphActionNames.join(", ")}. See ${identity.cli} graph --help.`,
      );
    if (flags.has("--full") && positional[0] !== "index")
      throw Error("--full is an option of graph index");
    // C-50: the command runs in a worker. An abort terminates it only inside
    // a module section; elsewhere the worker is asked to cancel.
    const request: GraphRequest = {
      command: positional[0] as GraphCommand,
      args: positional.slice(1),
      root: values.get("--root"),
      noSync: flags.has("--no-sync"),
      full: flags.has("--full"),
      caseSensitive: flags.has("--case-sensitive"),
      includePossible: flags.has("--include-possible"),
      depth: values.has("--depth") ? Number(values.get("--depth")) : undefined,
      limit: values.has("--limit") ? Number(values.get("--limit")) : undefined,
    };
    const run: GraphRun = (next, settleDependencies) =>
      runGraphInWorker(next, {
        signal,
        ...(settleDependencies && { settleDependencies }),
        // A query only says what it waits for.
        progress: (progress) => {
          if (request.command === "index" || progress.message)
            writeProgress(progress);
        },
        progressInterval: "tenths",
      });
    // One a server started: it ends with it, and another server's may be
    // at it already.
    const second =
      request.command === "index" && !!process.env[RUST_SECOND_RUN];
    const background =
      second || (request.command === "index" && !!process.env[ONE_RUST_PASS]);
    if (background) endWithStarter(() => cancel.abort());
    const turn = background
      ? await upgradeTurn(request.root ?? process.cwd(), signal)
      : undefined;
    const response = await (
      second
        ? secondRustRun(request, signal)
        : request.command === "index"
          ? sourceFirstIndex(request, run, signal)
          : run(request)
    ).finally(() => turn?.close());
    process.stdout.write(
      json
        ? JSON.stringify(response) + "\n"
        : formatGraph(response, flags.has("--verbose")),
    );
    // C-50 review: a stop that arrived once the command had finished (for
    // an index, once its completion was written) does not undo it; the
    // result stands, and the command says so. Only an index whose sync is
    // complete is said to be complete (Sol review: a run that wrote no
    // completion is not).
    if (signal.aborted)
      process.stderr.write(
        positional[0] === "index" && response.sync.complete
          ? "Graph: the stop arrived after the index was complete; the result stands.\n"
          : "Graph: the stop arrived after the command had finished; the result stands.\n",
      );
    return response.exitCode;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const exitCode = signal.aborted ? 130 : 3;
    if (json)
      process.stdout.write(
        JSON.stringify({
          schema: "pymtheg.graph/v1",
          command: args[0] ?? null,
          status: "error",
          exitCode,
          error: { message },
        }) + "\n",
      );
    else process.stderr.write(`Graph error: ${message}\n`);
    return exitCode;
  }
}

type GraphRun = (
  request: GraphRequest,
  settleDependencies?: Settle,
) => Promise<GraphResponse>;

/** The report of a later round, with what the one before it read counted in. */
function afterRound(before: GraphResponse, now: GraphResponse): GraphResponse {
  const [earlier, report] = [before.sync.report, now.sync.report];
  if (!earlier || !report) return now;
  // The later round found those of the earlier one unchanged.
  const unchanged = Math.max(0, report.unchanged - earlier.indexed);
  const indexed = report.indexed + report.unchanged - unchanged;
  const removed = report.removed + earlier.removed;
  const sync = {
    ...now.sync,
    durationMs: (before.sync.durationMs ?? 0) + (now.sync.durationMs ?? 0),
    report: { ...report, indexed, unchanged, removed },
  };
  return { ...now, sync };
}

/**
 * An index publishes source-only Rust answers first, then runs the Rust
 * toolchain route when its index is not cached, with progress, and then its
 * second pass, for code behind features, each stored before the next. A checkout
 * whose stored graph is current except for the route goes straight to it.
 * Packages that aren't downloaded are asked about once, on a terminal,
 * before anything is indexed; every run then knows the answers.
 */
async function sourceFirstIndex(
  request: GraphRequest,
  run: GraphRun,
  signal: AbortSignal,
): Promise<GraphResponse> {
  const pending = (response: GraphResponse) =>
    rustRouteWaits(response.toolchain?.rust);
  const settle: Settle = async (root, gaps) => {
    const { settleDependencies, askDependencies } = await import(
      "../project/dependency-answers.js"
    );
    const interactive = process.stdin.isTTY && process.stderr.isTTY;
    const settled = await settleDependencies(root, {
      gaps,
      ...(interactive && {
        ask: (gaps) =>
          askDependencies(gaps, process.stdin, process.stderr, signal),
      }),
      write: (text) => process.stderr.write(text),
      signal,
    });
    request = { ...request, dependencyAnswers: settled.answers };
    return settled;
  };
  if (request.full) request = { ...request, scriptsSince: Date.now() };
  const first = await run({ ...request, rustSourceFirst: true }, settle);
  // Every file was read again: what follows is for Rust's toolchain alone.
  request = {
    ...request,
    full: false,
    ...(process.env[ONE_RUST_PASS] ? { rustAutomatic: true } : {}),
  };
  if (!pending(first) || signal.aborted) return first;
  // The turn of passes: one that a server started has it already.
  const background = !!process.env[ONE_RUST_PASS];
  const turn = background
    ? undefined
    : await upgradeTurn(request.root ?? process.cwd(), signal, () =>
        sayWaiting(
          "graph",
          "another run of cargo and rust-analyzer for this project is at work; this one waits for it",
        ),
      );
  try {
    let response = first;
    if (firstPassWaits(first.toolchain?.rust)) {
      process.stderr.write(
        "graph rust toolchain: source-only Rust links are ready; running cargo and rust-analyzer to upgrade them\n",
      );
      response = await rustPass(first, request, run, signal);
    }
    if (
      response.toolchain?.rust?.allFeatures?.state !== "pending" ||
      signal.aborted ||
      background
    )
      return response;
    process.stderr.write(
      "graph rust toolchain: links with default features are ready; running cargo and rust-analyzer again for code behind other features\n",
    );
    return await rustPass(response, request, run, signal);
  } finally {
    turn?.close();
  }
}

/** How often files that changed are published before the pass that waits for
 * them is made whatever changes. */
const SOURCE_ROUNDS = 5;
/** The Rust route's pass, over links from source that are published: those of
 * files that changed meanwhile are, each time, before it begins. */
async function rustPass(
  before: GraphResponse,
  request: GraphRequest,
  run: GraphRun,
  signal: AbortSignal,
): Promise<GraphResponse> {
  let response = before;
  for (let round = 1; ; round++) {
    response = afterRound(
      response,
      await run({
        ...request,
        rustPass: round <= SOURCE_ROUNDS ? "over-source" : "at-once",
      }),
    );
    if (
      response.toolchain?.rust?.state !== "stale" ||
      round > SOURCE_ROUNDS ||
      signal.aborted
    )
      return response;
  }
}
