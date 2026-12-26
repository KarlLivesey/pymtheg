// SPDX-License-Identifier: MIT
/**
 * C-43: rust-analyzer's own commands in a run's copy: the SCIP index, the
 * build units it left unfinished, the files where a proc macro failed to
 * expand, and the decoded documents a run may use.
 */
import { stat, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { runProcess } from "../../../backends/process.js";
import { toolMessage } from "../../tool-message.js";
import { unfinished, type ExpectedUnits } from "./cargo-units.js";
import { readScip, type ScipDocument } from "./scip.js";
import { readCacheFile, SCIP_LIMIT } from "./toolchain-cache.js";
import type { CargoFacts } from "./toolchain-cargo.js";
import type { RunOptions } from "./toolchain-cargo-run.js";
import { cancelled, type Unavailable } from "./toolchain-install.js";
import { selectedDocument } from "./toolchain-join.js";
import {
  inactiveCode,
  markInactive,
  testOnly,
  type ConditionalSource,
  type InactiveRanges,
} from "./toolchain-inactive.js";
import { writeProjectFile, type BuiltProject } from "./toolchain-build.js";
import type { PackageBuilds } from "./toolchain-project-file.js";
import type { Expansions, FailedMacro } from "./toolchain-expansions.js";
import { inactiveRanges, procMacroFailures } from "./toolchain-macros.js";
import { crashIn, panicIn } from "./toolchain-crash.js";
import { watchPeak } from "./toolchain-second-run.js";

/** The fresh index of a run, and why it is partial so far. */
export interface AnalyzerIndex {
  scip: Uint8Array;
  scipHash: string;
  missing: Awaited<ReturnType<typeof unfinished>> | undefined;
  failures: ReturnType<typeof procMacroFailures>;
  withheld: Record<string, string>;
  inactive: InactiveRanges;
  expansions: Expansions;
  /** How Cargo builds each package; unknown without the run's own build. */
  builds?: PackageBuilds[];
  /** The most memory `rust-analyzer scip` took, a swap file counted, where the
   * system says it. */
  peakBytes?: number;
  /** An observation only. */
  elapsedMs: number;
}

interface AnalyzerRequest {
  run: string;
  config: unknown;
  target: string;
  cwd: string;
  units: ExpectedUnits | undefined;
  partial: string[];
  signal: AbortSignal | undefined;
  built: BuiltProject | undefined;
  /** rust-analyzer would read the Cargo project if it had no project file. */
  readsCargo: boolean;
  sources: readonly ConditionalSource[];
  readExpansions: () => Promise<Expansions>;
  /** Told the most memory rust-analyzer held, however it ended. */
  took?: (bytes: number | undefined) => void;
  /** The run's paths as the project writes them. */
  shorten: (text: string) => string;
}

/**
 * Runs `rust-analyzer scip` in the run's copy; why the index is partial is
 * added to `partial`. With the run's own build (`built`) that is all:
 * inactive code follows from the cfgs it built with, and the macros that
 * failed from the recorder. Otherwise, or without a record, `rust-analyzer
 * diagnostics` says both.
 */
export async function analyzerIndex(
  analyzer: string,
  options: RunOptions,
  limitMs: number | undefined,
  request: AnalyzerRequest,
): Promise<AnalyzerIndex | Unavailable> {
  const {
    run,
    config,
    target,
    cwd,
    units,
    partial,
    signal,
    built,
    sources,
    readExpansions,
  } = request;
  await writeFile(join(run, "analyzer.json"), JSON.stringify(config));
  const output = join(run, "index.scip");
  const remove = built && (await writeProjectFile(cwd, built.file));
  const started = performance.now();
  // The index and the diagnostics scan are two independent analyses of the
  // same copy: they run at once (Cargo's lock on the shared target folder
  // orders their builds), and a failed index stops the scan.
  // The index starts first; its run limit is the run's first.
  let peakOf: ReturnType<typeof watchPeak> | undefined;
  const index = runProcess(
    analyzer,
    [
      "scip",
      ".",
      "--output",
      output,
      "--config-path",
      join(run, "analyzer.json"),
    ],
    {
      ...options(limitMs),
      onStart: (pid) => {
        peakOf = watchPeak(pid);
      },
    },
  );
  const stopScan = new AbortController();
  const startScan = () => {
    const scanOptions = options(limitMs);
    return runProcess(analyzer, ["diagnostics", "."], {
      ...scanOptions,
      signal: scanOptions.signal
        ? AbortSignal.any([scanOptions.signal, stopScan.signal])
        : stopScan.signal,
    });
  };
  let scan = built ? undefined : startScan();
  const result = await index;
  const { held, taken: peakBytes } = peakOf?.() ?? {};
  // Another program can have pushed the rest into the swap file.
  request.took?.(held);
  if (result.kind !== "exited" || result.code !== 0) {
    stopScan.abort();
    await scan;
  }
  cancelled(result);
  if (built && request.readsCargo && result.kind === "exited" && result.code) {
    await remove?.();
    return analyzerIndex(analyzer, options, limitMs, {
      ...request,
      built: undefined,
    });
  }
  const crash = result.kind === "exited" && crashIn(result.code, result.stderr);
  if (crash)
    return { unavailable: toolMessage(crash, request.shorten), crashed: true };
  if (result.kind !== "exited" || result.code !== 0)
    return {
      // One that a signal ended had no time to say why.
      unavailable:
        result.kind === "exited" && result.signal
          ? `rust-analyzer was ended by ${result.signal}`
          : `rust-analyzer ${result.kind === "exited" ? `exited ${result.code}` : result.kind}: ${toolMessage(panicIn(result.stderr) ?? result.stderr.trim().split("\n").slice(-3).join(" "), request.shorten)}`,
    };
  const expansions = await readExpansions();
  if (built && !provesMacros(built, expansions)) scan = startScan();
  // The build outputs are read once both analyses have finished building.
  const diagnostics = await scan;
  // Nothing after the run reads the copy's project file; Cargo's own checks
  // there refuse one.
  await remove?.();
  let size: number;
  try {
    size = (await stat(output)).size;
  } catch {
    return { unavailable: "rust-analyzer wrote no index" };
  }
  if (size > SCIP_LIMIT)
    return { unavailable: `the index is larger than ${SCIP_LIMIT} bytes` };
  const captured = await readCacheFile(output, SCIP_LIMIT, true, signal);
  const scip = captured.bytes!;
  const missing =
    built?.missing ?? (units && (await unfinished(target, units)));
  // An unfinished build script leaves only its own package's output
  // missing; the route withholds what depends on it (toolchain-script-gaps).
  if (missing)
    partial.push(
      ...missing.macros.map((name) => `proc macro ${name} was not built`),
    );
  const read = {
    scip,
    scipHash: captured.hash,
    missing,
    expansions,
    ...(peakBytes === undefined ? {} : { peakBytes }),
  };
  if (!diagnostics) {
    // What a macro would have added to test code is called from test code: a
    // failure there costs its own file. Any other can be called from any
    // file, where rust-analyzer may then name another item of that name.
    const { inTests, elsewhere: failed } = failedMacros(
      expansions.failed ?? [],
      ({ path, at }) =>
        path !== undefined && testOnly(sources, built!.packages, path, at!),
    );
    if (failed.length)
      partial.push(
        `${failed.length} proc macro${failed.length === 1 ? "" : "s"} failed to expand: ${failed.slice(0, 3).join("; ")}`,
      );
    return {
      ...read,
      failures: { files: new Map(), complete: true },
      withheld: inTests,
      inactive: inactiveCode(sources, built!.packages),
      builds: built!.packages,
      elapsedMs: performance.now() - started,
    };
  }
  // Proc macros that failed to expand, per file.
  cancelled(diagnostics);
  const failures = procMacroFailures(diagnostics.stdout, cwd);
  const inactive = inactiveRanges(diagnostics.stdout, cwd);
  // The analyzer emits the marker at the end for both ordinary exits:
  // 0 for a clean scan, 1 for a scan that reported source errors.
  if (
    !failures.complete ||
    diagnostics.kind !== "exited" ||
    diagnostics.signal !== null ||
    (diagnostics.code !== 0 && diagnostics.code !== 1)
  ) {
    const outcome =
      diagnostics.kind !== "exited"
        ? diagnostics.kind
        : diagnostics.signal
          ? `signal ${diagnostics.signal}`
          : `exited ${diagnostics.code}`;
    partial.push(
      `rust-analyzer diagnostics did not finish (${outcome}), so proc-macro failures are unknown`,
    );
  }
  const withheld = Object.fromEntries([...failures.files].sort());
  // An item a failed macro would have generated can be called from any
  // file, and rust-analyzer may then name another item of that name: no
  // answer is applied anywhere (the files are listed in the report).
  if (failures.files.size)
    partial.push(
      `a proc macro failed to expand in ${failures.files.size} file${failures.files.size === 1 ? "" : "s"}: ${Object.entries(
        withheld,
      )
        .slice(0, 3)
        .map(([file, why]) => `${file}: ${why}`)
        .join("; ")}`,
    );
  const elapsedMs = performance.now() - started;
  return {
    ...read,
    ...(built ? { builds: built.packages } : {}),
    failures,
    withheld,
    inactive,
    elapsedMs,
  };
}

/** Failures by file where only tests are, and every other one. */
function failedMacros(
  failed: readonly FailedMacro[],
  onlyTests: (macro: FailedMacro) => boolean,
) {
  const inTests: Record<string, string> = {};
  const elsewhere = new Set<string>();
  for (const macro of failed)
    if (onlyTests(macro))
      inTests[macro.path!] ??= `proc macro failed to expand: ${macro.what}`;
    else elsewhere.add(macro.what);
  return { inTests, elsewhere: [...elsewhere].sort() };
}

/**
 * Whether the record says of every macro if it failed. The server writes
 * one as soon as it starts, so macros without any never reached it.
 */
const provesMacros = ({ file }: BuiltProject, expansions: Expansions) =>
  !expansions.unavailable &&
  (expansions.recorded ||
    !file.crates.some((crate) => crate.proc_macro_dylib_path));

/** The decoded index; for a selected manifest, its one verified document. */
export function analyzerDocuments(
  scip: Uint8Array,
  facts: CargoFacts,
  manifest: string | undefined,
  inactive: InactiveRanges,
): ScipDocument[] {
  const documents = markInactive(readScip(scip), inactive);
  if (!manifest) return documents;
  const target = facts.selected;
  if (
    !target ||
    posix.join(posix.dirname(manifest), target.document) !== target.source
  )
    return [];
  const verified = selectedDocument(documents, target);
  return verified ? [verified] : [];
}
