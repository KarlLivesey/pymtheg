// SPDX-License-Identifier: MIT
/**
 * C-43: rust-analyzer's own commands in a run's copy: the SCIP index, the
 * build units it left unfinished, the files where a proc macro failed to
 * expand, and the decoded documents a run may use.
 */
import { stat, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { runProcess } from "../../../backends/process.js";
import { unfinished, type ExpectedUnits } from "./cargo-units.js";
import { readScip, type ScipDocument } from "./scip.js";
import { readCacheFile, SCIP_LIMIT } from "./toolchain-cache.js";
import type { CargoFacts } from "./toolchain-cargo.js";
import type { RunOptions } from "./toolchain-cargo-run.js";
import { cancelled, type Unavailable } from "./toolchain-install.js";
import { selectedDocument } from "./toolchain-join.js";
import {
  inactiveRanges,
  procMacroFailures,
  type InactiveRanges,
} from "./toolchain-macros.js";

/** The fresh index of a run, and why it is partial so far. */
export interface AnalyzerIndex {
  scip: Uint8Array;
  scipHash: string;
  missing: Awaited<ReturnType<typeof unfinished>> | undefined;
  failures: ReturnType<typeof procMacroFailures>;
  withheld: Record<string, string>;
  inactive: InactiveRanges;
  /** An observation only. */
  elapsedMs: number;
}

/**
 * Runs `rust-analyzer scip` and `rust-analyzer diagnostics` in the run's
 * copy; why the index is partial is added to `partial`.
 */
export async function analyzerIndex(
  analyzer: string,
  options: RunOptions,
  limitMs: number | undefined,
  {
    run,
    config,
    target,
    cwd,
    units,
    partial,
    signal,
  }: {
    run: string;
    config: unknown;
    target: string;
    cwd: string;
    units: ExpectedUnits | undefined;
    partial: string[];
    signal: AbortSignal | undefined;
  },
): Promise<AnalyzerIndex | Unavailable> {
  await writeFile(join(run, "analyzer.json"), JSON.stringify(config));
  const output = join(run, "index.scip");
  const started = performance.now();
  // The index and the diagnostics scan are two independent analyses of the
  // same copy: they run at once (Cargo's lock on the shared target folder
  // orders their builds), and a failed index stops the scan.
  // The index starts first; its run limit is the run's first.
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
    options(limitMs),
  );
  const stopScan = new AbortController();
  const scanOptions = options(limitMs);
  const scan = runProcess(analyzer, ["diagnostics", "."], {
    ...scanOptions,
    signal: scanOptions.signal
      ? AbortSignal.any([scanOptions.signal, stopScan.signal])
      : stopScan.signal,
  });
  const result = await index;
  if (result.kind !== "exited" || result.code !== 0) {
    stopScan.abort();
    await scan;
  }
  cancelled(result);
  if (result.kind !== "exited" || result.code !== 0)
    return {
      unavailable: `rust-analyzer ${result.kind === "exited" ? `exited ${result.code}` : result.kind}: ${result.stderr.trim().split("\n").slice(-3).join(" ")}`,
    };
  // The build outputs are read once both analyses have finished building.
  const diagnostics = await scan;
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
  const missing = units && (await unfinished(target, units));
  // An unfinished build script leaves only its own package's output
  // missing; the route withholds what depends on it (toolchain-script-gaps).
  if (missing)
    partial.push(
      ...missing.macros.map((name) => `proc macro ${name} was not built`),
    );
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
    scip,
    scipHash: captured.hash,
    missing,
    failures,
    withheld,
    inactive,
    elapsedMs,
  };
}

/** The decoded index; for a selected manifest, its one verified document. */
export function analyzerDocuments(
  scip: Uint8Array,
  facts: CargoFacts,
  manifest: string | undefined,
  inactive: InactiveRanges,
): ScipDocument[] {
  const documents = withoutInactive(readScip(scip), inactive);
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

/** The index without occurrences in code rust-analyzer reported inactive. */
function withoutInactive(
  documents: ScipDocument[],
  inactive: InactiveRanges,
): ScipDocument[] {
  const before = (a: number, b: number, c: number, d: number) =>
    a < c || (a === c && b < d);
  return documents.map((doc) => {
    const ranges = inactive[doc.path];
    if (!ranges) return doc;
    return {
      ...doc,
      occurrences: doc.occurrences.filter(
        ({ range: [line, col] }) =>
          !ranges.some(
            ([l0, c0, l1, c1]) =>
              !before(line, col, l0, c0) && before(line, col, l1, c1),
          ),
      ),
    };
  });
}
