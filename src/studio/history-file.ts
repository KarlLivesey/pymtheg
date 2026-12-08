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
import {
  sourceRegistry,
  sourceRegistryPath,
} from "../architecture/import-merge.js";
import { importLocation } from "../architecture/import-locations.js";
import { verificationSchema } from "../architecture/history.js";
import { exportRuns, importRuns } from "../mcp/run-history.js";
import { externalSourceLabel } from "../storage/paths.js";
import { readSourceBytes, SourceReadError } from "../shared/source-read.js";
import * as studio from "./service.js";

/** Writes the archive to `file`, which must not exist yet; `shown` is the
 * path as the caller names it in messages. */
export async function exportHistoryFile(
  service: studio.StudioService,
  file: string,
  shown: string,
  includePrivate: boolean,
) {
  const { archive, omittedPrivate } =
    await studio.exportArchitectureHistoryReport(service, { includePrivate });
  // Kept verification runs go with the design: a run whose inputs come from
  // a private source follows the same rule as that source's documents.
  const places = await privatePlaces(service);
  const runs = exportRuns(service.root, {
    includePrivate,
    home: homedir(),
    isPrivate: (file) =>
      places.some((place) => file === place || file.startsWith(place + sep)),
  });
  const text = JSON.stringify(
    runs.runs.length
      ? { ...archive, verification: { runs: runs.runs } }
      : archive,
    null,
    2,
  );
  await writeFile(file, text, { flag: "wx" }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw Object.assign(Error(`${shown} already exists; choose a new file.`), {
      code: "invalid-input",
    });
  });
  return {
    file: shown,
    bytes: Buffer.byteLength(text),
    checkpoints: archive.revisions.length,
    planVersions: archive.design.planVersions.length,
    codeLinks: archive.design.codeLinks.length,
    recordedChanges: archive.design.changes.length,
    verificationRuns: runs.runs.length,
    ...(runs.omittedPrivate || runs.omittedLocal
      ? {
          verificationRunsLeftOut: `${runs.omittedPrivate + runs.omittedLocal} run${runs.omittedPrivate + runs.omittedLocal === 1 ? "" : "s"} stay on this machine: ${runs.omittedPrivate} read import sources marked private, ${runs.omittedLocal} name paths outside the project.`,
        }
      : {}),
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

/** Reads the archive in `file` (a regular file, bounded before it is
 * parsed) and merges it: what the project lacks is added; a version, link
 * or checkpoint changed on both sides is refused and nothing changes. */
export async function importHistoryFile(
  service: studio.StudioService,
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
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    throw Object.assign(
      Error(
        `${shown} is not a history archive (not JSON). Nothing was imported.`,
        { cause: error },
      ),
      { code: "invalid-input" },
    );
  }
  const merged = await studio.importArchitectureHistory(service, raw, signal);
  const verification = verificationSchema
    .optional()
    .parse((raw as { verification?: unknown }).verification);
  return {
    file: shown,
    ...merged,
    verificationRuns: importRuns(service.root, verification?.runs ?? []),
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
    const place =
      source.label === externalSourceLabel
        ? await importLocation(service.root, source.id)
        : join(service.root, source.label);
    if (place) places.push(place);
  }
  return places;
}
