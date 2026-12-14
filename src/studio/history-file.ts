// SPDX-License-Identifier: MIT
/**
 * A design's full history archive in a file: what Studio's "Export all
 * history" writes and history import reads. The MCP `design_history` tool
 * and `pymtheg history` call these with a path they have already checked,
 * so both write the same archive and import it through the same merge,
 * under the design lock (service-architecture-access.ts).
 */
import { writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { architectureLimits } from "../architecture/limits.js";
import type { ArchitectureHistory } from "../architecture/history.js";
import { historyInWorker } from "../architecture/runner.js";
import {
  sourceRegistry,
  sourceRegistryPath,
} from "../architecture/import-merge.js";
import { inventoryOf, inventoryPath } from "../architecture/folder-source.js";
import { importLocation } from "../architecture/import-locations.js";
import { exportRuns } from "../mcp/run-history.js";
import { externalSourceLabel } from "../storage/paths.js";
import { readSourceBytes, SourceReadError } from "../shared/source-read.js";
import * as studio from "./service.js";

function historyCounts(archive: ArchitectureHistory) {
  return {
    checkpoints: archive.revisions.length,
    planVersions: archive.design.planVersions.length,
    codeLinks: archive.design.codeLinks.length,
    recordedChanges: archive.design.changes.length,
    verificationRuns: archive.verification?.runs.length ?? 0,
  };
}

/** Writes the archive to `file`, which must not exist yet; `shown` is the
 * path as the caller names it in messages. */
export async function exportHistoryFile(
  service: studio.StudioService,
  file: string,
  shown: string,
  includePrivate: boolean,
) {
  const report = await studio.exportArchitectureHistoryReport(service, {
    includePrivate,
  });
  const omittedPrivate = report.omittedPrivate;
  const { archive, runs } = await withVerificationRuns(
    service,
    report.archive,
    includePrivate,
  );
  const text = JSON.stringify(archive, null, 2);
  await writeFile(file, text, { flag: "wx" }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw Object.assign(Error(`${shown} already exists; choose a new file.`), {
      code: "invalid-input",
    });
  });
  return {
    file: shown,
    bytes: Buffer.byteLength(text),
    ...historyCounts(archive),
    ...(runs.leftOut ? { verificationRunsLeftOut: runs.leftOut } : {}),
    ...(includePrivate
      ? {
          privateSources:
            "included: this archive holds the documents of import sources marked private; share it only where they may go.",
        }
      : omittedPrivate
        ? {
            privateSources: `left out: ${omittedPrivate} document${omittedPrivate === 1 ? "" : "s"} from import sources marked private stay on this machine.`,
          }
        : {}),
  };
}

/** Read a regular file, bounded before parsing for both inspection and import. */
async function readHistoryFile(
  file: string,
  shown: string,
  signal: AbortSignal,
) {
  let bytes: Buffer;
  try {
    bytes = await readSourceBytes(
      file,
      signal,
      architectureLimits.archiveBytes,
    );
  } catch (error) {
    if (error instanceof SourceReadError && error.kind === "too-large")
      throw Error(
        "History archive exceeds the 64 MiB archive limit. Nothing was imported.",
        { cause: error },
      );
    throw error;
  }
  try {
    return JSON.parse(bytes.toString("utf8")) as unknown;
  } catch (error) {
    throw Object.assign(
      Error(
        `${shown} is not a history archive (not JSON). Nothing was imported.`,
        { cause: error },
      ),
      { code: "invalid-input" },
    );
  }
}

/** Check the archive on its own, without opening a destination project. */
export async function inspectHistoryFile(
  file: string,
  shown: string,
  signal: AbortSignal,
) {
  const raw = await readHistoryFile(file, shown, signal);
  const archive = await historyInWorker(raw, signal);
  // Validation guarantees that the active revision and its snapshot exist.
  const active = archive.revisions.find((r) => r.id === archive.active)!;
  const snapshot = archive.snapshots.find((s) => s.id === active.snapshot)!;
  return {
    file: shown,
    ...historyCounts(archive),
    active: archive.active,
    contentHash: snapshot.contentHash,
    documents: snapshot.documents,
    hasDraft: archive.draft !== null,
  };
}

/** Merge what the project lacks, refusing conflicting changes on both sides. */
export async function importHistoryFile(
  service: studio.StudioService,
  file: string,
  shown: string,
  signal: AbortSignal,
) {
  const raw = await readHistoryFile(file, shown, signal);
  return {
    file: shown,
    ...(await studio.importArchitectureHistory(service, raw, signal)),
  };
}

/**
 * `archive` with the project's kept verification runs, as every history
 * export (file, MCP, Studio) writes it. A run whose inputs come from a
 * private source follows that source's documents (left out unless
 * `includePrivate`); one that would still name a path of this machine stays
 * here; and the newest runs are kept only while the archive stays within the
 * import limit. `leftOut` says how many stay here, and why.
 */
export async function withVerificationRuns<T extends object>(
  service: studio.StudioService,
  archive: T,
  includePrivate: boolean,
) {
  const places = await privatePlaces(service);
  const found = exportRuns(service.root, {
    includePrivate,
    home: homedir(),
    isPrivate: (file) =>
      places.some((place) => file === place || file.startsWith(place + sep)),
  });
  // Only serialize the archive for sizing when there are runs to fit.
  let room = found.runs.length
    ? architectureLimits.archiveBytes -
      Buffer.byteLength(JSON.stringify(archive, null, 2)) -
      64 * 1024
    : 0;
  // Newest first, while they fit (each run's own text, and its place in the
  // indented archive); an older run is left out once one does not.
  const kept: typeof found.runs = [];
  for (const run of [...found.runs].reverse()) {
    const size = Buffer.byteLength(JSON.stringify(run, null, 2)) + 64;
    if (
      size > room ||
      Buffer.byteLength(run.body) > architectureLimits.documentBytes
    )
      break;
    room -= size;
    kept.unshift(run);
  }
  const tooLarge = found.runs.length - kept.length,
    total = found.omittedPrivate + found.omittedLocal + tooLarge;
  return {
    archive: kept.length
      ? { ...archive, verification: { runs: kept } }
      : archive,
    runs: {
      kept: kept.length,
      leftOut: total
        ? `${total} run${total === 1 ? " stays" : "s stay"} on this machine: ${found.omittedPrivate} read import sources marked private, ${found.omittedLocal} name paths outside the project, ${tooLarge} older one${tooLarge === 1 ? "" : "s"} would not fit within the archive limit.`
        : null,
    },
  };
}

/** Where the project's private import sources are on this machine: a
 * folder in the project, or the recorded location of one outside it. The
 * registry is read from the store; an exported archive shares it without
 * the private sources. */
async function privatePlaces(service: studio.StudioService): Promise<string[]> {
  const head = await studio.architectureHead(service);
  let text: string | undefined;
  if (head)
    try {
      text = (
        await studio.architectureDocument(service, head, sourceRegistryPath)
      ).text;
    } catch (error) {
      // No registry: nothing was imported into this design.
      if (!(error instanceof studio.StudioError)) throw error;
    }
  const places: string[] = [];
  for (const source of sourceRegistry(
    text === undefined ? [] : [{ path: sourceRegistryPath, text }],
  ).sources) {
    if (!source.private) continue;
    // Display labels are editable. Use the same location as attachments.
    const path = inventoryPath(source.id);
    const location =
      head && source.documents.some((d) => d.path === path)
        ? inventoryOf(await studio.architectureDocument(service, head, path))
            .source
        : source.label;
    const place =
      location === externalSourceLabel
        ? await importLocation(service.root, source.id)
        : join(service.root, location);
    if (place) places.push(place);
  }
  return places;
}
