// SPDX-License-Identifier: MIT
/** `pymtheg history`: a design's full history archive
 * (every checkpoint, plan versions, code links and their recorded history)
 * to or from a file, to move it between checkouts. The MCP `design_history`
 * tool and Studio write and merge the same archive (architecture/history-file.ts);
 * an import holds the design lock, as every design write does. */
import type { ArchitectureAccess } from "../architecture/access.js";
import {
  historyProjectionLines,
  historyStatusLines,
} from "../architecture/history-status-lines.js";
import { resolve } from "node:path";
import type { LoginNameRemoval } from "../architecture/login-name-removal.js";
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
${identity.cli} history remove-login-name [--preview] [--all-copies] [--yes] [--root DIRECTORY] [--json]
  remove-login-name                 versions before 0.10.0 recorded each change with your
                                    login name. Put the name Git has for you there instead,
                                    in every change recorded in this copy of the project;
                                    the record stays. --preview shows what would change.
                                    --all-copies takes your other copies' changes too: all
                                    with the same login name, another person's as well.
                                    --yes goes on where Git has no name for you.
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

/** Why "Unknown author" would stand there, and how to have a name. */
const noNameLines = ({ noName }: LoginNameRemoval) =>
  noName === "not trusted"
    ? [
        `You have not said that you trust this project, so Pymtheg does not ask Git for your name, and "Unknown author" would stand there. To have your name there, run ${identity.cli} init --trust first. To go on without it, add --yes.`,
      ]
    : noName
      ? [
          'Git has no name for you here, so "Unknown author" would stand there. To have your name there, run git config user.name "NAME" first. To go on without it, add --yes.',
        ]
      : [];
/** Asks in a terminal; without one, the answer is no. */
async function agreesToNoName(found: LoginNameRemoval, signal: AbortSignal) {
  if (!(process.stdin.isTTY && process.stderr.isTTY)) return false;
  const { createInterface } = await import("node:readline/promises");
  const prompt = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    const answer = await prompt.question(
      `${noNameLines(found).join("\n")}\nGo on? [y/N] `,
      { signal },
    );
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    prompt.close();
  }
}
/** The most files named one by one. */
const NAMED = 10;
/** What is done or would be, what to do next, and what stays. */
function loginNameLines(
  result: LoginNameRemoval,
  allCopies: boolean,
): string[] {
  const { changes, files, name, otherCopies, isSameName, applied } = result;
  const count = (many: number) =>
    `${many} ${many === 1 ? "change" : "changes"}`;
  const others =
    otherCopies && !allCopies
      ? [
          `${otherCopies} ${changes ? "more " : ""}${otherCopies === 1 ? "change has" : "changes have"} the same login name, but ${otherCopies === 1 ? "was" : "were"} made in another copy of this project, on this computer or another. If that copy was yours, run this again with --all-copies. If somebody else has the same login name, their changes would get your name.`,
        ]
      : [];
  if (!changes)
    return [
      `No change made in this copy of the project carries the name you log in with.${others.length ? "" : " Nothing to do."}`,
      ...others,
    ];
  if (isSameName)
    return [
      `The name Git has for you is the name you log in with, so ${count(changes)} would stay as ${changes === 1 ? "it is" : "they are"}. To have another name there, run git config user.name "NAME" first. Nothing has been changed.`,
      ...others,
    ];
  const more = files.length - NAMED;
  return [
    ...(applied
      ? [
          `Replaced in ${count(changes)}: ${changes === 1 ? "it carries" : "they carry"} ${JSON.stringify(name)} now.`,
        ]
      : [
          `${count(changes)} in this design ${changes === 1 ? "carries" : "carry"} the name you log in with. It would be replaced by ${JSON.stringify(name)}. When each change was made, and what it was, stays.`,
          "This is a preview: nothing has been changed. To replace it, run this again without --preview.",
          ...noNameLines(result),
          "First ask everybody who shares this design to update to 0.10.1 or later: versions before 0.10.0 write login names again.",
        ]),
    ...(allCopies && otherCopies
      ? [
          `${otherCopies} of them ${otherCopies === 1 ? "was" : "were"} made in another copy of this project. Somebody else can have the same login name: look at ${files.length ? "these files" : "them"} ${applied ? "before you commit" : "first"}.`,
        ]
      : []),
    files.length
      ? applied
        ? `Next, commit ${files.length === 1 ? "this file" : `these ${files.length} files`}:`
        : `${files.length === 1 ? "This file" : `These ${files.length} files`} would change:`
      : `Only this copy's own store has ${changes === 1 ? "it" : "them"}: there is nothing to commit.`,
    ...files.slice(0, NAMED).map((file) => `  ${file}`),
    ...(more > 0 ? [`  and ${more} more (--json names all)`] : []),
    ...others,
    "The login name stays in earlier commits, and in archives you exported before. It also stays in files of .pymtheg that Git ignores, which only this computer has.",
    "Each person replaces their own, in their own copy.",
  ];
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
    let preview = false,
      yes = false,
      allCopies = false;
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
      else if (
        action === "remove-login-name" &&
        arg === "--preview" &&
        !preview
      )
        preview = true;
      else if (action === "remove-login-name" && arg === "--yes" && !yes)
        yes = true;
      else if (
        action === "remove-login-name" &&
        arg === "--all-copies" &&
        !allCopies
      )
        allCopies = true;
      else if (arg === "--include-private" && action === "export")
        includePrivate = true;
      else if (
        arg === "--root" &&
        [
          ...["import", "export", "prune", "status", "compact"],
          "remove-login-name",
        ].includes(action) &&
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
    if (action === "remove-login-name") {
      if (file !== undefined) throw Error(`Use: ${historyUsage}`);
      const { projectRoot } = await import(
        "../architecture/code-links-store.js"
      );
      const { previewLoginNameRemoval, removeLoginName } = await import(
        "../architecture/login-name-removal.js"
      );
      const project = await projectRoot(root ?? ".");
      const found = await previewLoginNameRemoval(
        project,
        { allCopies },
        signal,
      );
      const isAsked = !preview && !!found.changes && !!found.noName && !yes;
      if (isAsked && !(await agreesToNoName(found, signal)))
        return report(
          { ...found },
          [...noNameLines(found), "Nothing has been changed."],
          1,
        );
      const result = preview
        ? found
        : await removeLoginName(
            project,
            { allCopies, mayHaveNoName: yes || isAsked },
            signal,
          );
      return report({ ...result }, loginNameLines(result, allCopies));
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
    const history = await import("../architecture/history-file.js");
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
    const { withArchitectureAccess } = await import(
      "../architecture/access.js"
    );
    const withPlan = <T>(work: (plan: ArchitectureAccess) => Promise<T>) =>
      withArchitectureAccess(project, undefined, work).catch(
        (error: unknown) => {
          throw fileError(error, file);
        },
      );
    if (action === "export") {
      const e = await withPlan((plan) =>
        history.exportHistoryFile(plan, path, file, includePrivate),
      );
      return report(e, [
        `Exported ${e.checkpoints} checkpoints, ${e.planVersions} plan versions, ${e.codeLinks} code links and ${e.recordedChanges} recorded changes to ${file}.`,
        ...(e.privateSources ? [`Private sources: ${e.privateSources}`] : []),
        `Verification runs: ${e.verificationRuns}${e.verificationRunsLeftOut ? `; ${e.verificationRunsLeftOut}` : "."}`,
      ]);
    }
    const i = await withPlan((plan) =>
      history.importHistoryFile(plan, path, file, signal),
    );
    return report(i, [
      `Imported ${i.importedRevisions} checkpoints from ${file}: added ${i.design.planVersions} plan versions, ${i.design.codeLinks} code links and ${i.design.recordedChanges} recorded changes.`,
      `Verification runs: added ${i.verificationRuns.added}, already here ${i.verificationRuns.existing}.`,
      i.keptCurrent
        ? "The current checkpoint stays current."
        : `Current checkpoint: ${String(i.active).slice(0, 12)}.`,
    ]);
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
