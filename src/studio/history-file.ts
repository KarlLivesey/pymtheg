// SPDX-License-Identifier: MIT
/**
 * A design's full history archive in a file: what Studio's "Export all
 * history" writes and history import reads. The MCP `design_history` tool
 * and `pymtheg history` call these with a path they have already checked,
 * so both write the same archive and import it through the same merge,
 * under the design lock (service-architecture-access.ts).
 */
import { writeFile } from "node:fs/promises";
import { architectureLimits } from "../architecture/limits.js";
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
    checkpoints: archive.revisions.length,
    planVersions: archive.design.planVersions.length,
    codeLinks: archive.design.codeLinks.length,
    recordedChanges: archive.design.changes.length,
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
  return {
    file: shown,
    ...(await studio.importArchitectureHistory(service, raw, signal)),
  };
}
