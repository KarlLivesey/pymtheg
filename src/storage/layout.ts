// SPDX-License-Identifier: MIT
/** Project-relative storage names, safe to share with browser clients. */
export const layout = {
  marker: ".pymtheg/project.json",
  settings: ".pymtheg/settings.json",
  planning: ".pymtheg/shared/architecture.sqlite",
  drafts: ".pymtheg/shared/drafts.sqlite",
  graph: ".pymtheg/rebuildable/code-graph.sqlite",
  /** Where releases before the numbered layout kept the graph: never read,
   * and removed once, when a new index first completes (storage/graph.ts). */
  graphBefore: ".pymtheg/rebuildable/graph.sqlite",
  /** Which process keeps this graph current (graph/sync-lease.ts). Named with
   * it: a release that keeps the graph before current holds a lease of its own. */
  graphSync: ".pymtheg/rebuildable/code-graph-sync.lease",
  /** Held by the Rust toolchain upgrade that runs (rust-upgrade.ts). */
  rustUpgrade: ".pymtheg/rebuildable/rust-upgrade.lock",
  /** Why the last Rust run with every feature on gave no answer (graph/rust-second-run.ts). */
  rustSecondRun: ".pymtheg/rebuildable/rust-second-run.json",
  /** The files auto-sync read, by stat key, for a warm start (graph/known-files.ts). */
  knownFiles: ".pymtheg/rebuildable/known-files.json",
  /** Auto-sync's notice count, read by its sync process: one file per owner,
   * this name followed by `.<pid>.<id>` (graph/live-inventory.ts). */
  graphSyncNotices: ".pymtheg/rebuildable/graph-sync-notices",
  /** Written and removed by a process that watches the tree, to see its own
   * event come: this name followed by `.<pid>.<number>` (graph/watch.ts). */
  watchMark: ".pymtheg/rebuildable/watch-mark",
  /** The process groups a sync process started: one file per process, this
   * name followed by `.<pid>.<id>` (backends/child-groups.ts). */
  graphSyncGroups: ".pymtheg/rebuildable/graph-sync-groups",
  runs: ".pymtheg/rebuildable/runs.sqlite",
  /** Every MCP run's results, by run ID (mcp/run-history.ts): local and
   * kept, not rebuildable. */
  verification: ".pymtheg/shared/verification.sqlite",
  /** When someone last had Studio open on this checkout (studio/visit.ts). */
  visit: ".pymtheg/rebuildable/last-visit.json",
  /** Where this machine's import sources outside the project are: import
   * source ID → real path, never shared (architecture/import-locations.ts). */
  importLocations: ".pymtheg/rebuildable/import-locations.json",
} as const;
export type StorageItem = keyof typeof layout;
/** The committed design folder and the two files `init` starts it with:
 * union merges for the plan order, and an ignore file that keeps Pymtheg's
 * own staging files out of Git while re-including design documents that end
 * in `.tmp` (the parent `.pymtheg/.gitignore` ignores `*.tmp`). */
export const designFolder = ".pymtheg/design";
export const designFolderFiles = {
  ".gitattributes": "plan/order merge=union\n",
  ".gitignore":
    "# Pymtheg's own staging files only; design documents may end in .tmp.\n!*.tmp\n.????????-????-????-????-????????????.tmp\n",
} as const;
/** A staging file the design writer makes beside its target (see `designFolderFiles`). */
export const designStagingName =
  /^\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;
