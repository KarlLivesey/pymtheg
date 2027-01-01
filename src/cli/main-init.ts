// SPDX-License-Identifier: MIT
// `pymtheg init`: set up a project, its trust answer and documentation.
import { readFile, realpath } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { json } from "../shared/identity.js";
import type { CliRun } from "./main-run.js";
export async function initCommand(run: CliRun): Promise<void> {
  const { args, wantsJson, signal } = run;
  const { askTrust } = await import("../project/trust.js");
  const { findWorkspace, checkoutTrust } = await import(
    "../project/workspace.js"
  );
  /**
   * D22: this machine's trust answer, asked when the checkout has none
   * (a new project, or a clone of an initialised one). A flag answers it;
   * a terminal is asked; with neither, source only is recorded and said.
   * A committed "source-only" binds, so nothing is asked. A folder that gets
   * a project of its own inside another one takes over that one's answer.
   */
  const initTrust = async (
    flag: "trusted" | "source-only" | undefined,
  ): Promise<{
    answer?: "trusted" | "source-only";
    asked?: "terminal" | "no-terminal";
  }> => {
    if (flag) return { answer: flag };
    const known = around && (await checkoutTrust(around.root));
    if (known && known !== "unanswered") return own ? { answer: known } : {};
    if (process.stdin.isTTY && process.stderr.isTTY)
      return {
        answer: await askTrust(process.stdin, process.stderr, signal),
        asked: "terminal",
      };
    return { answer: "source-only", asked: "no-terminal" };
  };
  const { setupProject } = await import("../project/setup.js");
  const values = new Map<string, string>();
  let directory: string | undefined;
  let importDocs = false;
  let allowBrokenLinks = false;
  // D22: the trust answer, given by flag instead of the prompt.
  let trustFlag: "trusted" | "source-only" | undefined;
  for (let i = 1; i < args.length; i++) {
    const key = args[i]!;
    if (key === "--allow-broken-links") {
      allowBrokenLinks = true;
      continue;
    }
    if (key === "--trust" || key === "--source-only") {
      if (trustFlag) throw Error("Choose one of --trust and --source-only");
      trustFlag = key === "--trust" ? "trusted" : "source-only";
      continue;
    }
    if (key === "--import-docs") {
      if (importDocs) throw Error("Duplicate --import-docs");
      importDocs = true;
      continue;
    }
    if (!key.startsWith("--")) {
      if (directory !== undefined) throw Error("Choose one project directory");
      directory = key;
      continue;
    }
    if (
      !["--name", "--format", "--resolutions"].includes(key) ||
      values.has(key) ||
      !args[i + 1] ||
      args[i + 1]!.startsWith("--")
    )
      throw Error("Invalid init option " + key);
    values.set(key, args[++i]!);
  }
  if (
    values.has("--format") &&
    !["text", "json"].includes(values.get("--format")!)
  )
    throw Error("Init format must be text or json");
  // Where one stands (no folder, or ".") belongs to the project around it, if
  // there is one. Another folder that is named is meant itself.
  const input = directory ?? ".";
  const folder = await realpath(input).catch(() => resolve(input));
  let there = folder; // It may still have to be made.
  while (!existsSync(there)) there = dirname(there);
  const around = await findWorkspace(there).catch(() => null);
  const own =
    around !== null && around.root !== folder && folder !== process.cwd();
  // Ask only when this checkout has no answer on this machine: re-running
  // init never changes a recorded one.
  let trust: Awaited<ReturnType<typeof initTrust>>;
  try {
    trust = await initTrust(trustFlag);
  } catch (error) {
    const { TrustCancelled } = await import("../project/trust.js");
    if (!(error instanceof TrustCancelled)) throw error;
    // Ctrl-C at the question: say so, write nothing, exit 130.
    process.stderr.write(`\n${error.message}\n`);
    process.exit(130);
  }
  const response = await setupProject(
    input,
    values.get("--name"),
    importDocs,
    signal,
    {
      ...(trust.answer ? { trust: trust.answer } : {}),
      ...(trust.asked === "no-terminal"
        ? { defaulted: true }
        : { by: { kind: "command line" as const } }),
      ...(own ? { own } : {}),
      allowBrokenLinks,
      resolutions: values.has("--resolutions")
        ? (await import("../architecture/schema.js")).importResolutionSchema
            .array()
            .parse(
              JSON.parse(await readFile(values.get("--resolutions")!, "utf8")),
            )
        : [],
    },
  );
  const { documentation, ...initialized } = response;
  // Packages that aren't downloaded: asked once the trust answer is kept.
  if (process.stdin.isTTY && process.stderr.isTTY) {
    const { settleDependencies, askDependencies } = await import(
      "../project/dependency-answers.js"
    );
    await settleDependencies(initialized.root, {
      ask: (gaps) =>
        askDependencies(gaps, process.stdin, process.stderr, signal),
      write: (text) => process.stderr.write(text),
      signal,
    });
  }
  const { printLegacyNotice } = await import("../storage/legacy.js");
  printLegacyNotice(initialized.root);
  const shellRoot = "'" + initialized.root.replace(/'/g, "'\\''") + "'";
  const { cliCommand, thisPymtheg } = await import("../install/on-path.js");
  const cli = cliCommand();
  const mcp = `${cli} mcp`;
  process.stdout.write(
    wantsJson
      ? json(response)
      : [
          initialized.created
            ? `Initialized ${initialized.workspace.name} at ${initialized.root}`
            : `Already initialized: opened ${initialized.workspace.name} at ${initialized.root}${initialized.filesCreated.length ? " (completed missing metadata)" : " (no metadata changes)"}`,
          ...(own
            ? [
                `It has a plan of its own; that of ${around.workspace.name} at ${around.root} stays as it is.`,
              ]
            : []),
          ...(initialized.filesCreated.length
            ? [`Created: ${initialized.filesCreated.join(", ")}`]
            : []),
          initialized.trust === "unanswered"
            ? (await import("../project/trust.js")).trustAnswerHow
            : `${trust.asked === "no-terminal" && initialized.trustRecorded ? "No terminal to ask whether you trust this repository, so recorded source only. " : ""}${(await import("../project/trust.js")).trustSummary(initialized.trust)} Kept for this checkout in your own Pymtheg configuration, never in the repository; pymtheg trust lists answers and --revoke removes one.`,
          "Commit .pymtheg/project.json, .pymtheg/settings.json, .pymtheg/.gitignore and .pymtheg/design/ (plans, versions, code links and their history, written on every design change).",
          "The planning database in .pymtheg/shared/ and caches in .pymtheg/rebuildable/ stay local and ignored.",
          documentation.status === "none"
            ? "No existing documentation found. Start with a requirement or component in Studio."
            : documentation.status === "unavailable"
              ? `Documentation preview unavailable: ${documentation.message}`
              : documentation.total === 0
                ? documentation.committed
                  ? "No upstream design documents remain. Removals applied; prior revisions remain available."
                  : documentation.status === "unchanged"
                    ? "The tracked documentation source remains empty; no new changes."
                    : "No upstream design documents remain. Review the removals below."
                : `${documentation.total} existing ${documentation.total === 1 ? "document" : "documents"} ${documentation.status === "unchanged" ? `already ${documentation.total === 1 ? "matches" : "match"} the retained architecture` : documentation.committed ? "retained in the architecture" : "found; nothing imported yet"}.`,
          ...("changes" in documentation && documentation.changes
            ? [
                // Before an import nothing has changed yet: say what the
                // import would do, never that documents were added.
                `${documentation.committed ? "Documentation changes" : "Importing would make these documentation changes"}: ${documentation.changes.added.length} added, ${documentation.changes.changed.length} changed, ${documentation.changes.removed.length} removed.`,
                ...(["added", "changed", "removed"] as const).flatMap(
                  (kind) => [
                    ...documentation.changes[kind]
                      .slice(0, 8)
                      .map(
                        (path) =>
                          `  ${documentation.committed ? kind : `would be ${kind}`}: ${path}`,
                      ),
                    ...(documentation.changes[kind].length > 8
                      ? [
                          `  ${documentation.changes[kind].length - 8} more ${kind}; use --format json for every path.`,
                        ]
                      : []),
                  ],
                ),
                ...(documentation.changes.keptLocal.length
                  ? [
                      "Existing planning links stay on retained local documents. Choosing keep-both creates a separate incoming copy.",
                    ]
                  : []),
              ]
            : []),
          // The changes above already name the documents; list them once.
          ...("files" in documentation &&
          !("changes" in documentation && documentation.changes)
            ? documentation.files.map((path) => "  " + path)
            : []),
          ...("warnings" in documentation
            ? documentation.warnings.map((warning) => "Notice: " + warning)
            : []),
          documentation.status === "preview"
            ? `Bring these documents in: ${cli} init ${JSON.stringify(initialized.root)} --import-docs`
            : documentation.status === "needs_review"
              ? "Nothing imported: review conflicts and newly broken links with init --format json. Resolve conflicts with --resolutions FILE; accept broken links only with --allow-broken-links. The same review is available in Studio Project setup."
              : "",
          // What to do next comes last, after the documents found.
          // As Studio's "Connect your agent" has it.
          `Next: ${thisPymtheg()} install, once for all your projects, adds Pymtheg to your coding agents. Then start yours in this folder, or start it again.`,
          "      It also lets Claude Code use Pymtheg without asking each time; with --no-permissions at the end it does not.",
          `      ${cli} doctor`,
          `      ${cli} studio ${shellRoot}`,
          `      ${process.cwd() === initialized.root ? mcp : `(cd ${shellRoot} && ${mcp})`}`,
        ]
          .filter(Boolean)
          .join("\n") + "\n",
  );
  if (
    documentation.status === "unavailable" ||
    documentation.status === "needs_review"
  )
    process.exitCode = 2;
}
