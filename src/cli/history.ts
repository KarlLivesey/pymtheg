// SPDX-License-Identifier: MIT
/** `pymtheg history`: a design's full history archive
 * (every checkpoint, plan versions, code links and their recorded history)
 * to or from a file, to move it between checkouts. The MCP `design_history`
 * tool and Studio write and merge the same archive (studio/history-file.ts);
 * an import holds the design lock, as every design write does. */
import {
  historyProjectionLines,
  historyStatusLines,
} from "../architecture/history-status-lines.js";
import { resolve } from "node:path";
import { compareManifests } from "../architecture/manifest.js";
import { identity } from "../shared/identity.js";
import { initialiseForCliWrite } from "./main-trust.js";

export const historyUsage = `${identity.cli} history export|import FILE [--root DIRECTORY] [--json]
${identity.cli} history inspect FILE [--json]
${identity.cli} history status [--root DIRECTORY] [--json]
  status                            show local history usage and limits without saving.
${identity.cli} history compact [--apply] [--root DIRECTORY] [--json]
  compact                           preview lossless compression. Add --apply to compress.
                                    Both keep every revision.
${identity.cli} history prune --keep N [--apply TOKEN] [--root DIRECTORY] [--json]
  prune                             preview removal of the oldest unprotected revisions.
                                    Only --apply with the preview token removes anything.
${identity.cli} history compare BEFORE AFTER [--json]
  compare BEFORE AFTER              compare active document paths and hashes. Exit 0 if
                                    they match, 1 if different, 3 on error.
  inspect FILE                      validate the archive and show its active checkpoint
                                    without opening a project. JSON includes document paths and hashes.
  export FILE [--include-private]   write the design's full history to FILE (must not exist);
                                    documents from import sources marked private stay out
                                    unless --include-private
  import FILE                       merge an archive: what the project lacks is added; a
                                    version, link or checkpoint changed on both sides is
                                    refused and nothing changes
`;

/** A file system refusal as one plain line naming the file as given. */
function fileError(error: unknown, shown: string): Error {
  const code = (error as NodeJS.ErrnoException)?.code;
  const plain =
    code === "ENOENT"
      ? "not found"
      : code === "EACCES" || code === "EPERM"
        ? "permission denied"
        : code === "EISDIR"
          ? "is a folder, not a file"
          : null;
  return plain ? Error(`${shown}: ${plain}`) : (error as Error);
}

export async function historyCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  const action = args[0] ?? "";
  function report(
    data: Record<string, unknown>,
    lines: string[],
    exitCode = 0,
  ) {
    process.stdout.write(
      json
        ? JSON.stringify({ ...data, command: action, exitCode }) + "\n"
        : lines.join("\n") + "\n",
    );
    return exitCode;
  }
  try {
    let root: string | undefined, file: string | undefined;
    let second: string | undefined;
    let includePrivate = false;
    let applyCompact = false;
    let keep: number | undefined, apply: string | undefined;
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--json") continue;
      if (
        action === "prune" &&
        arg === "--keep" &&
        keep === undefined &&
        /^\d+$/.test(args[i + 1] ?? "")
      )
        keep = Number(args[++i]);
      else if (
        action === "prune" &&
        arg === "--apply" &&
        apply === undefined &&
        /^[a-f0-9]{64}$/.test(args[i + 1] ?? "")
      )
        apply = args[++i];
      else if (action === "compact" && arg === "--apply" && !applyCompact)
        applyCompact = true;
      else if (arg === "--include-private" && action === "export")
        includePrivate = true;
      else if (
        arg === "--root" &&
        ["import", "export", "prune", "status", "compact"].includes(action) &&
        root === undefined &&
        args[i + 1]
      )
        root = args[++i]!;
      else if (!arg.startsWith("--") && file === undefined) file = arg;
      else if (
        action === "compare" &&
        !arg.startsWith("--") &&
        second === undefined
      )
        second = arg;
      else throw Error(`Unknown or repeated history option ${arg}`);
    }
    if (action === "status") {
      if (file !== undefined) throw Error(`Use: ${historyUsage}`);
      const { projectRoot } = await import(
        "../architecture/code-links-store.js"
      );
      const { historyStatus: readStatus } = await import(
        "../architecture/history-status.js"
      );
      const result = await readStatus(await projectRoot(root ?? "."));
      return report(result, historyStatusLines(result));
    }
    if (action === "compact") {
      if (file !== undefined) throw Error(`Use: ${historyUsage}`);
      const { projectRoot } = await import(
        "../architecture/code-links-store.js"
      );
      const { compactHistory } = await import(
        "../architecture/history-maintenance.js"
      );
      const result = await compactHistory(
        await projectRoot(root ?? "."),
        applyCompact,
        signal,
      );
      return report(result, [
        result.applied
          ? `Reclaimed ${result.reclaimedBytes} retained bytes. All revisions kept.`
          : `Compression would reclaim ${result.reclaimedBytes} retained bytes. No changes saved.`,
        ...historyProjectionLines(result),
        ...(!result.applied && result.reclaimedBytes
          ? [
              "Repeat with --apply to compress history without removing revisions.",
            ]
          : []),
      ]);
    }
    if (action === "prune") {
      if (keep === undefined || file !== undefined)
        throw Error(`Use: ${historyUsage}`);
      const { projectRoot } = await import(
        "../architecture/code-links-store.js"
      );
      const { pruneHistory } = await import("../architecture/history-prune.js");
      const result = await pruneHistory(
        await projectRoot(root ?? "."),
        keep,
        apply,
        signal,
      );
      const { protection, revisions, reclaimedBytes, contentBytes } = result;
      const count = `${revisions} ${revisions === 1 ? "revision" : "revisions"}`;
      if (result.applied)
        return report(result, [
          `Removed ${count} and reclaimed ${reclaimedBytes} retained bytes.`,
        ]);
      const savings =
        result.reclaimableBytes === null
          ? `${contentBytes} bytes of unshared document content. Total savings depend on a storage upgrade.`
          : `${result.reclaimableBytes} retained bytes, including ${contentBytes} bytes of unshared document content.`;
      const lines = [
        revisions
          ? `Would permanently remove ${count} and reclaim ${savings} No changes saved.`
          : `No revisions can be removed with --keep ${keep}. No changes saved.`,
        ...historyProjectionLines(result),
      ];
      if (protection)
        lines.push(
          `Keeping ${protection.kept} revisions on the active branch. ${JSON.stringify(protection.label)} (${protection.id.slice(0, 12)}) is protected (${protection.reasons.join(", ")}).`,
        );
      if (revisions)
        lines.push(
          "The active revision, protected history and audit receipts stay.",
          `Repeat with --apply ${result.token} to confirm.`,
        );
      return report(result, lines);
    }
    if (!file || (action === "compare" && !second))
      throw Error(`Use: ${historyUsage}`);
    const history = await import("../studio/history-file.js");
    if (action === "inspect" || action === "compare") {
      const inspect = (name: string) =>
        history
          .inspectHistoryFile(resolve(name), name, signal)
          .catch((error: unknown) => {
            const reason = fileError(error, name);
            if (action !== "compare") throw reason;
            throw Error(
              `Cannot compare ${JSON.stringify(name)}. ${reason.message}`,
              { cause: reason },
            );
          });
      const info = await inspect(file);
      if (second) {
        const { documents: left, ...before } = info;
        const { documents: right, ...after } = await inspect(second);
        const { changes } = await compareManifests(left, right);
        const documentsMatch = changes.length === 0;
        return report(
          { before, after, documentsMatch, changes },
          [
            documentsMatch
              ? "Active documents match."
              : "Active documents differ.",
            ...changes.map((c) => `${c.change} ${JSON.stringify(c.path)}`),
          ],
          documentsMatch ? 0 : 1,
        );
      }
      return report(info, [
        `Active checkpoint: ${info.active}`,
        `Active documents: ${info.documents.length}`,
        `Document set hash: ${info.contentHash}`,
        `Checkpoints: ${info.checkpoints}`,
        `Plan versions: ${info.planVersions}`,
        `Code links (including removed): ${info.codeLinks}`,
        `Recorded changes: ${info.recordedChanges}`,
        `Saved verification runs: ${info.verificationRuns}`,
        `Draft: ${info.hasDraft ? "yes" : "no"}`,
      ]);
    }
    if (action !== "export" && action !== "import")
      throw Error(`Use: ${historyUsage}`);
    const path = resolve(file);
    // D22: an import into a project never set up gets its trust answer.
    if (action === "import") await initialiseForCliWrite(root, signal);
    const { projectRoot } = await import("../architecture/code-links-store.js");
    const project = await projectRoot(root ?? ".");
    const studio = await import("../studio/service.js");
    const service = studio.createStudioService(project);
    let data: Record<string, unknown>, lines: string[];
    try {
      if (action === "export") {
        const e = await history
          .exportHistoryFile(service, path, file, includePrivate)
          .catch((error: unknown) => {
            throw fileError(error, file);
          });
        data = e;
        lines = [
          `Exported ${e.checkpoints} checkpoints, ${e.planVersions} plan versions, ${e.codeLinks} code links and ${e.recordedChanges} recorded changes to ${file}.`,
          ...(e.privateSources ? [`Private sources: ${e.privateSources}`] : []),
          `Verification runs: ${e.verificationRuns}${e.verificationRunsLeftOut ? `; ${e.verificationRunsLeftOut}` : "."}`,
        ];
      } else {
        const i = await history
          .importHistoryFile(service, path, file, signal)
          .catch((error: unknown) => {
            throw fileError(error, file);
          });
        data = i;
        lines = [
          `Imported ${i.importedRevisions} checkpoints from ${file}: added ${i.design.planVersions} plan versions, ${i.design.codeLinks} code links and ${i.design.recordedChanges} recorded changes.`,
          `Verification runs: added ${i.verificationRuns.added}, already here ${i.verificationRuns.existing}.`,
          i.keptCurrent
            ? "The current checkpoint stays current."
            : `Current checkpoint: ${String(i.active).slice(0, 12)}.`,
        ];
      }
    } finally {
      await studio.close(service);
    }
    return report(data, lines);
  } catch (error) {
    const exitCode = signal.aborted ? 130 : 3;
    const message = error instanceof Error ? error.message : String(error);
    if (json)
      process.stdout.write(
        JSON.stringify({
          command: action || null,
          status: "error",
          exitCode,
          error: { message },
        }) + "\n",
      );
    else process.stderr.write(`History error: ${message}\n`);
    return exitCode;
  }
}
