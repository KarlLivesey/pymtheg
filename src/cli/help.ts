// SPDX-License-Identifier: MIT
import { identity } from "../shared/identity.js";
const commands = [
  [
    "graph index|status|search TEXT|symbol SELECTOR|callers SELECTOR|callees SELECTOR|references SELECTOR|implementations SELECTOR|path FROM TO|impact SELECTOR|file PATH|uses UNIT [SYMBOL] [--root DIRECTORY] [--json] [--full] [--no-sync] [--case-sensitive] [--include-possible] [--verbose] [--depth 5] [--limit 1000]",
    "Index and query Go, Rust and TypeScript/JavaScript code; queries sync by content, with explicit candidates, failed files and stale warnings. index --full reads and analyses every file again; Rust's cached toolchain answers stay, unless a build script failed: then the scripts run again.",
  ],
  [
    "link requirement ID --title TITLE|add RECORD SELECTOR|remove LINK|refresh LINK|list|check|touched SELECTOR [--impact]|unlinked [--symbols]|history [--root DIRECTORY] [--json] [--no-sync]",
    "Link requirements to Go, Rust and TypeScript symbols; check reports ok, changed, moved, missing and unverifiable links.",
  ],
  [
    "plan status [VERSION]|next [VERSION]|versions|item RECORD [VERSION]|drift|start ID [--from-document PATH]|add RECORD... [--group NAME] [--status STATUS]|add --file FILE|add --from-document PATH|drop|carry|replan RECORD|finish NEXT_ID [--root DIRECTORY] [--json] [--no-sync]",
    "Plan work in versions; built comes from requirement links to code, and finish starts the next version.",
  ],
  [
    "questions [list]|read QUESTION|ask TITLE|ask --file FILE|answer QUESTION [CHOICE] [--words TEXT] [--agree]|withdraw QUESTION [--by NAME | --agent NAME] [--root DIRECTORY] [--json]",
    "See what waits for you and how much work it holds up; ask and answer, people and agents alike.",
  ],
  [
    "feedback [list]|say TEXT [--about RECORD|PATH[:LINE]]|read FEEDBACK|write|ask-back|resolve|reopen|take-back FEEDBACK [TEXT] [--became RECORD] [--photo FILE]|photo FEEDBACK PHOTO [--with-design] [--by NAME | --agent NAME] [--root DIRECTORY] [--json]",
    "Say what you notice, of a line or a record or the whole project; it stays open until a person says that it is resolved.",
  ],
  [
    "report [--since DAY|VERSION]|read REPORT|list|write --file FILE --agent NAME [--by NAME] [--root DIRECTORY] [--json] [--no-sync]",
    "What is happening with this project: what waits for you, how far it is, what is stuck, what comes next, and what happened since you last read it.",
  ],
  [
    "why RECORD|PATH:LINE|SYMBOL|WORDS [--root DIRECTORY] [--json] [--no-sync]",
    "Why something is as it is: who decided it, what else was offered and what stood before. Where nothing says why, it says so.",
  ],
  [
    "tickets [address PATTERN ADDRESS|--remove [--in-project]] [--root DIRECTORY]",
    "Where the tickets that records name are found: SHOP-* at https://tracker.example/browse/{name}. Kept on this machine, or in the project for everybody.",
  ],
  [
    "init [DIRECTORY] [--name NAME] [--trust | --source-only] [--import-docs] [--resolutions FILE] [--allow-broken-links] [--format text|json]",
    "Start here: create .pymtheg/ without overwriting existing work; old layouts are unused. Asks once whether you trust the repository (--trust or --source-only answers it).",
  ],
  [
    "trust [--list] | trust --revoke [DIRECTORY] | trust --rust-inputs FILE|none [DIRECTORY] [--format text|json]",
    "List your trust answers (kept in your own configuration, never in a repository), remove one so the next init asks again, or declare prepared Rust compiler inputs for a trusted checkout.",
  ],
  [
    "studio PATH [--port PORT] [--plugin TARGET=PATH]",
    "Open the local design and architecture workspace.",
  ],
  [
    `check FILE${identity.extension} [--check-scope entry|related|project] [--verbose] [--format text|json|portable] [--out REPORT.json]`,
    "Check types, outcomes, resources and work offline. Use --verbose to see progress and verify commands for all checked machines.",
  ],
  [
    `simulate (FILE${identity.extension} --entry NAME | --scenario NAME) [--seed 42 --max-steps 6 --max-samples 1000] [--format text|json|portable] [--out REPORT.json]`,
    "Explore bounded event sequences with the built-in seeded sampler; a sampled run never proves a property.",
  ],
  [
    `verify (FILE${identity.extension} --entry NAME | --scenario NAME) [--cover EVENT] [--deadlock-free] [--state-budget 1000000] [--format text|json|portable] [--out REPORT.json]`,
    "Check all reachable states with the built-in breadth-first search. Use --cover to require a machine event and show a shortest path to it. Use --deadlock-free to require an enabled event in every reachable state.",
  ],
  [
    `control (FILE${identity.extension} --entry MACHINE | --scenario NAME) --invariant NAME [--event EVENT] [--state-budget N] [--format text|json]`,
    "Check that a deliberately faulty machine breaks the named invariant on a source replay.",
  ],
  [
    `emit FILE${identity.extension} --entry NAME --target json --out MODEL.json`,
    "Write the behavioural model the built-in engines check, as JSON.",
  ],
  [
    `scaffold FILE${identity.extension} [--target typescript|rust|go] [--plugin FILE.mjs] [--mode stubs|contracts] [--body fail-fast|empty] [--manifest BASELINE.json | --check BASELINE.json] [--allow-incomplete] [--plugin-timeout 5s]`,
    "Generate types and signatures. With --mode contracts --implementation TYPE, emit a separate compiler-check file; set (TypeScript/Rust) --contracts-module and (TypeScript) --implementation-module for its imports.",
  ],
  [
    "install [-t IDS|auto|all|none] [-l global|local] [-y] [-i] [--no-permissions] [--print-config ID] [--refresh]",
    "Add Pymtheg's MCP server to your coding agents (claude, codex, cursor, gemini, vscode, opencode); it serves whichever project the agent is opened in.",
  ],
  [
    "uninstall [-y] [-t IDS] [-l global|local]",
    "Remove only Pymtheg's MCP entries from your coding agents, globally and in this folder, after asking once (-y: without asking). Project data (.pymtheg/) is never touched.",
  ],
  [
    "upgrade",
    "For an install made by install.sh or install.ps1: install the latest release, then refresh the agents it is already added to (install --refresh --yes). An npm install is upgraded with npm.",
  ],
  [
    "mcp [PROJECT_DIRECTORY] [--plugin TARGET=PATH]",
    `Let coding agents check designs and read architecture. Without a directory it serves the project the agent is opened in (the client's roots, else the working folder).`,
  ],
  [
    "import-architecture SOURCE --into PROJECT [--name LABEL] [--source-id ID|--new-source] [--source-name LABEL] [--include PATTERN]... [--exclude PATTERN]... [--attach PATTERN]... [--private] [--resolutions FILE.json] [--preview] [--format text|json] [--allow-broken-links]",
    "Retain architecture documents and their provenance. To replace legacy folder IDs: pymtheg import-architecture --migrate-source-ids --into PROJECT [--preview].",
  ],
  [
    "architecture contracts [--root DIRECTORY] [--revision ID] [--json]",
    "Check each imported catalogue's call edges against the signatures they call. Exit 0 when every argument agrees, 1 on a disagreement, 2 when some are unresolved.",
  ],
  [
    "handoff compare BEFORE AFTER | manifest DIRECTORY FILE | check FILE DIRECTORY [--json]",
    "Compare selected models, saved scenarios and shared design files offline using two folders or a manifest.",
  ],
  [
    "history export FILE [--include-private] [--root DIRECTORY] | import FILE [--root DIRECTORY] | inspect FILE | compare BEFORE AFTER | status [--root DIRECTORY] | compact [--apply] [--root DIRECTORY] | prune --keep N [--apply TOKEN] [--json]",
    "Check history space, compress history without deleting revisions, prune older revisions, or work with archives.",
  ],
  [
    `fmt FILE${identity.extension} [--check|--write]`,
    "Format source, or report the first differing line.",
  ],
  [
    "doctor [--format json]",
    "Check Node, the built-in checking engines, storage, the code graph languages and Studio.",
  ],
] as const;
export const commandNames = commands.map(([syntax]) => syntax.split(" ")[0]!);

/** `graph` actions, one line each, for `graph --help`. */
const graphActions = [
  [
    "index [--full]",
    "Index the project; files Git ignores and graph.exclude patterns are left out. --full reads every file again.",
  ],
  ["status", "Report the index and what changed since, without indexing."],
  [
    "search TEXT",
    "Symbols whose name or qualified name contains TEXT (any case).",
  ],
  ["symbol SELECTOR", "The symbol a selector names, with its place."],
  [
    "callers SELECTOR",
    "Calls to it: definite ones, then possible (unresolved) ones.",
  ],
  ["callees SELECTOR", "Calls it makes, in source order."],
  [
    "references SELECTOR",
    "Every link to it, any kind: definite ones, then possible ones.",
  ],
  [
    "implementations SELECTOR",
    "Types implementing or extending it; for a member, their same-named members.",
  ],
  ["path FROM TO", "A shortest definite call route from FROM to TO."],
  ["impact SELECTOR", "What calls it, directly or indirectly, up to --depth."],
  [
    "explore SELECTOR...",
    "Up to 8 symbols: source, direct callers and callees, routes among them.",
  ],
  ["file PATH", "The symbols and calls in one file."],
  ["uses UNIT [SYMBOL]", "Project calls into a library outside the project."],
] as const;
export const graphActionNames: readonly string[] = graphActions.map(
  ([syntax]) => syntax.split(" ")[0]!,
);
export function graphHelp() {
  const width = Math.max(...graphActions.map(([syntax]) => syntax.length));
  return (
    `${identity.cli} graph ACTION [options]\n\n` +
    graphActions
      .map(([syntax, purpose]) => `  ${syntax.padEnd(width)}  ${purpose}`)
      .join("\n") +
    `\n\nA SELECTOR is a name, a qualified name (Rust Type::method works), path:line[:column] or a symbol: ref.\n` +
    `Options: --root DIRECTORY, --json, --verbose (offsets, refs, stored details), --no-sync (answer from the index as it is),\n` +
    `--case-sensitive (search), --include-possible (impact follows possible calls), --depth N (default 5), --limit N (default 1000).\n`
  );
}
export function help() {
  return (
    `${identity.cli}\nStart here: ${identity.cli} install (once, adds Pymtheg to your coding agents), then in a project: ${identity.cli} init\nThen: ${identity.cli} doctor; ${identity.cli} studio .; ${identity.cli} mcp\n\n` +
    commands
      .map(([syntax, purpose]) => `${identity.cli} ${syntax}\n  ${purpose}`)
      .join("\n\n") +
    `\n\nUse --entry FILE${identity.extension}#NAME to distinguish flows or machines with the same name.\nUse --scenario NAME for a saved ${identity.projectConfig} scenario. --scope FILE.json bounds requested behavioural checks; --timeout 45s adds a time budget (none by default).\nLocal checking works offline. Simulation and verification run on built-in engines and need no external tools.\n`
  );
}
