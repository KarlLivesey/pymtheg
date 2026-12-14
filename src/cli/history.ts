// SPDX-License-Identifier: MIT
/** `pymtheg history export|import|inspect FILE`: a design's full history archive
 * (every checkpoint, plan versions, code links and their recorded history)
 * to or from a file, to move it between checkouts. The MCP `design_history`
 * tool and Studio write and merge the same archive (studio/history-file.ts);
 * an import holds the design lock, as every design write does. */
import { resolve } from "node:path";
import { identity } from "../shared/identity.js";
import { initialiseForCliWrite } from "./main-trust.js";

export const historyUsage = `${identity.cli} history export|import FILE [--root DIRECTORY] [--json]
${identity.cli} history inspect FILE [--json]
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
  function report(data: Record<string, unknown>, lines: string[]) {
    process.stdout.write(
      json
        ? JSON.stringify({ ...data, command: action, exitCode: 0 }) + "\n"
        : lines.join("\n") + "\n",
    );
    return 0;
  }
  try {
    let root: string | undefined, file: string | undefined;
    let includePrivate = false;
    for (let i = 1; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--json") continue;
      if (arg === "--include-private" && action === "export")
        includePrivate = true;
      else if (
        arg === "--root" &&
        action !== "inspect" &&
        root === undefined &&
        args[i + 1]
      )
        root = args[++i]!;
      else if (!arg.startsWith("--") && file === undefined) file = arg;
      else throw Error(`Unknown or repeated history option ${arg}`);
    }
    if (!file) throw Error(`Use: ${historyUsage}`);
    const path = resolve(file);
    const history = await import("../studio/history-file.js");
    if (action === "inspect") {
      const info = await history
        .inspectHistoryFile(path, file, signal)
        .catch((error: unknown) => {
          throw fileError(error, file);
        });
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
